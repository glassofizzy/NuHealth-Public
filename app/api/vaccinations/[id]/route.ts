import { NextRequest, NextResponse } from "next/server";
import { updateDose, deleteDose, deleteVaccine } from "@/lib/vaccineDb";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json() as Record<string, unknown>;
  if (body.type === "vaccine") {
    const db = getDb();
    // `type` is the discriminator AND a real column; accept it as `vaccine_type` on the wire.
    const { type: _t, vaccine_type, ...rest } = body;
    const fields: Record<string, unknown> = { ...rest };
    if (vaccine_type !== undefined) fields.type = vaccine_type;
    // Whitelist updatable columns.
    const ALLOWED = new Set([
      "name", "abbr", "type", "diseases", "about", "formulation",
      "side_effects", "interactions", "contraindications", "flags_contraindicated", "sort_order",
    ]);
    const keys = Object.keys(fields).filter(k => ALLOWED.has(k));
    if (keys.length) {
      const sets = keys.map(k => `${k} = ?`).join(", ");
      const vals = keys.map(k => fields[k]);
      db.prepare(`UPDATE vaccines SET ${sets} WHERE id = ?`).run(...vals, id);
    }
  } else {
    updateDose(id, body as Parameters<typeof updateDose>[1]);
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // ?type=vaccine deletes a vaccine (CASCADE cleans schedules/links/doses); otherwise a dose.
  if (req.nextUrl.searchParams.get("type") === "vaccine") {
    deleteVaccine(id);
  } else {
    deleteDose(id);
  }
  return NextResponse.json({ ok: true });
}
