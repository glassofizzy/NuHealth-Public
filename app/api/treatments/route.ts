import { NextRequest, NextResponse } from "next/server";
import { getTreatments, createTreatment, getStacks, mergeRecordAttributes } from "@/lib/treatmentDb";
import { fireDiscovery } from "@/lib/discovery/discover";
import { isClaudeEnabled, isGeminiEnabled, verifyGeminiAuth } from "@/lib/aiProvider";
import { getEntityLinks } from "@/lib/entityLinks";
import { getObservationLogs } from "@/lib/observationDb";
import { getOutcomesForTreatment, getRecordedOutcomes, syncOutcomeSnapshots } from "@/lib/outcomes";
import { computeEntityFlags, flagsForEntity } from "@/lib/interactionFlagsService";
import { getDismissedFlagIds, markDismissed } from "@/lib/dismissedFlags";
import { TREATMENT_TYPES, type NewTreatment, type TreatmentType } from "@/lib/treatmentTypes";
import { refreshDosageAlerts } from "@/lib/treatmentDosageInsight";
import { getExploration, markExplorationConverted } from "@/lib/treatmentExplorer";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const interactionFlags = computeEntityFlags();   // Tier-1 flags for the whole user (S5)
    const dismissedIds = getDismissedFlagIds();       // presentation-only mark (does not affect the engine)
    return NextResponse.json({
      treatments: getTreatments().map(t => {
        syncOutcomeSnapshots(t.id, t.start_date);   // auto-capture milestone snapshots (S8.1)
        return {
          ...t,
          links: getEntityLinks("treatment_record", t.id, t.start_date),
          logs: getObservationLogs("treatment_record", t.id),
          outcomes: getOutcomesForTreatment(t.id, t.start_date),
          recordedOutcomes: getRecordedOutcomes(t.id),
          flags: markDismissed(flagsForEntity(interactionFlags, "treatment_record", t.id), dismissedIds),
        };
      }),
      stacks: getStacks(),
    });
  } catch (err) {
    console.error("[GET /api/treatments] fatal:", err);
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
  // Vaccines are managed in the Vaccines tab, not added here.
  if (!TREATMENT_TYPES.includes(type) || type === "vaccine") {
    return NextResponse.json({ error: "invalid treatment type" }, { status: 400 });
  }

  const input: NewTreatment = {
    type, name,
    class:       (body.class as string | null) ?? null,
    status:      (body.status as NewTreatment["status"]) ?? "active",
    start_date:  (body.start_date as string | null) ?? null,
    end_date:    (body.end_date as string | null) ?? null,
    dose:        (body.dose as string | null) ?? null,
    schedule:    (body.schedule as string | null) ?? null,
    indication:  (body.indication as string | null) ?? null,
    provider:    (body.provider as string | null) ?? null,
    notes:       (body.notes as string | null) ?? null,
    group_id:    (body.group_id as string | null) ?? null,
  };
  const id = createTreatment(input);
  // Treatment Explorer convert ("Add to record"): stamp the provenance link and
  // flip the exploration to converted. The record is created through the normal
  // path above — status was the user's explicit pick, never defaulted from the
  // exploration.
  const explorationId = typeof body.exploration_id === "string" ? body.exploration_id : null;
  if (explorationId && getExploration(explorationId)) {
    mergeRecordAttributes(id, { exploration_id: explorationId });
    markExplorationConverted(explorationId, id);
  }
  // Tier-2 exploratory discovery baseline on new treatment (Workstream G). Preflight the
  // ADC token first: with expired Gemini credentials the background run can only fail
  // invisibly, so skip it and return the shared { geminiAuthError, claudeAvailable }
  // contract instead — the client renders the reauth / "Use Claude Instead" CTA and
  // re-triggers discovery via POST /api/insights/discover.
  const geminiAuthError = isGeminiEnabled() && (await verifyGeminiAuth()) === "auth";
  if (!geminiAuthError) fireDiscovery();
  // A new drug may deplete/interact with active supplements — recompute dosage alerts.
  try { refreshDosageAlerts(); } catch (err) { console.error("[treatments] refreshDosageAlerts", err); }
  return NextResponse.json({ id, ...(geminiAuthError && { geminiAuthError: true, claudeAvailable: isClaudeEnabled() }) });
}
