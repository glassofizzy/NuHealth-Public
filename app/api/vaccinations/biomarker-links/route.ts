import { NextRequest, NextResponse } from "next/server";
import { addBiomarkerLink, updateBiomarkerLink, deleteBiomarkerLink } from "@/lib/vaccineDb";

export const dynamic = "force-dynamic";

const ROLES = new Set(["immunity", "active", "exposure", "screening"]);

export async function POST(req: NextRequest) {
  const body = await req.json() as {
    vaccine_id?: string; biomarker_id?: string; role?: string; note?: string | null;
  };
  if (!body.vaccine_id || !body.biomarker_id) {
    return NextResponse.json({ error: "vaccine_id and biomarker_id are required" }, { status: 400 });
  }
  const role = ROLES.has(body.role ?? "") ? body.role as "immunity" | "active" | "exposure" | "screening" : "immunity";
  const id = addBiomarkerLink({
    vaccine_id: body.vaccine_id,
    biomarker_id: body.biomarker_id,
    role,
    note: body.note ?? null,
  });
  return NextResponse.json({ id }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json() as { id?: string; role?: string; note?: string | null };
  if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  const patch: { role?: "immunity" | "active" | "exposure" | "screening"; note?: string | null } = {};
  if (body.role !== undefined && ROLES.has(body.role)) patch.role = body.role as typeof patch.role;
  if (body.note !== undefined) patch.note = body.note;
  updateBiomarkerLink(body.id, patch);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const body = await req.json() as { id?: string };
  if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  deleteBiomarkerLink(body.id);
  return NextResponse.json({ ok: true });
}
