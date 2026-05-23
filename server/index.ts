import "dotenv/config";
import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey) {
  console.error("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const OVERVIEW_PROMPT = readFileSync(join(__dirname, "prompts", "overview.txt"), "utf8");

const client = new Anthropic({ apiKey });
const app = express();
app.use(express.json({ limit: "1mb" }));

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

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`[api] listening on http://localhost:${port}`);
});
