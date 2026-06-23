import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import sharp from "sharp";
import { scrubAndStore } from "@/lib/privacy";
import { getIvfCycleById } from "@/lib/db";
import { callLLM, callLLMVision, isLLMEnabled, GeminiAuthError, isClaudeEnabled } from "@/lib/aiProvider";
import type { StimExtractResult } from "@/lib/ivfExtract";
import type { Medication, TriggerData } from "@/lib/db";

export const maxDuration = 300;

// ─── Extraction Prompts ───────────────────────────────────────────────────────

const SCHEMA = `{
  "date": "YYYY-MM-DD or null",
  "medications": [{ "name": string, "dose": number, "unit": string, "time": string|null }],
  "labs": {
    "e2":   { "value": number, "unit": string } | null,
    "lh":   { "value": number, "unit": string } | null,
    "prog": { "value": number, "unit": string } | null,
    "fsh":  { "value": number, "unit": string } | null
  },
  "follicles": [number, ...],
  "endo_thickness": number | null,
  "trigger": {
    "time": string|null,
    "meds": [{"name": string, "dose": number, "unit": string}],
    "isDual": boolean,
    "retrievalDatetime": string|null,
    "notes": string|null
  } | null,
  "clinical_notes": string | null
}`;

const RULES = `RULES:
1. date: use the monitoring/visit/collection date (prefer this over print/generated dates). YYYY-MM-DD.
2. medications: extract each injection/oral medication with exact dose and unit. [] if none.
3. labs.e2: prefer pmol/L; if pg/mL in the document, set unit to "pg/mL". null if not present.
4. follicles: expand grouped notation — "3 follicles at 14mm, 2 at 12mm" → [14,14,14,12,12]. [] if none.
5. endo_thickness: endometrial thickness in mm only. null if absent.
6. trigger: only populate if trigger shot time or trigger medication is explicitly mentioned. null otherwise.
7. clinical_notes: any free-text instructions, nurse messages, or clinical comments. null if absent.
8. Return null for all missing scalar fields. Return [] for missing array fields.`;

export const IVF_STIM_SYSTEM_PROMPT = `You are an IVF clinic data extractor. Extract stimulation cycle data from the document and return ONLY valid JSON matching the schema below. No markdown, no prose, no code fences.

OUTPUT SCHEMA:
${SCHEMA}

${RULES}`;

export const IVF_STIM_VISION_PROMPT = `Extract IVF stimulation cycle data from this clinic document. Return ONLY valid JSON matching the schema below. No markdown, no prose, no code fences.

OUTPUT SCHEMA:
${SCHEMA}

${RULES}`;

// ─── JSON sanitisation (mirrors the private copy in lib/ollama.ts) ────────────

function sanitizeLLMJson(s: string): string {
  return s
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\bNaN\b/g, "null")
    .replace(/\b-?Infinity\b/g, "null");
}

// ─── PII detection from OCR text ─────────────────────────────────────────────

/**
 * Scans OCR-derived text for PII tags inserted by scrubTextForCloud().
 * Non-blocking: if the text file doesn't exist or is unreadable, returns empty.
 */
function detectPiiInText(txtPath: string): { piiDetected: boolean; piiFields: string[] } {
  try {
    if (!fs.existsSync(txtPath)) return { piiDetected: false, piiFields: [] };
    const text = fs.readFileSync(txtPath, "utf8");
    const fields: string[] = [];
    if (/\[REDACTED\]/.test(text)) fields.push("patient name / ID");
    if (/\[NRIC\]/.test(text)) fields.push("NRIC / FIN");
    if (/\[DOB\]/.test(text)) fields.push("date of birth");
    return { piiDetected: fields.length > 0, piiFields: fields };
  } catch {
    return { piiDetected: false, piiFields: [] };
  }
}

