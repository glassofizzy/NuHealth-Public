import { NextRequest, NextResponse } from "next/server";
import { getTreatments, createTreatment, getStacks } from "@/lib/treatmentDb";
import { fireDiscovery } from "@/lib/discovery/discover";
import { getEntityLinks } from "@/lib/entityLinks";
import { getObservationLogs } from "@/lib/observationDb";
import { getOutcomesForTreatment, getRecordedOutcomes, syncOutcomeSnapshots } from "@/lib/outcomes";
import { computeEntityFlags, flagsForEntity } from "@/lib/interactionFlagsService";
import { TREATMENT_TYPES, type NewTreatment, type TreatmentType } from "@/lib/treatmentTypes";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const interactionFlags = computeEntityFlags();   // Tier-1 flags for the whole user (S5)
    return NextResponse.json({
      treatments: getTreatments().map(t => {
        syncOutcomeSnapshots(t.id, t.start_date);   // auto-capture milestone snapshots (S8.1)
        return {
          ...t,
          links: getEntityLinks("treatment_record", t.id, t.start_date),
          logs: getObservationLogs("treatment_record", t.id),
          outcomes: getOutcomesForTreatment(t.id, t.start_date),
          recordedOutcomes: getRecordedOutcomes(t.id),
          flags: flagsForEntity(interactionFlags, "treatment_record", t.id),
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
  fireDiscovery(); // Tier-2 exploratory discovery baseline on new treatment (Workstream G)
  return NextResponse.json({ id });
}
