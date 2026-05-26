// File-backed store keyed by file hash. One JSON file per song:
//   data/<hash>.json  { fileName, overview, qa: [...] }

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(__dirname, "..", "data");

export type QAEntry = {
  id: string;
  fromBar: number;
  toBar: number;
  fromPos?: number; // 1-indexed beat within fromBar (added later — old entries may not have it)
  toPos?: number;
  question: string;
  answer: string;
  timestamp: number;
};

export type SongStore = {
  fileName?: string;
  overview?: string;
  qa: QAEntry[];
};

const HASH_RE = /^[a-f0-9]{64}$/;

export function validHash(hash: string): boolean {
  return typeof hash === "string" && HASH_RE.test(hash);
}

function filePath(hash: string): string {
  if (!validHash(hash)) {
    throw new Error(`invalid hash: ${hash}`);
  }
  return join(DATA_DIR, `${hash}.json`);
}

async function ensureDir(): Promise<void> {
  if (!existsSync(DATA_DIR)) {
    await mkdir(DATA_DIR, { recursive: true });
  }
}

// Per-key write lock so concurrent appends don't trample each other.
const locks = new Map<string, Promise<void>>();

async function withLock<T>(hash: string, fn: () => Promise<T>): Promise<T> {
  const prior = locks.get(hash) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => (release = r));
  locks.set(hash, prior.then(() => next));
  await prior;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(hash) === next) locks.delete(hash);
  }
}

export async function loadSong(hash: string): Promise<SongStore> {
  await ensureDir();
  const path = filePath(hash);
  if (!existsSync(path)) return { qa: [] };
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as SongStore;
    return { qa: [], ...parsed };
  } catch {
    return { qa: [] };
  }
}

async function saveSong(hash: string, song: SongStore): Promise<void> {
  await ensureDir();
  await writeFile(filePath(hash), JSON.stringify(song, null, 2), "utf8");
}

export async function setFileName(hash: string, fileName: string): Promise<void> {
  await withLock(hash, async () => {
    const song = await loadSong(hash);
    song.fileName = fileName;
    await saveSong(hash, song);
  });
}

export async function setOverview(hash: string, text: string): Promise<void> {
  await withLock(hash, async () => {
    const song = await loadSong(hash);
    song.overview = text;
    await saveSong(hash, song);
  });
}

export async function appendQA(
  hash: string,
  entry: Omit<QAEntry, "id" | "timestamp">,
): Promise<QAEntry> {
  return withLock(hash, async () => {
    const song = await loadSong(hash);
    const full: QAEntry = {
      ...entry,
      id: crypto.randomUUID(),
      timestamp: Date.now(),
    };
    song.qa.push(full);
    await saveSong(hash, song);
    return full;
  });
}

export async function deleteQA(hash: string, id: string): Promise<void> {
  await withLock(hash, async () => {
    const song = await loadSong(hash);
    song.qa = song.qa.filter((e) => e.id !== id);
    await saveSong(hash, song);
  });
}
