import { NextRequest, NextResponse } from "next/server";
import { getProcedureLibraryById, updateProcedureLibraryEntry, deleteProcedureLibraryEntry } from "@/lib/procedureLibraryEnrich";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const entry = getProcedureLibraryById(id);
  if (!entry) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ entry });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const body = await req.json();
    const result = updateProcedureLibraryEntry(id, body);
    if (!result.ok) return NextResponse.json({ error: "Update failed or entry not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[PATCH /api/procedure-library/[id]]", err);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const result = deleteProcedureLibraryEntry(id);
  if (!result.ok) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
