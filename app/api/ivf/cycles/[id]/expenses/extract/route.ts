import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import sharp from "sharp";
import { scrubAndStore } from "@/lib/privacy";
import { getIvfCycleById } from "@/lib/db";
import { callLLM, callLLMVision, isLLMEnabled, GeminiAuthError, isClaudeEnabled } from "@/lib/aiProvider";

export const maxDuration = 300;

interface ExtractedExpense {
  category: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  cost_per_unit: number | null;
  total_amount: number;
  currency: string;
}

interface ExtractedCoverage {
  coverage_type: string;
  provider_name: string | null;
  amount: number;
  currency: string;
}

export interface FinancialExtractResult {
  expenses: ExtractedExpense[];
  coverage: ExtractedCoverage[];
  piiDetected?: boolean;
  piiFields?: string[];
}

const SCHEMA = `{
  "expenses": [
    {
      "category": "medication" | "monitoring" | "retrieval" | "embryology" | "pgt_a" | "storage" | "other",
      "name": string,
      "quantity": number | null,
      "unit": string | null,
      "cost_per_unit": number | null,
      "total_amount": number,
      "currency": string
    }
  ],
  "coverage": [
    {
      "coverage_type": "medisave" | "insurance" | "grant" | "other",
      "provider_name": string | null,
      "amount": number,
      "currency": string
    }
  ]
}`;

const RULES = `RULES:
1. category: classify each expense line — medication for any injectable/oral drug, monitoring for scan/blood test visits, retrieval for egg retrieval procedure/OT fees, embryology for lab/ICSI/culture fees, pgt_a for genetic testing, storage for embryo/egg freezing storage, other for anything else.
2. name: exact medication name or concise description of the expense.
3. quantity + unit: for medications, extract total quantity and unit (vials, pens, ampoules, IU, mg). null if not stated.
4. cost_per_unit: price per unit (e.g. per vial). null if not stated; derive from total/quantity if possible.
5. total_amount: total cost for this line item in numeric form (no currency symbols).
6. currency: ISO 4217 code. Infer from symbols: $ → SGD if context is Singapore, else USD; S$ → SGD; $ → USD; £ → GBP; € → EUR. Default SGD.
7. coverage: extract any Medisave, CPF, insurance, or grant reimbursement amounts. coverage_type: medisave for CPF Medisave, insurance for any insurer, grant for government subsidy, other for anything else.
8. Return [] for missing arrays. Return null for unknown numeric fields.
9. Return ONLY valid JSON — no markdown, no code fences, no prose.`;

const SYSTEM_PROMPT = `You are an IVF financial document parser. Extract all expense line items and coverage/reimbursement amounts from the document. Return ONLY valid JSON matching the schema below.

OUTPUT SCHEMA:
${SCHEMA}

${RULES}`;

const VISION_PROMPT = `Extract all IVF expense line items and coverage/reimbursement amounts from this document. Return ONLY valid JSON matching the schema below. No markdown, no prose, no code fences.

OUTPUT SCHEMA:
${SCHEMA}

${RULES}`;

function sanitizeLLMJson(s: string): string {
  return s
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\bNaN\b/g, "null")
    .replace(/\b-?Infinity\b/g, "null");
}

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

function coerceResult(parsed: Record<string, unknown>): FinancialExtractResult {
  const rawExpenses = Array.isArray(parsed.expenses) ? parsed.expenses : [];
  const expenses: ExtractedExpense[] = rawExpenses
    .filter((e): e is Record<string, unknown> => e && typeof e === "object")
    .map(e => ({
      category: typeof e.category === "string" ? e.category : "other",
      name: typeof e.name === "string" ? e.name : "Unknown",
      quantity: typeof e.quantity === "number" ? e.quantity : null,
      unit: typeof e.unit === "string" ? e.unit : null,
      cost_per_unit: typeof e.cost_per_unit === "number" ? e.cost_per_unit : null,
      total_amount: typeof e.total_amount === "number" ? e.total_amount : 0,
      currency: typeof e.currency === "string" ? e.currency : "SGD",
    }))
    .filter(e => e.total_amount > 0);

  const rawCoverage = Array.isArray(parsed.coverage) ? parsed.coverage : [];
  const coverage: ExtractedCoverage[] = rawCoverage
    .filter((c): c is Record<string, unknown> => c && typeof c === "object")
    .map(c => ({
      coverage_type: typeof c.coverage_type === "string" ? c.coverage_type : "other",
      provider_name: typeof c.provider_name === "string" ? c.provider_name : null,
      amount: typeof c.amount === "number" ? c.amount : 0,
      currency: typeof c.currency === "string" ? c.currency : "SGD",
    }))
    .filter(c => c.amount > 0);

  return { expenses, coverage };
}

