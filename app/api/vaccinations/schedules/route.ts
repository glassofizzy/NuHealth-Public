import { NextRequest, NextResponse } from "next/server";
import { addSchedule, updateSchedule, deleteSchedule } from "@/lib/vaccineDb";

export const dynamic = "force-dynamic";

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function POST(req: NextRequest) {
  const body = await req.json() as Record<string, unknown>;
  if (!body.vaccine_id || !body.guideline_id) {
    return NextResponse.json({ error: "vaccine_id and guideline_id are required" }, { status: 400 });
  }
  const id = addSchedule({
    vaccine_id: body.vaccine_id as string,
    guideline_id: body.guideline_id as string,
    doses: numOrNull(body.doses),
    booster_months: numOrNull(body.booster_months),
    age_min: numOrNull(body.age_min),
    age_max: numOrNull(body.age_max),
    note: (body.note as string | null) || null,
  });
  return NextResponse.json({ id }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json() as Record<string, unknown>;
  if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  const { id, ...rest } = body;
  const patch: Record<string, number | string | null> = {};
  for (const key of ["doses", "booster_months", "age_min", "age_max"]) {
    if (key in rest) patch[key] = numOrNull(rest[key]);
  }
  if ("note" in rest) patch.note = (rest.note as string | null) || null;
  updateSchedule(id as string, patch);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const body = await req.json() as { id?: string };
  if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  deleteSchedule(body.id);
  return NextResponse.json({ ok: true });
}
