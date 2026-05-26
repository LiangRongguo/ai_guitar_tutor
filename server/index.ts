import "dotenv/config";
import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildUserMessage, type ContextInput } from "./contextBuilder.js";
import {
  appendQA as storeAppendQA,
  deleteQA as storeDeleteQA,
  loadSong,
  setFileName as storeSetFileName,
  setOverview as storeSetOverview,
  validHash,
} from "./store.js";

const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey) {
  console.error("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const OVERVIEW_PROMPT = readFileSync(join(__dirname, "prompts", "overview.txt"), "utf8");
const QA_PROMPT = readFileSync(join(__dirname, "prompts", "qa.txt"), "utf8");

const client = new Anthropic({ apiKey });
const app = express();
app.use(express.json({ limit: "4mb" }));

app.post("/api/explain", async (req, res) => {
  const { analysis } = req.body ?? {};
  if (!analysis) return res.status(400).json({ error: "missing analysis" });

  try {
    const response = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 600,
      system: OVERVIEW_PROMPT,
      messages: [
        { role: "user", content: "Facts:\n" + JSON.stringify(analysis, null, 2) },
      ],
    });
    const block = response.content[0];
    const text = block.type === "text" ? block.text : "";
    res.json({ text });
  } catch (e: any) {
    console.error("[/api/explain]", e?.message ?? e);
    res.status(500).json({ error: e?.message ?? "anthropic call failed" });
  }
});

app.post("/api/qa", async (req, res) => {
  const body = req.body as Partial<ContextInput>;
  if (!body?.analysis || !body?.bars || !body?.selection?.from || !body?.selection?.to || !body?.question) {
    return res.status(400).json({ error: "missing analysis, bars, selection, or question" });
  }

  try {
    const userMessage = buildUserMessage(body as ContextInput);
    const response = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 900,
      system: QA_PROMPT,
      messages: [{ role: "user", content: userMessage }],
    });
    const block = response.content[0];
    const text = block.type === "text" ? block.text : "";
    res.json({ text });
  } catch (e: any) {
    console.error("[/api/qa]", e?.message ?? e);
    res.status(500).json({ error: e?.message ?? "anthropic call failed" });
  }
});

// ---------- Storage endpoints (data/<hash>.json) ----------

app.get("/api/song/:hash", async (req, res) => {
  const hash = req.params.hash;
  if (!validHash(hash)) return res.status(400).json({ error: "invalid hash" });
  try {
    const song = await loadSong(hash);
    res.json(song);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "load failed" });
  }
});

app.put("/api/song/:hash/meta", async (req, res) => {
  const hash = req.params.hash;
  if (!validHash(hash)) return res.status(400).json({ error: "invalid hash" });
  const { fileName } = req.body ?? {};
  if (typeof fileName !== "string") return res.status(400).json({ error: "fileName required" });
  try {
    await storeSetFileName(hash, fileName);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "save failed" });
  }
});

app.put("/api/song/:hash/overview", async (req, res) => {
  const hash = req.params.hash;
  if (!validHash(hash)) return res.status(400).json({ error: "invalid hash" });
  const { text } = req.body ?? {};
  if (typeof text !== "string") return res.status(400).json({ error: "text required" });
  try {
    await storeSetOverview(hash, text);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "save failed" });
  }
});

app.post("/api/song/:hash/qa", async (req, res) => {
  const hash = req.params.hash;
  if (!validHash(hash)) return res.status(400).json({ error: "invalid hash" });
  const { fromBar, toBar, fromPos, toPos, question, answer } = req.body ?? {};
  if (
    typeof fromBar !== "number" ||
    typeof toBar !== "number" ||
    typeof question !== "string" ||
    typeof answer !== "string"
  ) {
    return res.status(400).json({ error: "fromBar, toBar, question, answer required" });
  }
  try {
    const entry = await storeAppendQA(hash, {
      fromBar,
      toBar,
      fromPos: typeof fromPos === "number" ? fromPos : undefined,
      toPos: typeof toPos === "number" ? toPos : undefined,
      question,
      answer,
    });
    res.json(entry);
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "append failed" });
  }
});

app.delete("/api/song/:hash/qa/:id", async (req, res) => {
  const hash = req.params.hash;
  const id = req.params.id;
  if (!validHash(hash)) return res.status(400).json({ error: "invalid hash" });
  try {
    await storeDeleteQA(hash, id);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? "delete failed" });
  }
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`[api] listening on http://localhost:${port}`);
});
