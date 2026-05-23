// Minimal extraction from an alphaTab Score.
// We type the input loosely (`any`) because alphaTab's model types are
// heavyweight and we only touch a small surface.

export type ExtractedFacts = {
  tempo: number;
  timeSig: [number, number];
  pitchClassWeights: number[]; // length 12, indexed C..B
  noteCount: number;
};

export function extractFacts(score: any): ExtractedFacts {
  const weights = new Array(12).fill(0);
  let noteCount = 0;

  const tempo = Math.round(score?.tempo ?? 120);
  let timeSig: [number, number] = [4, 4];

  const tracks = score?.tracks ?? [];
  for (const track of tracks) {
    const staves = track?.staves ?? [];
    for (const stave of staves) {
      const bars = stave?.bars ?? [];
      for (let bi = 0; bi < bars.length; bi++) {
        const bar = bars[bi];

        // capture the time sig of the first bar we see
        if (bi === 0 && bar?.masterBar) {
          const num = bar.masterBar.timeSignatureNumerator;
          const den = bar.masterBar.timeSignatureDenominator;
          if (num && den) timeSig = [num, den];
        }

        const voices = bar?.voices ?? [];
        for (const voice of voices) {
          const beats = voice?.beats ?? [];
          for (const beat of beats) {
            // weight by beat duration: alphaTab Duration enum — quarter=4, eighth=8, etc.
            // duration value n means a 1/n note; weight = 4/n in beats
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

  return { tempo, timeSig, pitchClassWeights: weights, noteCount };
}
