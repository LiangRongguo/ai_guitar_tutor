// Seed two overlapping past Q&As and confirm clicking the overlap region
// shows a picker with BOTH entries listed.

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

try {
  const page = await browser.newPage();
  page.on("console", (m) => {
    const t = m.text();
    if (t.startsWith("ALL_PAST_RECTS=")) console.log(t.slice(0, 600));
  });

  // Seed two overlapping Q&As (both cover bar 5, range varies)
  const buf = readFileSync(TAB_PATH);
  const sha = createHash("sha256").update(buf).digest("hex");
  await fetch(`${API_URL}/api/song/${sha}/qa`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fromBar: 5, toBar: 5, fromPos: 1, toPos: 3,
      question: "probe-overlap A: question on bar 5 beats 1-3",
      answer: "Answer A",
    }),
  });
  await fetch(`${API_URL}/api/song/${sha}/qa`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fromBar: 5, toBar: 6, fromPos: 2, toPos: 1,
      question: "probe-overlap B: question on bar 5 beat 2 -> bar 6 beat 1",
      answer: "Answer B",
    }),
  });

  await page.goto(APP_URL, { waitUntil: "domcontentloaded" });
  const fileInput = await page.$('input[type="file"]');
  await fileInput.uploadFile(TAB_PATH);
  await page.waitForFunction(() => document.body.innerText.includes("Bars:"), { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 2500));

  // Find a point covered by BOTH highlights
  const target = await page.evaluate(() => {
    const wrapper = document.querySelector('[data-testid="score-wrapper"]');
    const layers = Array.from(wrapper.children);
    const pastLayer = layers.find(
      (l) =>
        getComputedStyle(l).pointerEvents === "none" &&
        l.children.length > 0 &&
        getComputedStyle(l.children[0]).pointerEvents === "auto",
    );
    if (!pastLayer) return null;
    const allRects = Array.from(pastLayer.children).map((c) => ({
      id: c.dataset?.entryId,
      style: { left: c.style.left, top: c.style.top, w: c.style.width, h: c.style.height },
      rect: (() => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(),
    }));
    console.log("ALL_PAST_RECTS=" + JSON.stringify(allRects));
    // Find the pairwise rectangular intersection
    for (let i = 0; i < allRects.length; i++) {
      for (let j = i + 1; j < allRects.length; j++) {
        const a = allRects[i].rect, b = allRects[j].rect;
        const xL = Math.max(a.x, b.x), xR = Math.min(a.x + a.w, b.x + b.w);
        const yT = Math.max(a.y, b.y), yB = Math.min(a.y + a.h, b.y + b.h);
        if (xR > xL && yB > yT) {
          const cx = (xL + xR) / 2;
          const cy = (yT + yB) / 2;
          const ids = new Set();
          for (const el of document.elementsFromPoint(cx, cy)) {
            const id = el.dataset?.entryId;
            if (id) ids.add(id);
          }
          return { x: cx, y: cy, count: ids.size };
        }
      }
    }
    return null;
  });
  console.log("overlap target:", target);

  if (target) {
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await new Promise((r) => setTimeout(r, 50));
    await page.mouse.up();
    await new Promise((r) => setTimeout(r, 400));
  }

  const result = await page.evaluate(() => {
    const picker = document.querySelector('[data-popup="past-picker"]');
    if (!picker) return { pickerShown: false };
    const buttons = Array.from(picker.querySelectorAll("button"));
    return {
      pickerShown: true,
      count: buttons.length,
      questions: buttons.map((b) => b.textContent?.replace(/\s+/g, " ").trim().slice(0, 80)),
    };
  });
  console.log("picker result:", JSON.stringify(result, null, 2));

  // Cleanup
  const list = await (await fetch(`${API_URL}/api/song/${sha}`)).json();
  for (const e of list.qa) {
    if (e.question?.startsWith("probe-overlap")) {
      await fetch(`${API_URL}/api/song/${sha}/qa/${e.id}`, { method: "DELETE" });
    }
  }
} finally {
  await browser.close();
}
