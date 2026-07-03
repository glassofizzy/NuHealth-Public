import { NextRequest, NextResponse } from "next/server";
import { getSupplementLibraryById, updateSupplementLibraryEntry } from "@/lib/supplementLibraryEnrich";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const entry = getSupplementLibraryById(id);
  if (!entry) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ entry });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const body = await req.json();
    const result = updateSupplementLibraryEntry(id, body);
    if (!result.ok) return NextResponse.json({ error: "Update failed or entry not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[PATCH /api/supplement-library/[id]]", err);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const db = getDb();
  // Clear FK references first.
  db.prepare("UPDATE treatment_catalog SET library_id = NULL WHERE library_id = ?").run(id);
  const info = db.prepare("DELETE FROM supplement_library WHERE id = ?").run(id);
  if (info.changes === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
