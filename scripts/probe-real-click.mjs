// Realistic reproduction: seed a past Q&A, reload, drag-select an unrelated
// area so there's a *current* selection overlay, then click on the past blue
// highlight using real mouse events. Reports whether the past panel opens.

import puppeteer from "puppeteer-core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const TAB_PATH = join(ROOT, "guitar_tabs", "study-me.gp");
const APP_URL = "http://localhost:5173";
const API_URL = "http://localhost:3000";

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: "new",
  defaultViewport: { width: 1500, height: 1400 },
  args: ["--no-sandbox"],
});

const consoleLog = [];

try {
  const page = await browser.newPage();
  page.on("console", (m) => consoleLog.push(`[${m.type()}] ${m.text()}`));

  // Seed Q&A first
  const buf = readFileSync(TAB_PATH);
  const sha = createHash("sha256").update(buf).digest("hex");
  await fetch(`${API_URL}/api/song/${sha}/qa`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fromBar: 5, toBar: 6, fromPos: 1, toPos: 2,
      question: "probe: bars 5-6 question",
      answer: "Probe seeded answer for bars 5-6.",
    }),
  });

  await page.goto(APP_URL, { waitUntil: "domcontentloaded" });
  const fileInput = await page.$('input[type="file"]');
  await fileInput.uploadFile(TAB_PATH);
  await page.waitForFunction(() => document.body.innerText.includes("Bars:"), { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 2500));

  // Locate the past-rect element on screen
  const pastRect = await page.evaluate(() => {
    const wrapper = document.querySelector('[data-testid="score-wrapper"]');
    const layers = Array.from(wrapper.children);
    const pastLayer = layers.find(
      (l) =>
        getComputedStyle(l).pointerEvents === "none" &&
        l.children.length > 0 &&
        getComputedStyle(l.children[0]).pointerEvents === "auto",
    );
    if (!pastLayer) return null;
    const t = pastLayer.children[0];
    t.scrollIntoView({ block: "center" });
    const r = t.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  });
  console.log("past rect center:", pastRect);

  // What's actually at those coordinates?
  if (pastRect) {
    const topEl = await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        if (!el) return null;
        const path = [];
        let cur = el;
        while (cur && path.length < 8) {
          path.push({
            tag: cur.tagName,
            cls: cur.className?.toString?.() ?? "",
            testid: cur.getAttribute?.("data-testid") ?? null,
            ptr: getComputedStyle(cur).pointerEvents,
            inline: cur.style?.cssText?.slice(0, 100) ?? "",
          });
          cur = cur.parentElement;
        }
        return path;
      },
      { x: pastRect.x, y: pastRect.y },
    );
    console.log("elementFromPoint chain:");
    for (const p of topEl) console.log(" ", p);

    // also fire the click
    await page.mouse.move(pastRect.x, pastRect.y);
    await page.mouse.down();
    await new Promise((r) => setTimeout(r, 50));
    await page.mouse.up();
  }

  await new Promise((r) => setTimeout(r, 600));

  const after = await page.evaluate(() => ({
    pastPanel: document.body.innerText.includes("Past question"),
    askPanel: document.body.innerText.includes("Ask about selection"),
    probeText: document.body.innerText.includes("probe: bars 5-6 question"),
  }));
  console.log("after real click:", after);

  // Recent console events
  console.log("\n--- console (last 20) ---");
  for (const line of consoleLog.slice(-20)) console.log(line);

  // Cleanup
  const list = await (await fetch(`${API_URL}/api/song/${sha}`)).json();
  for (const e of list.qa) {
    if (e.question?.startsWith("probe:")) {
      await fetch(`${API_URL}/api/song/${sha}/qa/${e.id}`, { method: "DELETE" });
    }
  }
} finally {
  await browser.close();
}
