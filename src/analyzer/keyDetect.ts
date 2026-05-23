import type { KeyResult } from "../types";

const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];
const NOTE_NAMES = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];

function pearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const ex = xs[i] - mx;
    const ey = ys[i] - my;
    num += ex * ey;
    dx += ex * ex;
    dy += ey * ey;
  }
  const denom = Math.sqrt(dx * dy);
  return denom === 0 ? 0 : num / denom;
}

function rotate(arr: number[], n: number): number[] {
  const len = arr.length;
  const k = ((n % len) + len) % len;
  return arr.slice(k).concat(arr.slice(0, k));
}

export function detectKey(weights: number[]): KeyResult {
  if (weights.length !== 12) {
    throw new Error(`expected 12 pitch-class weights, got ${weights.length}`);
  }

  let best = { score: -Infinity, root: 0, mode: "major" as "major" | "minor" };
  let runnerUp = -Infinity;

  for (let root = 0; root < 12; root++) {
    const majorScore = pearson(weights, rotate(MAJOR_PROFILE, -root));
    const minorScore = pearson(weights, rotate(MINOR_PROFILE, -root));

    if (majorScore > best.score) {
      runnerUp = best.score;
      best = { score: majorScore, root, mode: "major" };
    } else if (majorScore > runnerUp) {
      runnerUp = majorScore;
    }

    if (minorScore > best.score) {
      runnerUp = best.score;
      best = { score: minorScore, root, mode: "minor" };
    } else if (minorScore > runnerUp) {
      runnerUp = minorScore;
    }
  }

  const separation = Math.max(0, best.score - runnerUp);
  const confidence = Math.max(0, Math.min(1, best.score * 0.7 + separation * 0.3));

  return {
    root: NOTE_NAMES[best.root],
    mode: best.mode,
    confidence,
  };
}