/**
 * POST /api/ivf/cycles/[id]/expenses/extract
 *
 * Accepts either:
 * - JSON body: { text: string } — free-text paste
 * - multipart form: file (image/pdf) — receipt / invoice upload
 *
 * Returns { expenses, coverage, piiDetected?, piiFields? }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  try {
    if (!getIvfCycleById(id)) {
      return NextResponse.json({ error: "IVF cycle not found" }, { status: 404 });
    }
    if (!isLLMEnabled()) {
      return NextResponse.json(
        { error: "No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)" },
        { status: 503 },
      );
    }

    const contentType = req.headers.get("content-type") ?? "";
    let response: string;
    let piiDetected = false;
    let piiFields: string[] = [];

    let forceClaude = false;

    if (contentType.includes("application/json")) {
      // Text paste path
      const body = (await req.json()) as { text?: string; forceClaude?: boolean };
      if (!body.text?.trim()) {
        return NextResponse.json({ error: "text is required" }, { status: 400 });
      }
      forceClaude = body.forceClaude ?? false;
      response = await callLLM(SYSTEM_PROMPT, body.text, { jsonMode: true, forceClaude });
    } else {
      // File upload path
      const formData = await req.formData();
      const file = formData.get("file") as File | null;
      if (!file) {
        return NextResponse.json({ error: "file is required" }, { status: 400 });
      }
      forceClaude = formData.get("forceClaude") === "true";

      const isHeic = /\.(heic|heif)$/i.test(file.name);
      const rawBuf = Buffer.from(await file.arrayBuffer());
      const buf = isHeic ? await sharp(rawBuf).png().toBuffer() : rawBuf;
      const fname = isHeic ? file.name.replace(/\.(heic|heif)$/i, ".png") : file.name;

      const { filePath, ext } = await scrubAndStore(buf, fname);

      if (ext !== ".txt") {
        const txtSibling = filePath.replace(/\.(png|pdf)$/, ".txt");
        ({ piiDetected, piiFields } = detectPiiInText(txtSibling));
      }

      if (ext === ".txt") {
        const raw = fs.readFileSync(filePath, "utf8");
        response = await callLLM(SYSTEM_PROMPT, raw, { jsonMode: true, forceClaude });
      } else {
        const base64 = fs.readFileSync(filePath).toString("base64");
        const mimeType = ext === ".pdf" ? "application/pdf" : "image/png";
        const visionResponse = await callLLMVision(base64, mimeType, VISION_PROMPT, { forceClaude });
        if (!visionResponse) {
          return NextResponse.json(
            { error: "Vision LLM unavailable — configure GOOGLE_CLOUD_PROJECT for Gemini Vision" },
            { status: 503 },
          );
        }
        response = visionResponse;
      }
    }

    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return NextResponse.json({ error: "LLM returned no valid JSON", raw: response }, { status: 500 });
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(sanitizeLLMJson(jsonMatch[0]));
    } catch {
      return NextResponse.json({ error: "Failed to parse LLM JSON", raw: jsonMatch[0] }, { status: 500 });
    }

    const result: FinancialExtractResult = {
      ...coerceResult(parsed),
      ...(piiDetected && { piiDetected, piiFields }),
    };

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof GeminiAuthError) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: isClaudeEnabled() });
    }
    console.error("POST /api/ivf/cycles/[id]/expenses/extract:", err);
    return NextResponse.json({ error: "Extraction failed", detail: String(err) }, { status: 500 });
  }
}
