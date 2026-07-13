import { NextRequest, NextResponse } from "next/server";
import { TREATMENT_TYPES, type TreatmentType } from "@/lib/treatmentTypes";
import { findOrCreateCatalogEntry } from "@/lib/treatmentDb";
import {
  insertExploration, updateExploration, listExplorations,
  runDeterministicExploration, fireExplorationPipeline,
} from "@/lib/treatmentExplorer";
import type { ProposedTreatment } from "@/lib/treatmentExplorerTypes";
import { isLLMEnabled, isClaudeEnabled, isGeminiEnabled, verifyGeminiAuth } from "@/lib/aiProvider";

export const dynamic = "force-dynamic";

/**
 * Treatment Explorer — check a candidate treatment against the user's record
 * BEFORE starting it. POST persists the exploration, returns the deterministic
 * results instantly, and fires the LLM pipeline in the background
 * (run_status='running' → 'complete'|'error'; the band polls GET).
 * Never writes treatment_records or dosage caches.
 */

export async function GET() {
  try {
    return NextResponse.json({ explorations: listExplorations(), llmAvailable: isLLMEnabled() });
  } catch (err) {
    console.error("[GET /api/treatments/explore] fatal:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json() as Record<string, unknown>;
  const type = body.type as TreatmentType;
  const name = (body.name as string | undefined)?.trim();

  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  // Same rule as POST /api/treatments — vaccines are managed in Immunizations.
  if (!TREATMENT_TYPES.includes(type) || type === "vaccine") {
    return NextResponse.json({ error: "invalid treatment type" }, { status: 400 });
  }

  const proposed: ProposedTreatment = {
    type, name,
    class:       (body.class as string | null) ?? null,
    brand:       (body.brand as string | null) ?? null,
    product_url: (body.product_url as string | null) ?? null,
    dose:        (body.dose as string | null) ?? null,
    schedule:    (body.schedule as string | null) ?? null,
    indication:  (body.indication as string | null) ?? null,
  };
  const forceClaude = body.forceClaude === true;

  try {
    // Shared catalog (find-or-create — user-agnostic reference data), then an
    // instant pre-enrichment deterministic pass so the response is immediate.
    const catalogId = findOrCreateCatalogEntry(type, name, proposed.class ?? null);
    const explorationId = insertExploration(proposed, catalogId);
    const deterministic = runDeterministicExploration(proposed, catalogId);
    updateExploration(explorationId, { deterministic });

    // Preflight the Gemini ADC token (the POST /api/treatments pattern): with
    // expired credentials the background run can only fail invisibly — surface
    // the shared { geminiAuthError, claudeAvailable } contract instead so the
    // client can offer reauth / "Use Claude Instead" and retry via PATCH rerun.
    const geminiAuthError = !forceClaude && isGeminiEnabled() && (await verifyGeminiAuth()) === "auth";
    if (geminiAuthError) {
      updateExploration(explorationId, { run_status: "error", narrative_error: "gemini_auth" });
    } else {
      fireExplorationPipeline(explorationId, { forceClaude });
    }

    return NextResponse.json({
      explorationId,
      run_status: geminiAuthError ? "error" : "running",
      ...deterministic,
      llmAvailable: isLLMEnabled(),
      ...(geminiAuthError && { geminiAuthError: true, claudeAvailable: isClaudeEnabled() }),
    });
  } catch (err) {
    console.error("[POST /api/treatments/explore] fatal:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
