import { NextRequest, NextResponse } from "next/server";
import { getDrugLibraryById, updateDrugLibraryEntry, deleteDrugLibraryEntry } from "@/lib/drugLibraryEnrich";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const entry = getDrugLibraryById(id);
  if (!entry) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ entry });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const body = await req.json();
    const result = updateDrugLibraryEntry(id, body);
    if (!result.ok) return NextResponse.json({ error: "Update failed or entry not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[PATCH /api/drug-library/[id]]", err);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const result = deleteDrugLibraryEntry(id);
  if (!result.ok) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
