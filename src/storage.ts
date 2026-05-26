// Client wrapper around the file-backed /api/song/* endpoints.
// Hash is SHA-256 of the .gp file bytes — keeps storage stable across renames.

export type QAEntry = {
  id: string;
  fromBar: number;
  toBar: number;
  fromPos?: number;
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

export async function hashFile(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

export function loadSong(hash: string): Promise<SongStore> {
  return http<SongStore>(`/api/song/${hash}`);
}

export function saveFileName(hash: string, fileName: string): Promise<void> {
  return http<void>(`/api/song/${hash}/meta`, {
    method: "PUT",
    body: JSON.stringify({ fileName }),
  });
}

export function saveOverview(hash: string, text: string): Promise<void> {
  return http<void>(`/api/song/${hash}/overview`, {
    method: "PUT",
    body: JSON.stringify({ text }),
  });
}

export function appendQA(
  hash: string,
  entry: Omit<QAEntry, "id" | "timestamp">,
): Promise<QAEntry> {
  return http<QAEntry>(`/api/song/${hash}/qa`, {
    method: "POST",
    body: JSON.stringify(entry),
  });
}

export function deleteQA(hash: string, id: string): Promise<void> {
  return http<void>(`/api/song/${hash}/qa/${id}`, { method: "DELETE" });
}
