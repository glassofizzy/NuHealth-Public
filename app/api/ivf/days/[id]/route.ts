import { NextRequest, NextResponse } from "next/server";
import { getDb, upsertStimDay, deleteStimDay } from "@/lib/db";
import type { StimDayInput } from "@/lib/db";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const existing = db.prepare(
      "SELECT * FROM stim_cycle_days WHERE id = ?"
    ).get(id) as { id: string; cycle_id: string; date: string } | undefined;

    if (!existing) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const body = await req.json() as Partial<StimDayInput>;
    const input: StimDayInput = {
      id,
      cycle_id: existing.cycle_id,
      date: existing.date,
      ...body,
    };

    const day = upsertStimDay(input);
    return NextResponse.json(day);
  } catch (err) {
    console.error("PATCH /api/ivf/days/[id]:", err);
    return NextResponse.json({ error: "Failed to update day" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const existing = db.prepare(
      "SELECT id FROM stim_cycle_days WHERE id = ?"
    ).get(id);

    if (!existing) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    deleteStimDay(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/ivf/days/[id]:", err);
    return NextResponse.json({ error: "Failed to delete day" }, { status: 500 });
  }
}
