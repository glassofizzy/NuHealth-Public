import { NextRequest, NextResponse } from "next/server";
import { getIvfCycleById } from "@/lib/db";
import { isLLMEnabled } from "@/lib/aiProvider";
import { extractStructured } from "@/lib/extractDocument";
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

// ─── Coercion into StimExtractResult with safe defaults ───────────────────────

function coerceStim(raw: unknown): StimExtractResult {
  const parsed = (raw ?? {}) as Record<string, unknown>;

  const medications: Medication[] = Array.isArray(parsed.medications)
    ? (parsed.medications as Medication[]).filter(m => m && typeof m.name === "string" && m.name.trim())
    : [];

  const rawLabs = (parsed.labs ?? {}) as Record<string, { value: number; unit: string } | null>;

  const follicles: number[] = Array.isArray(parsed.follicles)
    ? (parsed.follicles as unknown[]).map(Number).filter(n => Number.isFinite(n) && n > 0)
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

  return {
    date: typeof parsed.date === "string" ? parsed.date : null,
    medications,
    labs: {
      e2:   rawLabs.e2   ?? undefined,
      lh:   rawLabs.lh   ?? undefined,
      prog: rawLabs.prog ?? undefined,
      fsh:  rawLabs.fsh  ?? undefined,
    },
    follicles,
    endo_thickness: typeof parsed.endo_thickness === "number" ? parsed.endo_thickness : null,
    trigger,
    clinical_notes: typeof parsed.clinical_notes === "string" ? parsed.clinical_notes : null,
  };
}

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const cycleId = formData.get("cycleId") as string | null;
    const forceClaude = formData.get("forceClaude") === "true";
    const consent = formData.get("consent") === "true";

    if (!file || !cycleId) {
      return NextResponse.json({ error: "file and cycleId are required" }, { status: 400 });
    }
    if (!getIvfCycleById(cycleId)) {
      return NextResponse.json({ error: "IVF cycle not found" }, { status: 404 });
    }
    if (!isLLMEnabled()) {
      return NextResponse.json(
        { error: "No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)" },
        { status: 503 },
      );
    }

    const fileBuf = Buffer.from(await file.arrayBuffer());
    const outcome = await extractStructured<StimExtractResult>({
      fileBuf,
      fileName: file.name,
      textPrompt: IVF_STIM_SYSTEM_PROMPT,
      visionPrompt: IVF_STIM_VISION_PROMPT,
      coerce: coerceStim,
      forceClaude,
      consent,
    });

    if ("geminiAuthError" in outcome) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: outcome.claudeAvailable });
    }
    if ("needsConsent" in outcome) {
      return NextResponse.json({ needsConsent: true, piiFields: outcome.piiFields });
    }
    return NextResponse.json(outcome.result);
  } catch (err) {
    console.error("POST /api/ivf/extract:", err);
    return NextResponse.json({ error: "Extraction failed", detail: String(err) }, { status: 500 });
  }
}
