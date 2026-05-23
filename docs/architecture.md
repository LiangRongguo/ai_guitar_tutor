# Architecture — v0 Spike (current state)

This documents what's actually built right now, not the full v1/v2 design (see [`../README.md`](../README.md) for that).

## End-to-end flow

```mermaid
flowchart TD
    U[User drops .gp file] --> R[App.tsx onFileChange]
    R -->|ArrayBuffer| AT[alphaTab.AlphaTabApi.load]
    AT -->|parses + renders score| C[score object<br/>tracks/bars/beats/notes]
    AT -->|scoreLoaded event| EX[extract.ts: extractFacts]
    EX --> F[ExtractedFacts<br/>tempo, timeSig,<br/>pitchClassWeights 12,<br/>noteCount]
    F --> KD[keyDetect.ts: detectKey]
    KD -->|KS correlation| K[KeyResult<br/>root, mode, confidence]
    K --> S[React state: analysis]
    F --> S
    S --> UI[Grey facts card]
    UI -->|user clicks Get overview| FE[fetch POST /api/explain]
    FE -->|Vite proxy :5173 → :3000| API[server/index.ts]
    API -->|reads| P[prompts/overview.txt<br/>system prompt]
    API -->|messages.create| ANT[Anthropic API<br/>claude-sonnet-4-6]
    ANT -->|response.content text| API
    API -->|JSON text| FE
    FE --> OV[Blue overview card]
```

## What runs where

```mermaid
flowchart LR
    subgraph Browser [Browser — Vite dev server :5173]
        A[React + alphaTab]
        B[Krumhansl-Schmuckler<br/>in-browser, deterministic]
    end
    subgraph Node [Local Node — Express :3000]
        C[/api/explain proxy<br/>holds ANTHROPIC_API_KEY/]
    end
    subgraph Cloud
        D[Anthropic API]
    end
    A -->|/api/* proxied| C
    B --> A
    C --> D
```

Key point: **the API key never leaves the Node process.** The browser only ever sees the proxy at `/api/explain`.

## File map

| Path | Role |
|---|---|
| `src/main.tsx` | React root |
| `src/App.tsx` | UI: drop zone, alphaTab mount, facts card, overview button |
| `src/analyzer/extract.ts` | Walks alphaTab `Score` → tempo, time sig, pitch-class weight vector |
| `src/analyzer/keyDetect.ts` | Krumhansl-Schmuckler correlation → `{root, mode, confidence}` |
| `src/types.ts` | `KeyResult`, `SpikeAnalysis` |
| `server/index.ts` | Express `/api/explain`, one Anthropic call |
| `server/prompts/overview.txt` | System prompt enforcing grounding rules |
| `vite.config.ts` | Proxies `/api/*` → `:3000` so browser has no CORS |
| `.npmrc` | Project-local registry override (`registry.npmmirror.com`) |

## How the grey facts are decided

Four fields show in the grey card. Each one comes from a different place:

### 1. Tempo — taken from the file

```
score.tempo  (alphaTab's parsed value, BPM)
```

Set in `extract.ts:14`. Whatever Guitar Pro stored is what we show. Rounded to integer. No inference.

### 2. Time signature — taken from the file (first bar)

```
score.tracks[0].staves[0].bars[0].masterBar.timeSignatureNumerator / Denominator
```

Set in `extract.ts:22-27`. We only look at the first bar; if the song changes meter mid-song, the spike doesn't know. (V1 would track this per section.)

### 3. Note count — counted while building the weight vector

`extract.ts:40-48` walks every beat in every voice in every bar in every track. For each playable note (skipping dead notes and tie-destinations to avoid double-counting), it:

- Converts MIDI pitch to pitch class: `midi % 12` → `0..11` (C, C#, D, ..., B)
- Computes a duration weight: `4 / beat.duration` — i.e. a whole note (duration=1) contributes 4 beats of weight, a quarter (4) contributes 1, an eighth (8) contributes 0.5
- Adds that weight to the pitch class's bucket in a 12-element array
- Increments `noteCount`

So `noteCount` is the total number of distinct note events analyzed, not the total bars or beats.

### 4. Key + confidence — Krumhansl-Schmuckler correlation

This is the only step that involves real music-theory reasoning. It's a classic 1982 algorithm.

**Input**: the 12-element weight vector from step 3. Each cell is "how much total beat-duration was spent on each pitch class across the whole song."

**Reference data**: two known profiles for what a typical major or minor key's pitch-class distribution looks like (derived from a large corpus of tonal music):

```
Major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
       (root has highest weight, then 5th, then 3rd, etc.)
Minor: [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
```

**Algorithm** (`keyDetect.ts`):

```mermaid
flowchart TD
    W[Pitch-class weight vector<br/>length 12] --> L[For each of 24 candidate keys:<br/>12 majors + 12 minors]
    L --> RT[Rotate the major/minor profile<br/>to put the candidate root at index 0]
    RT --> CR[Pearson correlation between<br/>rotated profile and weight vector]
    CR --> CH[Track best correlation + runner-up]
    CH --> BEST[Best score → root + mode]
    CH --> RUNNER[Runner-up → separation]
    BEST --> CONF["confidence = 0.7×best + 0.3×separation"]
    RUNNER --> CONF
    CONF --> OUT["{root, mode, confidence}"]
```

So "A minor (0.82)" means: among all 24 possible keys, the major/minor profile that best matched our weight vector — when rotated so A is the root — was the A minor profile, with a Pearson correlation of `best`, and `confidence = 0.7 × best + 0.3 × (best − runnerUp)`.

**What this gets right**: songs with clear diatonic tonality (most pop, rock, blues, folk). The tonic and dominant naturally dominate the weight distribution, so KS picks them up.

**What this gets wrong**:
- **Modal music** — a song in D dorian uses the same notes as C major, so KS will tend to call it C major or A minor depending on which note got the most weight.
- **Relative major/minor ambiguity** — A minor and C major share all the same notes; if the song uses both tonic chords roughly equally, KS may flip-flop.
- **Songs with heavy modulation** — averaging the whole song into one vector smears the modulations together. The "key" becomes a fictional average.
- **Heavy use of chromatic notes** (jazz, metal with chromatic riffs) — pulls the distribution toward "no clear key", lowering confidence.
- **Pickup measures and intros** counted into the weight — a long intro on the V chord can bias detection.

That's exactly why README §11 lists "key detection wrong on modal/jazz" as risk #1 and proposes a user-override control for v1. The spike intentionally has no override — it's there to measure how often KS is wrong on this user's tab library before investing in UI.

### Confidence is heuristic, not calibrated

`confidence = 0.7 × best + 0.3 × separation` is a made-up formula. The "best" Pearson r is typically 0.6–0.9 for clear tonal music. The "separation" (best minus runner-up) is typically 0.05–0.2 when KS is sure, and <0.02 when it's confused between relative major/minor.

So a confidence of 0.85 typically means *both* "high correlation with the winning profile" *and* "well-separated from the second-best guess." A confidence of 0.5 often means the relative-major/minor pair are nearly tied.

This number is a starting point — it should be recalibrated after running against the user's known-song library (README §13 Rec #2).
