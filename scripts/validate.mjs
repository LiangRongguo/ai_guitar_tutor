// Headless validation: open the app, upload a tab, snapshot the result.
// Run with the dev server already running on :5173.
//
//   node scripts/validate.mjs                       # uses guitar_tabs/study-me.gp
//   node scripts/validate.mjs path/to/song.gp       # custom tab
//
// Outputs:
//   scripts/out/screenshot.png  — full-page screenshot
//   stdout: facts card text, SVG element count, alphaTab error count
//
// Uses puppeteer-core driving the system Chrome — no extra browser download.

import puppeteer from "puppeteer-core";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT_DIR = join(__dirname, "out");
if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });

const TAB_PATH = process.argv[2] || join(ROOT, "guitar_tabs", "study-me.gp");
const APP_URL = process.env.APP_URL || "http://localhost:5173";
const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

if (!existsSync(TAB_PATH)) {
  console.error(`Tab file not found: ${TAB_PATH}`);
  process.exit(2);
}
if (!existsSync(CHROME_PATH)) {
  console.error(`Chrome not found at ${CHROME_PATH}`);
  process.exit(2);
}

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH,
  headless: "new",
  defaultViewport: { width: 1500, height: 1400 },
  args: ["--no-sandbox"],
});

const errors = [];
const warnings = [];

try {
  const page = await browser.newPage();

  page.on("console", (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (type === "error") errors.push(text);
    if (type === "warning" || type === "warn") warnings.push(text);
  });
  page.on("pageerror", (err) => errors.push(err?.message ?? String(err)));

  await page.goto(APP_URL, { waitUntil: "domcontentloaded" });

  // Upload the tab
  const fileInput = await page.$('input[type="file"]');
  if (!fileInput) throw new Error("file input not found on page");
  await fileInput.uploadFile(TAB_PATH);

  // Wait for the facts card to appear (signals scoreLoaded fired + analyzer ran).
  await page.waitForFunction(
    () => document.body.innerText.includes("Bars:"),
    { timeout: 30000 },
  );

  // Give alphaTab a moment to lay out.
  await new Promise((r) => setTimeout(r, 2000));

  // alphaTab uses lazy partial rendering — tiles only paint when scrolled into
  // view. In headless, that never happens unless we drive it. Scroll the full
  // height in steps, pausing each step to let tiles paint.
  await page.evaluate(async () => {
    const total = document.documentElement.scrollHeight;
    const step = window.innerHeight * 0.75;
    for (let y = 0; y < total; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 250));
    }
    window.scrollTo(0, 0);
  });
  await new Promise((r) => setTimeout(r, 1500));

  // Extract the facts-card text.
  const facts = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll("aside *"));
    const node = all.find(
      (n) => n.textContent && n.textContent.includes("Bars:"),
    );
    return node?.textContent?.trim() ?? null;
  });

  // Inspect the rendered score container.
  const renderStats = await page.evaluate(() => {
    const container = document.querySelector('[data-testid="score-container"]');
    if (!container) return null;
    const svgs = container.querySelectorAll("svg");
    return {
      svgCount: svgs.length,
      hasContent: container.innerHTML.length > 200,
      containerHeight: container.getBoundingClientRect().height,
    };
  });

  const screenshotPath = join(OUT_DIR, "screenshot.png");
  await page.screenshot({ path: screenshotPath, fullPage: true });

  console.log("=== validation ===");
  console.log(`tab:         ${TAB_PATH}`);
  console.log(`facts:       ${facts}`);
  console.log(`render:      ${JSON.stringify(renderStats)}`);
  console.log(`page errors: ${errors.length}`);
  if (errors.length) console.log(errors.slice(0, 5).map((e) => `  · ${e}`).join("\n"));
  console.log(`screenshot:  ${screenshotPath}`);
} finally {
  await browser.close();
}
