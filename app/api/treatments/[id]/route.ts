import { NextRequest, NextResponse } from "next/server";
import { updateTreatmentRecord, deleteTreatmentRecord, getTreatment, mergeRecordAttributes } from "@/lib/treatmentDb";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json() as Record<string, unknown>;
  // When `attributes` key is present, merge it into existing attributes (used by product URL import).
  if (body.attributes && typeof body.attributes === "object" && !Array.isArray(body.attributes)) {
    mergeRecordAttributes(id, body.attributes as Record<string, unknown>);
    const { attributes: _, ...rest } = body;
    if (Object.keys(rest).length > 0) {
      updateTreatmentRecord(id, rest as Parameters<typeof updateTreatmentRecord>[1]);
    }
    return NextResponse.json({ ok: true, treatment: getTreatment(id) });
  }
  // updateTreatmentRecord whitelists patchable columns internally.
  updateTreatmentRecord(id, body as Parameters<typeof updateTreatmentRecord>[1]);
  return NextResponse.json({ ok: true, treatment: getTreatment(id) });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  deleteTreatmentRecord(id);
  return NextResponse.json({ ok: true });
}
