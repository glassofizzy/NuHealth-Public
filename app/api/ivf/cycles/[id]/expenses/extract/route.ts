import { NextRequest, NextResponse } from "next/server";
import { getIvfCycleById } from "@/lib/db";
import { isLLMEnabled } from "@/lib/aiProvider";
import { extractStructured } from "@/lib/extractDocument";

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

function coerceResult(raw: unknown): FinancialExtractResult {
  const parsed = (raw ?? {}) as Record<string, unknown>;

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
 * Accepts JSON `{ text }` (paste) or multipart `file` (receipt / invoice).
 * Returns { expenses, coverage } | { geminiAuthError } | { needsConsent }.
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

    let input: { text?: string; fileBuf?: Buffer; fileName?: string };
    let forceClaude = false;
    let consent = false;

    if (contentType.includes("application/json")) {
      const body = (await req.json()) as { text?: string; forceClaude?: boolean; consent?: boolean };
      if (!body.text?.trim()) {
        return NextResponse.json({ error: "text is required" }, { status: 400 });
      }
      input = { text: body.text };
      forceClaude = body.forceClaude ?? false;
      consent = body.consent ?? false;
    } else {
      const formData = await req.formData();
      const file = formData.get("file") as File | null;
      if (!file) {
        return NextResponse.json({ error: "file is required" }, { status: 400 });
      }
      forceClaude = formData.get("forceClaude") === "true";
      consent = formData.get("consent") === "true";
      input = { fileBuf: Buffer.from(await file.arrayBuffer()), fileName: file.name };
    }

    const outcome = await extractStructured<FinancialExtractResult>({
      ...input,
      textPrompt: SYSTEM_PROMPT,
      visionPrompt: VISION_PROMPT,
      coerce: coerceResult,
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
    console.error("POST /api/ivf/cycles/[id]/expenses/extract:", err);
    return NextResponse.json({ error: "Extraction failed", detail: String(err) }, { status: 500 });
  }
}
