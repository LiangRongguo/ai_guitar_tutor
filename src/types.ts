export type KeyResult = {
  root: string;
  mode: "major" | "minor";
  confidence: number;
};

export type SpikeAnalysis = {
  key: KeyResult;
  tempo: number;
  timeSig: [number, number];
  noteCount: number;
};
