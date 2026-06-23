import { NextRequest, NextResponse } from "next/server";
import { getDb, getTopLevelEvents } from "@/lib/db";
import { v4 as uuid } from "uuid";

export async function GET() {
  return NextResponse.json(getTopLevelEvents());
}

// All cycle phases that represent a finite window need an end date so the chart
// can render the phase band. Menstruation is included — it has a clear end.
const PHASE_REQUIRES_END = ["Menstruation", "Follicular", "Mid-cycle", "Luteal"];

export async function POST(req: NextRequest) {
  const body = await req.json() as {
    label: string; startDate: string; endDate?: string;
    kind: string; parentId?: string; dose?: string; notes?: string; cyclePhase?: string | null;
  };

  // These phases must have an end date so the chart can render the phase band
  if (body.cyclePhase && PHASE_REQUIRES_END.includes(body.cyclePhase) && !body.endDate) {
    return NextResponse.json(
      { error: `End date is required for ${body.cyclePhase} phase events (used to draw the range band on your trend chart)` },
      { status: 400 }
    );
  }

  const db = getDb();
  const id = uuid();
  db.prepare(
    "INSERT INTO life_events (id, parent_id, label, start_date, end_date, kind, dose, notes, cycle_phase) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(id, body.parentId || null, body.label, body.startDate, body.endDate || null, body.kind, body.dose || null, body.notes || null, body.cyclePhase || null);
  return NextResponse.json({ id });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json() as {
    id: string; label?: string; startDate?: string; endDate?: string | null;
    kind?: string; dose?: string; notes?: string; cyclePhase?: string | null;
  };
  const db = getDb();
  if (body.label)     db.prepare("UPDATE life_events SET label = ? WHERE id = ?").run(body.label, body.id);
  if (body.startDate) db.prepare("UPDATE life_events SET start_date = ? WHERE id = ?").run(body.startDate, body.id);
  if ("endDate" in body) db.prepare("UPDATE life_events SET end_date = ? WHERE id = ?").run(body.endDate ?? null, body.id);
  if (body.kind)      db.prepare("UPDATE life_events SET kind = ? WHERE id = ?").run(body.kind, body.id);
  if (body.dose)      db.prepare("UPDATE life_events SET dose = ? WHERE id = ?").run(body.dose, body.id);
  if (body.notes)     db.prepare("UPDATE life_events SET notes = ? WHERE id = ?").run(body.notes, body.id);
  if ("cyclePhase" in body) db.prepare("UPDATE life_events SET cycle_phase = ? WHERE id = ?").run(body.cyclePhase ?? null, body.id);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const { id } = await req.json() as { id: string };
  getDb().prepare("DELETE FROM life_events WHERE id = ?").run(id);
  return NextResponse.json({ ok: true });
}
