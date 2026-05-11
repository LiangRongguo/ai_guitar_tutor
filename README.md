# AI Guitar Theory Tutor — PRD + Technical Design

> Status: draft v0 · Author: Rongguo · Last updated: 2026-05-11

---

## 1. Problem

Practicing from Guitar Pro tabs builds muscle memory without musical understanding. You learn *what* notes to play but not *why* they work — what key it's in, why a fill sits well over the changes, when a note is borrowed from another scale. Existing tools (Hooktheory, Soundslice) do partial analysis; none act as a conversational teacher tied to your actual practice file.

## 2. Users

- **v0–v1**: just me. Goal is to convert "I can play this" into "I understand this."
- **v2+**: intermediate guitarists with ~5+ years playing, weak formal theory, who want a tutor on demand.

## 3. Goals

1. On any uploaded GP file, produce a trustworthy theory analysis: key, mode, tempo, time signature, swing feel, chord progression with Roman numerals, scales per section.
2. Let user select any range of bars and ask natural-language questions; get teacher-style answers grounded in actual content of those bars.
3. Accurate enough that I trust it on songs I already understand — that's the personal sanity check.

## 4. Non-goals

- Audio transcription (input is always a GP file).
- "Play along and grade me" scoring.
- Notation editing — read-only viewer.
- Multi-user, sharing, social.

## 5. Success Criteria (personal)

- After 5 songs analyzed with the tool, I can recite each song's key, progression in RN, and one "why this sounds good" observation from memory.
- ≤1 factual error per song's analysis.

## 6. User Stories

1. **Load & overview** — drop in a `.gp` file, get a teaching-style overview paragraph within ~5s.
2. **Bar-level question** — select bars 9–12, ask "why does this fill work over the IV chord?", get an answer grounded in the actual notes in those bars.
3. **Override** — analysis says C major but I know it's A minor; one click corrects it and the LLM uses my override.
4. **Technique drill-down (v2)** — hover a bend/slide/tapping pattern, get inline practice tips.

## 7. Scope by Version

| Capability | v0 (1 weekend) | v1 (2–3 weekends) | v2 (later) |
|---|---|---|---|
| GP file rendering | alphaTab | + synced playback | + bar bookmarks |
| Deterministic analysis | key, tempo, time sig | + chords, RN, scales, swing | + technique tags |
| Overview LLM call | yes | yes | yes |
| Bar-select Q&A | one-shot | + ±4 bars context | + multi-turn chat |
| Knowledge base | — | — | YouTube/Bilibili RAG |
| Persistence | — | IndexedDB cache | + per-song notes |
| Key/chord override | — | yes | yes |

---

# Technical Design

## 8. Architecture

```mermaid
flowchart LR
    subgraph Browser
        A[Drop .gp/.gpx] --> B[alphaTab renderer]
        B --> C[Score model<br/>tracks/bars/notes]
        C --> D[Analyzer<br/>Tonal.js + custom KS]
        D --> E[Analysis cache<br/>IndexedDB, keyed by file hash]
        B --> F[Bar selection handler]
        F --> G[Context builder<br/>selected ± 4 bars + facts]
        D --> H[Overview card]
        G --> I[Q&A drawer]
    end
    H --> J[/api/explain proxy/]
    I --> J
    J --> K[Anthropic API<br/>Claude Sonnet 4.6]

    subgraph v2 [v2 — Knowledge Base]
        L[Song title detect] --> M[YouTube/Bilibili<br/>transcript fetch]
        M --> N[Chunk + embed]
        N --> O[sqlite-vec local store]
        I -.retrieve.-> O
    end
```

## 9. Components

### 9.1 Frontend

- **Vite + React + TypeScript**. No SSR, no Next.js — keep it minimal.
- **alphaTab** for rendering *and* parsing — exposes `alphaTab.api.score`, a full music data model after load. Handles `.gp`, `.gp3-5`, `.gpx`, `.gp7`, MusicXML. Has events for bar/beat clicks, playback sync, position changes.
- **shadcn/ui** (or Mantine) for the side panel chrome — overview card, Q&A drawer, settings.

### 9.2 Analyzer — in-browser, deterministic

The whole point of this layer: **correctness, not eloquence**. The LLM is downstream and explains; this layer states facts.

- **Tonal.js** for primitives: note names, intervals, scales, chord detection, RN helpers.
- **Key detection**: Krumhansl-Schmuckler over full note-duration distribution. Tonal doesn't ship this directly — ~50 lines using the published major/minor profiles. Output: `{ root, mode, confidence }`.
- **Chord per bar**: prefer chord symbols from GP file if present (`beat.chord`). Otherwise infer from simultaneously sounding notes + bass note. Show confidence.
- **Roman numerals**: derive from key + chord using `RomanNumeral.from()`. Flag chords outside the diatonic set as "borrowed" with a guess at the source mode (♭VII → mixolydian, iv in major → minor borrowing, etc.).
- **Scale per section**: most-likely parent scale from notes used in that section. Sections come from GP markers if present; otherwise heuristic on chord changes.
- **Swing detection**: bin note onsets within each beat. If off-beat 8ths sit at ~60–66% of beat instead of 50%, mark swung with the ratio.

