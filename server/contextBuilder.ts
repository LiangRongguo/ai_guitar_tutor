// Serializes selected notes + surrounding bars for the QA prompt.
// Format from README §9.4: `bar N pos M: E4(8) G4(8) ...`

export type WireBar = {
  index: number;
  onsets: {
    pos: number;
    duration: number;
    pitches: string[];
  }[];
};

export type BeatRef = { bar: number; pos: number };

export type WireNote = {
  bar: number;
  pos: number;
  duration: number;
  pitches: string[];
};

export type ContextInput = {
  analysis: {
    key: { root: string; mode: string; confidence: number };
    tempo: number;
    timeSig: [number, number];
    noteCount: number;
  };
  bars: WireBar[]; // surrounding bars (selected ± padding)
  selection: {
    from: BeatRef;
    to: BeatRef;
    notes: WireNote[]; // precise list of beats inside the selection
  };
  question: string;
};

function formatPitches(pitches: string[], duration: number): string {
  if (pitches.length === 0) return `rest(${duration})`;
  return pitches.map((p) => `${p}(${duration})`).join(" ");
}

export function formatBars(bars: WireBar[], selection?: ContextInput["selection"]): string {
  const inSel = new Set<string>();
  if (selection) {
    for (const n of selection.notes) inSel.add(`${n.bar}:${n.pos}`);
  }
  return bars
    .map((bar) => {
      if (bar.onsets.length === 0) return `bar ${bar.index}: (empty)`;
      const parts = bar.onsets
        .map((o) => {
          const marker = inSel.has(`${bar.index}:${o.pos}`) ? "*" : " ";
          return `${marker}pos ${o.pos}: ${formatPitches(o.pitches, o.duration)}`;
        })
        .join("  ");
      return `bar ${bar.index}: ${parts}`;
    })
    .join("\n");
}

function formatSelection(sel: ContextInput["selection"]): string {
  const head =
    sel.from.bar === sel.to.bar && sel.from.pos === sel.to.pos
      ? `bar ${sel.from.bar} beat ${sel.from.pos}`
      : `bar ${sel.from.bar} beat ${sel.from.pos} → bar ${sel.to.bar} beat ${sel.to.pos}`;
  const notes = sel.notes
    .map((n) => `  bar ${n.bar} beat ${n.pos}: ${formatPitches(n.pitches, n.duration)}`)
    .join("\n");
  return `${head}\n${notes}`;
}

export function buildUserMessage(input: ContextInput): string {
  const { analysis, bars, selection, question } = input;
  return [
    "# Global facts",
    JSON.stringify(analysis, null, 2),
    "",
    "# User's selection (this is what the question is about)",
    formatSelection(selection),
    "",
    "# Surrounding bars (selected ± context bars)",
    "Notation: `pos N` = Nth beat onset within the bar (1-indexed); `pitch(D)` = pitch as a 1/D note (8=eighth, 4=quarter, 16=sixteenth); simultaneous pitches share an onset. `rest(D)` = a rest of that duration. Beats inside the user's selection are prefixed `*`.",
    "",
    formatBars(bars, selection),
    "",
    "# Student question",
    question,
  ].join("\n");
}
