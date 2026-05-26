// Minimal extraction from an alphaTab Score.
// We type the input loosely (`any`) because alphaTab's model types are
// heavyweight and we only touch a small surface.

export type ExtractedFacts = {
  tempo: number;
  timeSig: [number, number];
  pitchClassWeights: number[]; // length 12, indexed C..B
  noteCount: number;
};

export type NoteOnset = {
  pos: number; // 1-indexed onset index within the bar
  duration: number; // alphaTab Duration enum: 1,2,4,8,16,32 — i.e. 1/N note
  pitches: string[]; // e.g. ["E4", "G4", "B4"]
};

export type ExtractedBar = {
  index: number; // 1-indexed bar number
  onsets: NoteOnset[];
};

export type ExtractedScore = {
  facts: ExtractedFacts;
  bars: ExtractedBar[]; // from the first track only — that's what the LLM reasons about
  trackName: string;
};

const PITCH_NAMES = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];

function midiToName(midi: number): string {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1; // MIDI 60 = C4
  return `${PITCH_NAMES[pc]}${octave}`;
}

export function extractScore(score: any): ExtractedScore {
  const weights = new Array(12).fill(0);
  let noteCount = 0;

  const tempo = Math.round(score?.tempo ?? 120);
  let timeSig: [number, number] = [4, 4];

  const tracks = score?.tracks ?? [];

  // Walk EVERY track for the pitch-class weight vector (better KS signal).
  for (const track of tracks) {
    const staves = track?.staves ?? [];
    for (const stave of staves) {
      const bars = stave?.bars ?? [];
      for (let bi = 0; bi < bars.length; bi++) {
        const bar = bars[bi];

        if (bi === 0 && bar?.masterBar) {
          const num = bar.masterBar.timeSignatureNumerator;
          const den = bar.masterBar.timeSignatureDenominator;
          if (num && den) timeSig = [num, den];
        }

        const voices = bar?.voices ?? [];
        for (const voice of voices) {
          const beats = voice?.beats ?? [];
          for (const beat of beats) {
            const dur = beat?.duration ?? 4;
            const weight = dur > 0 ? 4 / dur : 1;

            const notes = beat?.notes ?? [];
            for (const note of notes) {
              if (note?.isDead || note?.isTieDestination) continue;
              const midi = note?.realValue;
              if (typeof midi !== "number") continue;
              const pc = ((midi % 12) + 12) % 12;
              weights[pc] += weight;
              noteCount++;
            }
          }
        }
      }
    }
  }

  // Walk the FIRST track for per-bar notes — that's what the LLM reasons about.
  const extractedBars: ExtractedBar[] = [];
  const firstTrack = tracks[0];
  const trackName: string = firstTrack?.name ?? "Track 1";

  if (firstTrack) {
    const staves = firstTrack?.staves ?? [];
    const stave = staves.find((s: any) => (s?.bars ?? []).length > 0) ?? staves[0];
    const bars = stave?.bars ?? [];
    for (let bi = 0; bi < bars.length; bi++) {
      const bar = bars[bi];
      const onsets: NoteOnset[] = [];
      // Voice 0 only — that's the main guitar line. Multiple voices are rare
      // in tabs and would muddy beat-index alignment with alphaTab's selection.
      const voice = bar?.voices?.[0];
      const beats = voice?.beats ?? [];
      for (const beat of beats) {
        const pos = (beat?.index ?? 0) + 1; // 1-indexed; matches alphaTab beat.index + 1
        if (beat?.isRest) {
          onsets.push({ pos, duration: beat?.duration ?? 4, pitches: [] });
          continue;
        }
        const dur = beat?.duration ?? 4;
        const notes = beat?.notes ?? [];
        const pitches: string[] = [];
        for (const note of notes) {
          if (note?.isDead || note?.isTieDestination) continue;
          const midi = note?.realValue;
          if (typeof midi !== "number") continue;
          pitches.push(midiToName(midi));
        }
        onsets.push({ pos, duration: dur, pitches });
      }
      extractedBars.push({ index: bi + 1, onsets });
    }
  }

  return {
    facts: { tempo, timeSig, pitchClassWeights: weights, noteCount },
    bars: extractedBars,
    trackName,
  };
}