### 9.3 LLM Layer

- **Single backend endpoint** `/api/explain` (Vercel function or local Node). Browser never holds the API key.
- Two prompt templates with strict grounding:
  - **`overview.txt`** — receives `{ analysis_json }`, returns one paragraph. System prompt: *"Only state theory facts present in the JSON. If a claim isn't grounded, omit it."*
  - **`qa.txt`** — receives `{ analysis_json, selected_bars, surrounding_bars, question }`. Same grounding rule + *"If the question needs knowledge outside the provided facts, say so explicitly rather than guess."*
- **Model**: Claude Sonnet 4.6. Strong at structured reasoning, cheap enough for personal use. Swap to Opus for harder explanatory questions later.
- **Streaming** for Q&A responses.

### 9.4 Context Builder

- Selected bars + ±4 bars context + global facts → compact JSON (<4k tokens typical).
- Tab notes serialize compactly: `bar 9 beat 1: E4(8) G4(8) B4(4) ...` instead of verbose objects.

### 9.5 (v2) Knowledge Base

- For each song, paste analysis-video URLs (YouTube, Bilibili).
- Python sidecar fetches transcripts (`youtube-transcript-api`, `bilibili-api-python`), chunks ~500 tokens, embeds with `text-embedding-3-small`, stores in **sqlite-vec** (zero-deploy, file-based).
- At Q&A time, retrieve top-3 chunks scored against `{ selected bars notes + current section's chord progression + question }`. Prepend to LLM context with attribution.
- LLM is instructed to cite the source so I can verify against the actual video — YouTube guitar analysis is uneven in quality.

## 10. Data Model

```typescript
type Note = {
  pitch: string;          // e.g. "E4"
  duration: string;       // e.g. "8n", "4n"
  beat: number;           // 1-indexed beat within bar, fractional ok
  string?: number;        // guitar string (1=high E)
  fret?: number;
};

type Bar = {
  index: number;
  notes: Note[];
  chord?: string;         // e.g. "Dm7"
  rn?: string;            // e.g. "ii7"
  borrowed?: { from: string };  // e.g. "mixolydian"
};

type Section = {
  startBar: number;
  endBar: number;
  scale: string;          // e.g. "A dorian"
  mode: string;
};

type Analysis = {
  fileHash: string;
  key: {
    root: string;
    mode: string;
    confidence: number;
    userOverride?: boolean;
  };
  tempo: number;
  timeSig: [number, number];
  swing: { detected: boolean; ratio?: number };
  bars: Bar[];
  sections: Section[];
};
```

## 11. Key Risks & Mitigations

1. **Key detection wrong on modal/jazz** → user-override control; persist override in IndexedDB; LLM respects override.
2. **Chord detection wrong on sparse guitar voicings** (root + 3rd often missing) → prefer GP file's chord symbols; if absent, surface confidence and let user correct.
3. **LLM hallucinates despite grounded facts** → strict system prompt + post-hoc validator that checks every theory term (key, RN, scale, mode name) in the response appears somewhere in `analysis_json`; flag unmatched claims in the UI as "unverified."
4. **alphaTab gaps on newer GP versions** → test with the GP version actually used first; fall back to MusicXML export if needed.
5. **API cost runaway** → cache overview by file hash; debounce Q&A; show token usage in the UI.

## 12. Open Questions

- **LLM provider**: API (Anthropic, ~$5–10/mo for personal use) vs. local Ollama (free, slower, weaker)? Start API for v0 to derisk the *teaching quality* question first; revisit local later if useful.
- **Deploy**: local-only (simplest, no auth, no hosting) vs. Vercel (cross-device). Local-only for v0.
- **Practice mode**: tempo ramp + session tracking — in scope eventually, or out?

## 13. Recommended Next Moves

1. **Build a ~100-line spike first** — alphaTab loading a file + Tonal.js key detection on the note distribution + one Anthropic call. Confirms the data is extractable cleanly before investing in UI. ~2–3 hours.
2. **Test the analyzer against songs I already know** — pick 5 songs where I know the key/progression by ear or by chord chart. Run the analyzer cold. If it gets 4/5 right, the rest of the design holds. If 2/5, the analyzer needs more work before any LLM layer is worth building.
3. **Defer the YouTube/Bilibili RAG** until v1 ships and the gap is felt for real.
