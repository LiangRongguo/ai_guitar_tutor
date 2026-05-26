// Reproduces the "click past Q&A highlight" flow to debug why nothing shows.
// Seeds a fake Q&A via the API, reloads the page, clicks the rendered blue
// highlight, and reports whether the "Past question" panel appears.
//
//   node scripts/probe-past-click.mjs

import puppeteer from "puppeteer-core";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT_DIR = join(__dirname, "out");
if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });

const TAB_PATH = join(ROOT, "guitar_tabs", "study-me.gp");
const APP_URL = "http://localhost:5173";
const API_URL = "http://localhost:3000";
const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH,
  headless: "new",
  defaultViewport: { width: 1500, height: 1400 },
  args: ["--no-sandbox"],
});

const errors = [];
const consoleLog = [];

try {
  const page = await browser.newPage();
  page.on("console", (msg) => consoleLog.push(`[${msg.type()}] ${msg.text()}`));
  page.on("pageerror", (err) => errors.push(err?.message ?? String(err)));

  await page.goto(APP_URL, { waitUntil: "domcontentloaded" });
  const fileInput = await page.$('input[type="file"]');
  await fileInput.uploadFile(TAB_PATH);

  await page.waitForFunction(() => document.body.innerText.includes("Bars:"), { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 1500));

  // Read the file hash off the UI (we render "name · hash...")
  const hash = await page.evaluate(() => {
    const span = Array.from(document.querySelectorAll("span")).find((s) => s.textContent?.includes("…"));
    if (!span) return null;
    const m = span.textContent.match(/([a-f0-9]{8})…/);
    return m ? m[1] : null;
  });
  console.log(`UI hash prefix: ${hash}`);

  // We need the FULL hash to seed — compute via the same SHA-256 the app uses.
  const fullHash = await page.evaluate(async (path) => {
    const r = await fetch(path);
    const buf = await r.arrayBuffer();
    const d = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }, "/test-tab.gp").catch(() => null);
  // Fallback: read hash via window — expose later if needed.

  // Easier path: read hash from the file we uploaded.
  const fileHash = await page.evaluate(async () => {
    // The hash is part of state; we can pull it from the displayed span.
    const span = Array.from(document.querySelectorAll("span"))
      .find((s) => s.textContent?.match(/[a-f0-9]{8}…/));
    return span ? span.textContent : null;
  });

  // Read hash from server data dir instead
  const listing = await page.evaluate(async () => {
    const r = await fetch("/api/song/0000000000000000000000000000000000000000000000000000000000000000");
    return r.ok;
  });

  // Get current hash from the UI more reliably — the URL bar doesn't have it,
  // but the small text after the filename has the first 8 hex digits.
  // We need the *full* hash; let's seed by listing the data/ dir via a one-off
  // endpoint we add. For now, derive it from the actual file's SHA-256.
  const { createHash } = await import("node:crypto");
  const { readFileSync } = await import("node:fs");
  const buf = readFileSync(TAB_PATH);
  const fullSha = createHash("sha256").update(buf).digest("hex");
  console.log(`real hash: ${fullSha.slice(0, 12)}...`);

  // Seed a Q&A via the server
  const seedRes = await fetch(`${API_URL}/api/song/${fullSha}/qa`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fromBar: 5,
      toBar: 6,
      fromPos: 1,
      toPos: 2,
      question: "probe: what is this?",
      answer: "Probe seeded answer for bars 5-6.",
    }),
  });
  console.log(`seed status: ${seedRes.status}`);

  // Reload to re-fetch history
  await page.reload({ waitUntil: "domcontentloaded" });
  const fileInput2 = await page.$('input[type="file"]');
  await fileInput2.uploadFile(TAB_PATH);
  await page.waitForFunction(() => document.body.innerText.includes("Bars:"), { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 2500));

  // Inspect each past-rect's actual style dimensions
  const beforeClickState = await page.evaluate(() => {
    const wrapper = document.querySelector('[data-testid="score-wrapper"]');
    if (!wrapper) return { reason: "no wrapper" };
    const layers = Array.from(wrapper.children);
    const layerInfo = layers.map((l, i) => ({
      i,
      tag: l.tagName,
      ptr: getComputedStyle(l).pointerEvents,
      childCount: l.children.length,
      children: Array.from(l.children).map((c) => ({
        ptr: getComputedStyle(c).pointerEvents,
        style: { left: c.style.left, top: c.style.top, width: c.style.width, height: c.style.height },
        rect: c.getBoundingClientRect(),
      })),
    }));
    return { layerInfo, sidebarHas: { askPanel: document.body.innerText.includes("Ask about selection"), pastPanel: document.body.innerText.includes("Past question") } };
  });
  console.log("before click:", JSON.stringify(beforeClickState, null, 2));

  // The past layer is the SECOND child of the wrapper (after the alphaTab
  // container). Its children have pointerEvents:auto AND the layer itself
  // has pointerEvents:none (distinguishing it from the alphaTab SVG).
  const clickResult = await page.evaluate(() => {
    const wrapper = document.querySelector('[data-testid="score-wrapper"]');
    if (!wrapper) return "no wrapper";
    const layers = Array.from(wrapper.children);
    const pastLayer = layers.find(
      (l) =>
        getComputedStyle(l).pointerEvents === "none" &&
        l.children.length > 0 &&
        getComputedStyle(l.children[0]).pointerEvents === "auto",
    );
    if (!pastLayer) return "no past layer found";
    const target = pastLayer.children[0];
    target.scrollIntoView({ block: "center" });
    const r = target.getBoundingClientRect();
    target.click();
    return {
      clicked: true,
      tag: target.tagName,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    };
  });
  console.log("click result:", JSON.stringify(clickResult, null, 2));

  await new Promise((r) => setTimeout(r, 500));

  const afterClickState = await page.evaluate(() => ({
    pastPanel: document.body.innerText.includes("Past question"),
    askPanel: document.body.innerText.includes("Ask about selection"),
    probeText: document.body.innerText.includes("probe: what is this?"),
  }));
  console.log("after click:", JSON.stringify(afterClickState, null, 2));

  await page.screenshot({ path: join(OUT_DIR, "probe.png"), fullPage: true });

  // Cleanup seeded Q&A — be polite, the user might be on the same file
  const list = await (await fetch(`${API_URL}/api/song/${fullSha}`)).json();
  for (const entry of list.qa) {
    if (entry.question?.startsWith("probe:")) {
      await fetch(`${API_URL}/api/song/${fullSha}/qa/${entry.id}`, { method: "DELETE" });
    }
  }

  console.log("\n--- recent console events ---");
  for (const line of consoleLog.slice(-15)) console.log(line);
  console.log("\n--- page errors ---");
  for (const line of errors.slice(0, 5)) console.log(line);
} finally {
  await browser.close();
}
