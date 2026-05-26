import { useEffect, useMemo, useRef, useState } from "react";
import * as alphaTab from "@coderline/alphatab";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { extractScore } from "./analyzer/extract";
import { detectKey } from "./analyzer/keyDetect";
import type { ExtractedBar } from "./analyzer/extract";
import type { SpikeAnalysis } from "./types";
import {
  hashFile,
  loadSong,
  saveFileName,
  saveOverview,
  appendQA,
  deleteQA,
  type QAEntry,
} from "./storage";

const SURROUNDING_PADDING = 4;

type BeatRef = { bar: number; pos: number };
type Rect = { x: number; y: number; w: number; h: number };

function beatLabel(b: BeatRef | null): string {
  return b ? `bar ${b.bar} beat ${b.pos}` : "";
}

// Merge consecutive same-line rects so a selection reads as one continuous band.
function mergeRects(rects: Rect[]): Rect[] {
  const Y_TOL = 4;
  const out: Rect[] = [];
  for (const r of rects) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - r.y) < Y_TOL && Math.abs(last.h - r.h) < Y_TOL) {
      const left = Math.min(last.x, r.x);
      const right = Math.max(last.x + last.w, r.x + r.w);
      last.x = left;
      last.w = right - left;
      last.y = Math.min(last.y, r.y);
      last.h = Math.max(last.h, r.h);
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

export function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);
  const barsRef = useRef<ExtractedBar[]>([]);
  const beatsRef = useRef<any[]>([]);
  const dragStartIdxRef = useRef<number | null>(null);
  const draggingRef = useRef<boolean>(false);

  const [fileHash, setFileHash] = useState<string>("");
  const [fileName, setFileName] = useState<string>("");
  const [analysis, setAnalysis] = useState<SpikeAnalysis | null>(null);
  const [trackName, setTrackName] = useState<string>("");
  const [barCount, setBarCount] = useState<number>(0);

  const [overview, setOverview] = useState<string>("");
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewFromCache, setOverviewFromCache] = useState(false);

  const [selFromIdx, setSelFromIdx] = useState<number>(-1);
  const [selToIdx, setSelToIdx] = useState<number>(-1);

  const [question, setQuestion] = useState<string>("");
  const [answer, setAnswer] = useState<string>("");
  const [qaLoading, setQaLoading] = useState(false);
  const [history, setHistory] = useState<QAEntry[]>([]);
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null);

  const [error, setError] = useState<string>("");
  const [activeRects, setActiveRects] = useState<Rect[]>([]);
  const [pastRects, setPastRects] = useState<{ id: string; rects: Rect[] }[]>([]);
  const [renderVersion, setRenderVersion] = useState(0);
  const [picker, setPicker] = useState<{ x: number; y: number; entries: QAEntry[] } | null>(null);

  // Find the index in beatsRef matching a (bar, pos) descriptor. If pos is
  // undefined (old QA entries pre-pos), default to first or last beat in bar.
  const findBeatIdx = (bar: number, pos: number | undefined, fallback: "first" | "last"): number => {
    const arr = beatsRef.current;
    let firstInBar = -1;
    let lastInBar = -1;
    for (let i = 0; i < arr.length; i++) {
      const b = arr[i];
      const barIdx = (b?.voice?.bar?.index ?? 0) + 1;
      if (barIdx !== bar) continue;
      const beatPos = (b?.index ?? 0) + 1;
      if (pos !== undefined && beatPos === pos) return i;
      if (firstInBar < 0) firstInBar = i;
      lastInBar = i;
    }
    if (pos === undefined) return fallback === "first" ? firstInBar : lastInBar;
    // pos given but not found — round to first/last in the bar as a fallback
    return fallback === "first" ? firstInBar : lastInBar;
  };

  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    const api = new alphaTab.AlphaTabApi(container, {
      core: {
        engine: "svg",
        enableLazyLoading: false,
        logLevel: 1,
      },
      player: { enablePlayer: false },
    } as any);
    apiRef.current = api;

    api.scoreLoaded.on((score: any) => {
      try {
        const extracted = extractScore(score);
        const key = detectKey(extracted.facts.pitchClassWeights);
        setAnalysis({
          key,
          tempo: extracted.facts.tempo,
          timeSig: extracted.facts.timeSig,
          noteCount: extracted.facts.noteCount,
        });
        barsRef.current = extracted.bars;
        setBarCount(extracted.bars.length);
        setTrackName(extracted.trackName);

        const flat: any[] = [];
        const track = score?.tracks?.[0];
        const stave = track?.staves?.find((s: any) => (s?.bars ?? []).length > 0) ?? track?.staves?.[0];
        for (const bar of stave?.bars ?? []) {
          for (const beat of bar?.voices?.[0]?.beats ?? []) {
            flat.push(beat);
          }
        }
        beatsRef.current = flat;

        setSelFromIdx(-1);
        setSelToIdx(-1);
        setError("");
      } catch (e: any) {
        setError(`Analysis failed: ${e?.message ?? e}`);
      }
    });

    api.error.on((err: any) => {
      console.warn("[alphaTab]", err);
    });

    (api as any).renderFinished?.on?.(() => setRenderVersion((v) => v + 1));

    const findIdx = (beat: any): number => {
      const arr = beatsRef.current;
      for (let i = 0; i < arr.length; i++) if (arr[i] === beat) return i;
      return -1;
    };

    const beatAtCursor = (clientX: number, clientY: number): number => {
      const lookup = (api as any).renderer?.boundsLookup;
      if (!lookup?.getBeatAtPos) return -1;
      const rect = container.getBoundingClientRect();
      const beat = lookup.getBeatAtPos(clientX - rect.left, clientY - rect.top);
      if (!beat) return -1;
      return findIdx(beat);
    };

    const onDown = (e: MouseEvent) => {
      const idx = beatAtCursor(e.clientX, e.clientY);
      if (idx < 0) return;
      e.preventDefault();
      draggingRef.current = true;
      dragStartIdxRef.current = idx;
      setActiveHistoryId(null); // any new drag dismisses the open past-Q&A
      setSelFromIdx(idx);
      setSelToIdx(idx);
    };

    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current || dragStartIdxRef.current == null) return;
      const idx = beatAtCursor(e.clientX, e.clientY);
      if (idx < 0) return;
      const start = dragStartIdxRef.current;
      setSelFromIdx(Math.min(start, idx));
      setSelToIdx(Math.max(start, idx));
    };

    const onUp = () => {
      draggingRef.current = false;
      dragStartIdxRef.current = null;
    };

    container.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);

    return () => {
      container.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      api.destroy();
    };
  }, []);

  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setAnalysis(null);
    setOverview("");
    setOverviewFromCache(false);
    setAnswer("");
    setHistory([]);
    setActiveHistoryId(null);
    setQuestion("");
    setSelFromIdx(-1);
    setSelToIdx(-1);

    const buf = await file.arrayBuffer();
    const hash = await hashFile(buf);
    setFileHash(hash);
    setFileName(file.name);

    try {
      const song = await loadSong(hash);
      if (song.overview) {
        setOverview(song.overview);
        setOverviewFromCache(true);
      }
      setHistory(song.qa);
      if (song.fileName !== file.name) {
        saveFileName(hash, file.name).catch(() => {});
      }
    } catch (err: any) {
      setError(`Could not load stored data: ${err?.message ?? err}`);
    }

    apiRef.current?.load(new Uint8Array(buf));
  };

  const requestOverview = async () => {
    if (!analysis || !fileHash) return;
    setOverviewLoading(true);
    setError("");
    try {
      const res = await fetch("/api/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analysis }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = data.text ?? "";
      setOverview(text);
      setOverviewFromCache(false);
      saveOverview(fileHash, text).catch(() => {});
    } catch (e: any) {
      setError(`Overview failed: ${e?.message ?? e}`);
    } finally {
      setOverviewLoading(false);
    }
  };

  const refForIdx = (idx: number): BeatRef | null => {
    const beat = beatsRef.current[idx];
    if (!beat) return null;
    return {
      bar: (beat?.voice?.bar?.index ?? 0) + 1,
      pos: (beat?.index ?? 0) + 1,
    };
  };

  const selFrom = refForIdx(selFromIdx);
  const selTo = refForIdx(selToIdx);

  const askQuestion = async () => {
    if (!analysis || !fileHash || !question.trim() || !selFrom || !selTo) return;
    const trimmed = question.trim();

    const minBar = Math.min(selFrom.bar, selTo.bar);
    const maxBar = Math.max(selFrom.bar, selTo.bar);
    const lo = Math.max(1, minBar - SURROUNDING_PADDING);
    const hi = Math.min(barCount, maxBar + SURROUNDING_PADDING);
    const slice = barsRef.current.filter((b) => b.index >= lo && b.index <= hi);

    const selectedNotes: { bar: number; pos: number; duration: number; pitches: string[] }[] = [];
    const startIdx = Math.min(selFromIdx, selToIdx);
    const endIdx = Math.max(selFromIdx, selToIdx);
    for (let i = startIdx; i <= endIdx; i++) {
      const b = beatsRef.current[i];
      if (!b) continue;
      const bar = (b?.voice?.bar?.index ?? 0) + 1;
      const pos = (b?.index ?? 0) + 1;
      const duration = b?.duration ?? 4;
      const pitches: string[] = [];
      for (const n of b?.notes ?? []) {
        if (n?.isDead || n?.isTieDestination) continue;
        const midi = n?.realValue;
        if (typeof midi !== "number") continue;
        const PCS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
        const pc = ((midi % 12) + 12) % 12;
        const octave = Math.floor(midi / 12) - 1;
        pitches.push(`${PCS[pc]}${octave}`);
      }
      selectedNotes.push({ bar, pos, duration, pitches });
    }

    setQaLoading(true);
    setError("");
    setAnswer("");
    try {
      const res = await fetch("/api/qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          analysis,
          bars: slice,
          selection: {
            from: selFrom,
            to: selTo,
            notes: selectedNotes,
          },
          question: trimmed,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = data.text ?? "";
      setAnswer(text);
      const saved = await appendQA(fileHash, {
        fromBar: selFrom.bar,
        toBar: selTo.bar,
        fromPos: selFrom.pos,
        toPos: selTo.pos,
        question: trimmed,
        answer: text,
      });
      setHistory((prev) => [...prev, saved]);
      setQuestion("");
    } catch (e: any) {
      setError(`Q&A failed: ${e?.message ?? e}`);
    } finally {
      setQaLoading(false);
    }
  };

  // When a past rect is clicked, look at all past rects at the click point
  // (via elementsFromPoint) — if more than one Q&A covers that spot, show a
  // picker so the user can choose. Otherwise open directly.
  const handlePastRectClick = (e: React.MouseEvent) => {
    const stack = document.elementsFromPoint(e.clientX, e.clientY);
    const ids: string[] = [];
    for (const el of stack) {
      const id = (el as HTMLElement).dataset?.entryId;
      if (id && !ids.includes(id)) ids.push(id);
    }
    if (ids.length === 0) return;
    if (ids.length === 1) {
      const entry = historyById[ids[0]];
      if (entry) openPastEntry(entry);
      return;
    }
    const entries = ids
      .map((id) => historyById[id])
      .filter((x): x is QAEntry => Boolean(x))
      .sort((a, b) => b.timestamp - a.timestamp);
    setPicker({ x: e.clientX, y: e.clientY, entries });
  };

  // Dismiss the picker on outside click / Escape
  useEffect(() => {
    if (!picker) return;
    const onClickOutside = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-popup="past-picker"]')) {
        setPicker(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicker(null);
    };
    const t = setTimeout(() => window.addEventListener("mousedown", onClickOutside), 0);
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("mousedown", onClickOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [picker]);

  const openPastEntry = (entry: QAEntry) => {
    const fromIdx = findBeatIdx(entry.fromBar, entry.fromPos, "first");
    const toIdx = findBeatIdx(entry.toBar, entry.toPos, "last");
    if (fromIdx < 0 || toIdx < 0) return;
    setActiveHistoryId(entry.id);
    setSelFromIdx(Math.min(fromIdx, toIdx));
    setSelToIdx(Math.max(fromIdx, toIdx));
    setQuestion("");
    setAnswer("");
  };

  const closePastEntry = () => {
    setActiveHistoryId(null);
    setSelFromIdx(-1);
    setSelToIdx(-1);
  };

  const removeActive = async () => {
    if (!fileHash || !activeHistoryId) return;
    try {
      await deleteQA(fileHash, activeHistoryId);
      setHistory((prev) => prev.filter((e) => e.id !== activeHistoryId));
      setActiveHistoryId(null);
      setSelFromIdx(-1);
      setSelToIdx(-1);
    } catch (e: any) {
      setError(`Delete failed: ${e?.message ?? e}`);
    }
  };

  // Compute the active (current selection) overlay rectangles.
  useEffect(() => {
    const api = apiRef.current as any;
    const lookup = api?.renderer?.boundsLookup;
    if (!lookup?.findBeat || selFromIdx < 0 || selToIdx < 0) {
      setActiveRects([]);
      return;
    }
    const beats = beatsRef.current;
    const lo = Math.min(selFromIdx, selToIdx);
    const hi = Math.max(selFromIdx, selToIdx);
    const collected: Rect[] = [];
    for (let i = lo; i <= hi; i++) {
      const b = beats[i];
      if (!b) continue;
      const rb = lookup.findBeat(b)?.realBounds;
      if (rb) collected.push({ x: rb.x, y: rb.y, w: rb.w, h: rb.h });
    }
    setActiveRects(mergeRects(collected));
  }, [selFromIdx, selToIdx, renderVersion, analysis]);

  // Compute persistent past-Q&A overlay rectangles whenever history changes.
  useEffect(() => {
    const api = apiRef.current as any;
    const lookup = api?.renderer?.boundsLookup;
    if (!lookup?.findBeat || beatsRef.current.length === 0) {
      setPastRects([]);
      return;
    }
    const out: { id: string; rects: Rect[] }[] = [];
    for (const entry of history) {
      const fromIdx = findBeatIdx(entry.fromBar, entry.fromPos, "first");
      const toIdx = findBeatIdx(entry.toBar, entry.toPos, "last");
      if (fromIdx < 0 || toIdx < 0) continue;
      const lo = Math.min(fromIdx, toIdx);
      const hi = Math.max(fromIdx, toIdx);
      const collected: Rect[] = [];
      for (let i = lo; i <= hi; i++) {
        const b = beatsRef.current[i];
        if (!b) continue;
        const rb = lookup.findBeat(b)?.realBounds;
        if (rb) collected.push({ x: rb.x, y: rb.y, w: rb.w, h: rb.h });
      }
      out.push({ id: entry.id, rects: mergeRects(collected) });
    }
    setPastRects(out);
  }, [history, renderVersion, analysis]);

  const historyById = useMemo(() => {
    const m: Record<string, QAEntry> = {};
    for (const e of history) m[e.id] = e;
    return m;
  }, [history]);

  const activeEntry = activeHistoryId ? historyById[activeHistoryId] ?? null : null;

  const selectionLabel =
    selFromIdx < 0
      ? ""
      : selFromIdx === selToIdx
        ? beatLabel(selFrom)
        : `${beatLabel(selFrom)} → ${beatLabel(selTo)}`;
  const selectionNoteCount = selFromIdx < 0 ? 0 : Math.abs(selToIdx - selFromIdx) + 1;

  return (
    <div style={{
      display: "grid",
      gridTemplateColumns: "minmax(0, 1fr) 400px",
      gap: 20,
      padding: 16,
      maxWidth: 1500,
      margin: "0 auto",
      fontFamily: "system-ui, sans-serif",
      alignItems: "start",
    }}>
      <main style={{ minWidth: 0 }}>
        <div style={{ marginBottom: 12, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 20 }}>AI Guitar Tutor</h1>
          <input
            type="file"
            accept=".gp,.gp3,.gp4,.gp5,.gpx,.gp7,.xml,.musicxml"
            onChange={onFileChange}
          />
          {fileName && (
            <span style={{ color: "#666", fontSize: 12 }}>
              {fileName} · {fileHash.slice(0, 8)}…
            </span>
          )}
        </div>

        {error && (
          <div style={{ background: "#fee", border: "1px solid #c33", padding: 10, marginBottom: 12 }}>
            {error}
          </div>
        )}

        <div
          data-testid="score-wrapper"
          style={{
            position: "relative",
            border: "1px solid #ddd",
            background: "#fff",
            borderRadius: 6,
          }}
        >
          <div
            ref={containerRef}
            data-testid="score-container"
            style={{
              minHeight: 600,
              padding: 8,
              userSelect: "none",
              cursor: "crosshair",
            }}
          />

          {/* Past-Q&A overlay layer: clickable faint highlights */}
          <div style={{
            position: "absolute",
            top: 8,
            left: 8,
            pointerEvents: "none", // children opt into clicks individually
            zIndex: 10, // above alphaTab's tile DIVs (z-index:1)
          }}>
            {pastRects.map((e) =>
              e.rects.map((r, i) => {
                const isActive = e.id === activeHistoryId;
                if (isActive) return null; // active one drawn in foreground layer
                return (
                  <div
                    key={`${e.id}-${i}`}
                    data-entry-id={e.id}
                    title={historyById[e.id]?.question ?? ""}
                    onClick={handlePastRectClick}
                    style={{
                      position: "absolute",
                      left: r.x,
                      top: r.y,
                      width: r.w,
                      height: r.h,
                      background: "rgba(100, 160, 230, 0.18)",
                      borderBottom: "2px solid rgba(80, 140, 220, 0.55)",
                      borderRadius: 2,
                      boxSizing: "border-box",
                      pointerEvents: "auto",
                      cursor: "pointer",
                    }}
                    onMouseEnter={(ev) => {
                      (ev.currentTarget as HTMLElement).style.background = "rgba(100, 160, 230, 0.32)";
                    }}
                    onMouseLeave={(ev) => {
                      (ev.currentTarget as HTMLElement).style.background = "rgba(100, 160, 230, 0.18)";
                    }}
                  />
                );
              }),
            )}
          </div>

          {/* Active selection overlay (foreground; non-interactive so drags pass through) */}
          <div style={{
            position: "absolute",
            top: 8,
            left: 8,
            pointerEvents: "none",
            zIndex: 10, // above alphaTab's tile DIVs (z-index:1)
          }}>
            {activeRects.map((r, i) => (
              <div
                key={i}
                style={{
                  position: "absolute",
                  left: r.x,
                  top: r.y,
                  width: r.w,
                  height: r.h,
                  background: activeEntry
                    ? "rgba(80, 140, 220, 0.35)"
                    : "rgba(255, 196, 0, 0.32)",
                  borderTop: activeEntry
                    ? "2px solid rgba(40, 100, 200, 0.9)"
                    : "2px solid rgba(230, 165, 0, 0.85)",
                  borderBottom: activeEntry
                    ? "2px solid rgba(40, 100, 200, 0.9)"
                    : "2px solid rgba(230, 165, 0, 0.85)",
                  borderRadius: 3,
                  boxSizing: "border-box",
                  pointerEvents: "none", // pointer-events is not inherited; explicit so clicks pass through to past rects beneath
                }}
              />
            ))}
          </div>
        </div>
      </main>

      <aside style={{
        position: "sticky",
        top: 16,
        maxHeight: "calc(100vh - 32px)",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}>
        {analysis ? (
          <>
            <section style={{ background: "#f4f4f4", padding: 12, borderRadius: 6, fontSize: 13 }}>
              <div><strong>Key:</strong> {analysis.key.root} {analysis.key.mode} <span style={{ color: "#666" }}>(conf {analysis.key.confidence.toFixed(2)})</span></div>
              <div><strong>Tempo:</strong> {analysis.tempo} BPM · <strong>Time:</strong> {analysis.timeSig[0]}/{analysis.timeSig[1]}</div>
              <div><strong>Bars:</strong> {barCount} · <strong>Notes:</strong> {analysis.noteCount}</div>
              <div><strong>Track:</strong> {trackName}</div>
              <div style={{ marginTop: 8 }}>
                <button onClick={requestOverview} disabled={overviewLoading}>
                  {overviewLoading ? "Thinking..." : overview ? "Regenerate overview" : "Get overview"}
                </button>
              </div>
            </section>

            {overview && (
              <section className="markdown" style={{ background: "#f0f7ff", padding: "4px 14px", borderRadius: 6, fontSize: 14 }}>
                {overviewFromCache && (
                  <div style={{ color: "#5a7d99", fontSize: 11, paddingTop: 8 }}>
                    (cached — click Regenerate to refresh)
                  </div>
                )}
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{overview}</ReactMarkdown>
              </section>
            )}

            {activeEntry ? (
              <section style={{ background: "#eaf2fc", padding: 12, borderRadius: 6, border: "1px solid #b3cdee" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <strong style={{ color: "#1f4f8a" }}>Past question</strong>
                  <button
                    onClick={closePastEntry}
                    style={{ fontSize: 12, background: "transparent", border: "none", color: "#1f4f8a", cursor: "pointer" }}
                  >
                    close ✕
                  </button>
                </div>
                <div style={{ fontSize: 11, color: "#456", marginBottom: 8 }}>
                  bar {activeEntry.fromBar}{activeEntry.toBar !== activeEntry.fromBar ? `–${activeEntry.toBar}` : ""}
                  {" · "}{new Date(activeEntry.timestamp).toLocaleString()}
                </div>
                <div style={{ marginBottom: 8, fontWeight: 500 }}>{activeEntry.question}</div>
                <div className="markdown" style={{ background: "#fff", padding: "4px 14px", borderRadius: 4, fontSize: 14 }}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{activeEntry.answer}</ReactMarkdown>
                </div>
                <button
                  onClick={removeActive}
                  style={{ marginTop: 8, fontSize: 11, color: "#a55", background: "transparent", border: "none", cursor: "pointer", padding: 0 }}
                >
                  delete
                </button>
              </section>
            ) : (
              <section style={{ background: "#fff8e7", padding: 12, borderRadius: 6, border: "1px solid #e6d590" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <strong>Ask about selection</strong>
                  <span style={{ fontSize: 11, color: "#666" }}>±{SURROUNDING_PADDING} bars context</span>
                </div>
                <div style={{ fontSize: 12, color: "#444", marginBottom: 8, minHeight: 18 }}>
                  {selFromIdx < 0 ? (
                    <span style={{ color: "#999" }}>Drag across notes on the tab to select.</span>
                  ) : (
                    <>
                      {selectionLabel}{" "}
                      <span style={{ color: "#888" }}>
                        ({selectionNoteCount} {selectionNoteCount === 1 ? "note" : "notes"})
                      </span>
                    </>
                  )}
                </div>
                <textarea
                  placeholder="why does this fill work over the IV chord?"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  rows={3}
                  style={{ width: "100%", padding: 6, fontFamily: "inherit", boxSizing: "border-box" }}
                />
                <div style={{ marginTop: 8 }}>
                  <button onClick={askQuestion} disabled={qaLoading || !question.trim() || selFromIdx < 0}>
                    {qaLoading ? "Thinking..." : "Ask"}
                  </button>
                </div>
                {answer && (
                  <div className="markdown" style={{ background: "#fffefa", marginTop: 12, padding: "4px 14px", borderRadius: 4, fontSize: 14 }}>
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{answer}</ReactMarkdown>
                  </div>
                )}
                {history.length > 0 && (
                  <div style={{ marginTop: 10, fontSize: 11, color: "#888" }}>
                    {history.length} past {history.length === 1 ? "question" : "questions"} on this tab — click any blue highlight to view.
                  </div>
                )}
              </section>
            )}
          </>
        ) : (
          <section style={{ background: "#f4f4f4", padding: 16, borderRadius: 6, color: "#666", fontSize: 14 }}>
            Drop a .gp file to start. Then drag across notes on the tab to select and ask a question. Past Q&As show as blue highlights — click one to revisit.
          </section>
        )}
      </aside>

      {picker && (
        <div
          data-popup="past-picker"
          style={{
            position: "fixed",
            left: Math.min(picker.x + 6, window.innerWidth - 340),
            top: Math.min(picker.y + 6, window.innerHeight - 40 - picker.entries.length * 40),
            zIndex: 100,
            background: "white",
            border: "1px solid #b3cdee",
            borderRadius: 6,
            boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
            padding: 6,
            width: 320,
            maxHeight: 360,
            overflowY: "auto",
            fontSize: 13,
          }}
        >
          <div style={{ padding: "4px 8px", color: "#666", fontSize: 11 }}>
            {picker.entries.length} questions at this spot
          </div>
          {picker.entries.map((entry) => (
            <button
              key={entry.id}
              onClick={() => {
                openPastEntry(entry);
                setPicker(null);
              }}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                background: "transparent",
                border: "none",
                padding: "6px 8px",
                borderRadius: 4,
                cursor: "pointer",
                fontSize: 13,
                fontFamily: "inherit",
              }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = "#eaf2fc")}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = "transparent")}
            >
              <div style={{ color: "#456", fontSize: 11 }}>
                bar {entry.fromBar}{entry.toBar !== entry.fromBar ? `–${entry.toBar}` : ""}
                {" · "}
                {new Date(entry.timestamp).toLocaleString()}
              </div>
              <div style={{ marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {entry.question}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
