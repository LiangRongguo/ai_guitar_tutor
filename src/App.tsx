import { useEffect, useRef, useState } from "react";
import * as alphaTab from "@coderline/alphatab";
import { extractFacts } from "./analyzer/extract";
import { detectKey } from "./analyzer/keyDetect";
import type { SpikeAnalysis } from "./types";

export function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);
  const [analysis, setAnalysis] = useState<SpikeAnalysis | null>(null);
  const [overview, setOverview] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>("");

  useEffect(() => {
    if (!containerRef.current) return;
    const api = new alphaTab.AlphaTabApi(containerRef.current, {
      core: {
        engine: "svg",
        logLevel: 1,
      },
      player: { enablePlayer: false },
    } as any);
    apiRef.current = api;

    api.scoreLoaded.on((score: any) => {
      try {
        const facts = extractFacts(score);
        const key = detectKey(facts.pitchClassWeights);
        setAnalysis({
          key,
          tempo: facts.tempo,
          timeSig: facts.timeSig,
          noteCount: facts.noteCount,
        });
        setOverview("");
        setError("");
      } catch (e: any) {
        setError(`Analysis failed: ${e?.message ?? e}`);
      }
    });

    api.error.on((err: any) => {
      setError(`alphaTab error: ${err?.message ?? String(err)}`);
    });

    return () => api.destroy();
  }, []);

  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setAnalysis(null);
    setOverview("");
    const buf = await file.arrayBuffer();
    apiRef.current?.load(new Uint8Array(buf));
  };

  const requestOverview = async () => {
    if (!analysis) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analysis }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      const data = await res.json();
      setOverview(data.text ?? "");
    } catch (e: any) {
      setError(`Overview failed: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ fontFamily: "system-ui, sans-serif", padding: 16, maxWidth: 1100, margin: "0 auto" }}>
      <h1 style={{ marginTop: 0 }}>AI Guitar Tutor — Spike</h1>

      <input
        type="file"
        accept=".gp,.gp3,.gp4,.gp5,.gpx,.gp7,.xml,.musicxml"
        onChange={onFileChange}
        style={{ marginBottom: 16 }}
      />

      {error && (
        <div style={{ background: "#fee", border: "1px solid #c33", padding: 10, marginBottom: 12 }}>
          {error}
        </div>
      )}

      {analysis && (
        <div style={{ background: "#f4f4f4", padding: 12, marginBottom: 16, borderRadius: 6 }}>
          <strong>Key:</strong> {analysis.key.root} {analysis.key.mode}{" "}
          <span style={{ color: "#666" }}>(conf {analysis.key.confidence.toFixed(2)})</span>{" · "}
          <strong>Tempo:</strong> {analysis.tempo}{" · "}
          <strong>Time:</strong> {analysis.timeSig[0]}/{analysis.timeSig[1]}{" · "}
          <strong>Notes:</strong> {analysis.noteCount}
          <div style={{ marginTop: 8 }}>
            <button onClick={requestOverview} disabled={loading}>
              {loading ? "Thinking..." : "Get overview"}
            </button>
          </div>
        </div>
      )}

      {overview && (
        <div style={{ background: "#f0f7ff", padding: 12, marginBottom: 16, borderRadius: 6, whiteSpace: "pre-wrap" }}>
          {overview}
        </div>
      )}

      <div ref={containerRef} style={{ border: "1px solid #ddd", minHeight: 400, padding: 8 }} />
    </div>
  );
}
