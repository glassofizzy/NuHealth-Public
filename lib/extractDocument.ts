import fs from "fs";
import path from "path";
import { scrubAndStore } from "./privacy";
import { scrubTextForCloud } from "./piiScrubber";
import { scanImageForPii } from "./piiVisionScan";
import {
  callLLM,
  callLLMVision,
  isLLMEnabled,
  isClaudeEnabled,
  GeminiAuthError,
  type LLMMetrics,
} from "./aiProvider";

/**
 * Shared extraction pipeline for every document/image upload surface.
 *
 * Owns the plumbing that used to be copied into each route: file storage (no OCR),
 * the pre-cloud PII consent gate, LLM-first routing (vision for images/PDFs, text+
 * deterministic fallback for pasted text), JSON sanitise/parse, and Gemini auth-error
 * surfacing. Each domain supplies only its prompts, a `coerce` validator, and an
 * optional `fallback`. See the "Adding a document/image upload surface" contract in
 * CLAUDE.md.
 */

export type ExtractOutcome<T> =
  | { ok: true; result: T; piiFields?: string[] }
  | { geminiAuthError: true; claudeAvailable: boolean }
  | { needsConsent: true; piiFields: string[] };

export interface ExtractStructuredOptions<T> {
  /** Provide exactly one input source: */
  fileBuf?: Buffer;          // raw upload (with fileName)
  fileName?: string;
  filePath?: string;         // already-stored file (e.g. biomarker reportId)
  text?: string;             // pasted text

  /** Domain-owned extraction schema. */
  textPrompt: string;
  visionPrompt: string;

  /** Domain-owned validation + safe defaults. */
  coerce: (parsed: unknown) => T;
  /** Optional deterministic fallback for text input when the LLM fails/returns nothing. */
  fallback?: (rawText: string) => T | null;
  /** Optional emptiness check so a 0-result LLM response can trigger `fallback`. */
  isEmpty?: (result: T) => boolean;

  forceClaude?: boolean;
  /** Set true once the user has consented to sending this image/PDF to the cloud. */
  consent?: boolean;
  /** Optional LLM metrics callback, forwarded to the provider call (for trace logging). */
  onMetrics?: (m: LLMMetrics) => void;
}

/**
 * Robustly parse a JSON object OR array out of an LLM response. Strips code fences,
 * `//` and block comments, bare NaN/Infinity, then falls back to extracting the first
 * `{…}`/`[…]` and finally truncating at the last closing brace/bracket.
 */
export function parseLLMJson(raw: string): unknown {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\bNaN\b/g, "null")
    .replace(/\b-?Infinity\b/g, "null")
    .trim();

  try { return JSON.parse(cleaned); } catch { /* fall through */ }

  const candidate = cleaned.match(/\{[\s\S]*\}/)?.[0] ?? cleaned.match(/\[[\s\S]*\]/)?.[0];
  if (candidate) {
    try { return JSON.parse(candidate); } catch { /* fall through */ }
  }

  const lastClose = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
  if (lastClose > 0) {
    try { return JSON.parse(cleaned.slice(0, lastClose + 1)); } catch { /* fall through */ }
  }

  throw new Error(`LLM returned malformed JSON: ${cleaned.slice(0, 120)}…`);
}

/** LLM-first text extraction with optional deterministic fallback. */
async function extractFromText<T>(opts: ExtractStructuredOptions<T>, text: string): Promise<ExtractOutcome<T>> {
  const tryFallback = (): T | null => (opts.fallback ? opts.fallback(text) : null);

  let raw: string;
  try {
    const scrubbed = scrubTextForCloud(text);
    raw = await callLLM(opts.textPrompt, scrubbed, { jsonMode: true, forceClaude: opts.forceClaude, onMetrics: opts.onMetrics });
  } catch (err) {
    if (err instanceof GeminiAuthError) return { geminiAuthError: true, claudeAvailable: isClaudeEnabled() };
    const fb = tryFallback();
    if (fb) return { ok: true, result: fb };
    throw err;
  }

  let result: T;
  try {
    result = opts.coerce(parseLLMJson(raw));
  } catch (err) {
    const fb = tryFallback();
    if (fb) return { ok: true, result: fb };
    throw err;
  }

  // LLM succeeded but produced nothing usable → prefer the deterministic fallback.
  if (opts.isEmpty?.(result)) {
    const fb = tryFallback();
    if (fb && !opts.isEmpty?.(fb)) return { ok: true, result: fb };
  }
  return { ok: true, result };
}

export async function extractStructured<T>(opts: ExtractStructuredOptions<T>): Promise<ExtractOutcome<T>> {
  if (!isLLMEnabled()) {
    throw new Error("No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)");
  }

  try {
    // ── Pasted text ──────────────────────────────────────────────────────────
    if (opts.text !== undefined) {
      return await extractFromText(opts, opts.text);
    }

    // ── Resolve to a stored file ─────────────────────────────────────────────
    let filePath = opts.filePath;
    let ext = filePath ? path.extname(filePath).toLowerCase() : "";
    if (!filePath) {
      if (!opts.fileBuf || !opts.fileName) {
        throw new Error("extractStructured: provide one of text, filePath, or fileBuf+fileName");
      }
      const stored = await scrubAndStore(opts.fileBuf, opts.fileName);
      filePath = stored.filePath;
      ext = stored.ext.toLowerCase();
    }

    // A stored `.txt` only ever comes from pasted text written upstream.
    if (ext === ".txt") {
      return await extractFromText(opts, fs.readFileSync(filePath, "utf8"));
    }

    // ── Image / PDF → vision, gated by the pre-cloud PII consent gate ─────────
    let piiFields: string[] = [];
    if (!opts.consent) {
      const scan = await scanImageForPii(filePath, ext);
      piiFields = scan.piiFields;
      const detectedPii = scan.scanned && scan.piiFields.length > 0;
      const couldNotVerify = !scan.scanned;
      // Ask the user before the cloud send when PII is detected OR when we couldn't
      // verify locally (Ollama down / PDF). Only a clean local scan proceeds silently.
      if (detectedPii || couldNotVerify) {
        return { needsConsent: true, piiFields };
      }
    }

    const base64 = fs.readFileSync(filePath).toString("base64");
    const mimeType = ext === ".pdf" ? "application/pdf" : "image/png";
    const raw = await callLLMVision(base64, mimeType, opts.visionPrompt, { forceClaude: opts.forceClaude, onMetrics: opts.onMetrics });
    if (!raw) {
      throw new Error("Vision LLM unavailable — configure GOOGLE_CLOUD_PROJECT for Gemini Vision");
    }
    return { ok: true, result: opts.coerce(parseLLMJson(raw)), piiFields };
  } catch (err) {
    if (err instanceof GeminiAuthError) {
      return { geminiAuthError: true, claudeAvailable: isClaudeEnabled() };
    }
    throw err;
  }
}
