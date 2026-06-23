import { NextRequest, NextResponse } from "next/server";
import { getIvfCycleById, applyMedicationRanges } from "@/lib/db";
import type { MedicationRangeEntry } from "@/lib/db";

type Params = { params: Promise<{ id: string }> };

/**
 * POST /api/ivf/cycles/[id]/medications/range
 *
 * Applies medication entries with date ranges across all stim cycle days.
 * Uses merge semantics — only the medications column of existing rows is touched.
 *
 * Body: { medications: MedicationRangeEntry[] }
 */
export async function POST(req: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const cycle = getIvfCycleById(id);
    if (!cycle) {
      return NextResponse.json({ error: "Cycle not found" }, { status: 404 });
    }

    const body = await req.json() as { medications?: MedicationRangeEntry[] };

    if (!Array.isArray(body.medications)) {
      return NextResponse.json({ error: "medications must be an array" }, { status: 400 });
    }

    // Basic validation
    for (const entry of body.medications) {
      if (!entry.name?.trim()) {
        return NextResponse.json({ error: "Each medication entry must have a name" }, { status: 400 });
      }
      if (!entry.fromDate || !entry.toDate) {
        return NextResponse.json(
          { error: `Medication "${entry.name}" is missing fromDate or toDate` },
          { status: 400 }
        );
      }
      if (entry.fromDate > entry.toDate) {
        return NextResponse.json(
          { error: `fromDate must be ≤ toDate for medication "${entry.name}"` },
          { status: 400 }
        );
      }
    }

    applyMedicationRanges(id, body.medications);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("POST /api/ivf/cycles/[id]/medications/range:", err);
    return NextResponse.json({ error: "Failed to apply medication ranges" }, { status: 500 });
  }
}
