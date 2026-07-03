import fs from "fs";
import { checkOllama } from "./ollama";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://localhost:11434";
// Reuse the same local vision model as the extraction fallback.
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "llama3.2-vision";

const PII_PROMPT = `You are a privacy scanner. Look at this document image and report which categories of personal identifying information are VISIBLE. Return ONLY a JSON array of strings, choosing from exactly these labels:
"patient name", "NRIC / FIN / ID number", "date of birth", "home address", "phone number".
Include a label only if that information is actually visible in the image. Return [] if none are present. No prose, no markdown.`;

export interface PiiScanOutcome {
  /** True only when a local scan actually ran (Ollama up + image input). */
  scanned: boolean;
  /** Human-readable PII categories detected in the image. */
  piiFields: string[];
}

/**
 * Local, on-device PII pre-scan for an image before it is sent to the cloud LLM.
 *
 * Uses Ollama llama3.2-vision when available. Never throws and never blocks: if Ollama
 * is down, not installed, or the input is a PDF (which this vision model can't rasterise),
 * it returns `{ scanned: false }` so the caller falls back to a generic consent prompt.
 *
 * This is the local "alert before cloud" step required by the PII handling rule in
 * CLAUDE.md — it informs the user; the user decides whether to proceed.
 */
export async function scanImageForPii(filePath: string, ext: string): Promise<PiiScanOutcome> {
  // Only raster images can be scanned by the vision model. PDFs → not scanned.
  if (ext !== ".png") return { scanned: false, piiFields: [] };

  if (!(await checkOllama())) return { scanned: false, piiFields: [] };

  try {
    const base64 = fs.readFileSync(filePath).toString("base64");
    const res = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        prompt: PII_PROMPT,
        images: [base64],
        stream: false,
        format: "json",
        options: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) return { scanned: false, piiFields: [] };

    const json = (await res.json()) as { response?: string };
    const raw = json.response ?? "[]";
    const match = raw.match(/\[[\s\S]*\]/);
    const parsed = JSON.parse(match ? match[0] : raw) as unknown;
    const piiFields = Array.isArray(parsed)
      ? parsed.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : [];
    return { scanned: true, piiFields };
  } catch {
    // Any failure → treat as "could not verify" so the caller still gates the send.
    return { scanned: false, piiFields: [] };
  }
}