// ─── POST handler ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    // 1. Parse multipart form
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const cycleId = formData.get("cycleId") as string | null;
    const forceClaude = formData.get("forceClaude") === "true";

    if (!file || !cycleId) {
      return NextResponse.json({ error: "file and cycleId are required" }, { status: 400 });
    }

    // 2. Validate cycle exists
    const cycle = getIvfCycleById(cycleId);
    if (!cycle) {
      return NextResponse.json({ error: "IVF cycle not found" }, { status: 404 });
    }

    // 3. Guard: LLM must be configured
    if (!isLLMEnabled()) {
      return NextResponse.json(
        { error: "No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)" },
        { status: 503 }
      );
    }

    // 4. HEIC → PNG conversion (sharp already a project dependency)
    const isHeic = /\.(heic|heif)$/i.test(file.name);
    const rawBuf = Buffer.from(await file.arrayBuffer());
    const buf = isHeic
      ? await sharp(rawBuf).png().toBuffer()
      : rawBuf;
    const fname = isHeic
      ? file.name.replace(/\.(heic|heif)$/i, ".png")
      : file.name;

    // 5. Store file (idempotent — skips if hash already on disk)
    const { filePath, ext } = await scrubAndStore(buf, fname);

    // 6. PII pre-check for non-text files (non-blocking)
    //    scrubAndStore saves OCR output as a .txt sibling when macOS Vision succeeds.
    //    That .txt has already had PII replaced with [REDACTED] / [NRIC] / [DOB] tags.
    let piiDetected = false;
    let piiFields: string[] = [];

    if (ext !== ".txt") {
      const txtSibling = filePath.replace(/\.(png|pdf)$/, ".txt");
      ({ piiDetected, piiFields } = detectPiiInText(txtSibling));
    }

    // 7. Extract via appropriate LLM path
    let response: string | null = null;

    if (ext === ".txt") {
      const raw = fs.readFileSync(filePath, "utf8");
      response = await callLLM(IVF_STIM_SYSTEM_PROMPT, raw, { jsonMode: true, forceClaude });
    } else {
      // .pdf or .png → vision path
      const base64 = fs.readFileSync(filePath).toString("base64");
      const mimeType = ext === ".pdf" ? "application/pdf" : "image/png";
      response = await callLLMVision(base64, mimeType, IVF_STIM_VISION_PROMPT, { forceClaude });
      if (!response) {
        return NextResponse.json(
          { error: "Vision LLM unavailable — configure GOOGLE_CLOUD_PROJECT for Gemini Vision" },
          { status: 503 }
        );
      }
    }

    // 8. Parse JSON from LLM response
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return NextResponse.json(
        { error: "LLM returned no valid JSON", raw: response },
        { status: 500 }
      );
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(sanitizeLLMJson(jsonMatch[0]));
    } catch (parseErr) {
      return NextResponse.json(
        { error: "Failed to parse LLM JSON", raw: jsonMatch[0] },
        { status: 500 }
      );
    }

    // 9. Coerce into StimExtractResult with safe defaults
    const medications: Medication[] = Array.isArray(parsed.medications)
      ? (parsed.medications as Medication[]).filter(
          (m) => m && typeof m.name === "string" && m.name.trim()
        )
      : [];

    const rawLabs = (parsed.labs ?? {}) as Record<string, { value: number; unit: string } | null>;

    const follicles: number[] = Array.isArray(parsed.follicles)
      ? (parsed.follicles as unknown[])
          .map(Number)
          .filter((n) => Number.isFinite(n) && n > 0)
      : [];

    const rawTrigger = parsed.trigger as TriggerData | null | undefined;
    const trigger: TriggerData | null =
      rawTrigger && typeof rawTrigger === "object"
        ? {
            time: rawTrigger.time ?? null,
            meds: Array.isArray(rawTrigger.meds) ? rawTrigger.meds : [],
            isDual: Boolean(rawTrigger.isDual),
            retrievalDatetime: rawTrigger.retrievalDatetime ?? null,
            notes: rawTrigger.notes ?? undefined,
          }
        : null;

    const result: StimExtractResult = {
      date: typeof parsed.date === "string" ? parsed.date : null,
      medications,
      labs: {
        e2:   rawLabs.e2   ?? undefined,
        lh:   rawLabs.lh   ?? undefined,
        prog: rawLabs.prog ?? undefined,
        fsh:  rawLabs.fsh  ?? undefined,
      },
      follicles,
      endo_thickness:
        typeof parsed.endo_thickness === "number" ? parsed.endo_thickness : null,
      trigger,
      clinical_notes:
        typeof parsed.clinical_notes === "string" ? parsed.clinical_notes : null,
      piiDetected: piiDetected || undefined,
      piiFields: piiFields.length > 0 ? piiFields : undefined,
    };

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof GeminiAuthError) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: isClaudeEnabled() });
    }
    console.error("POST /api/ivf/extract:", err);
    return NextResponse.json(
      { error: "Extraction failed", detail: String(err) },
      { status: 500 }
    );
  }
}
