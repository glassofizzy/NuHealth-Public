import { NextRequest, NextResponse } from "next/server";
import { getDisplayBiomarkers, getBiomarkersByCategory, createBiomarker } from "@/lib/db";
import { getDerivedOutputIds } from "@/lib/derivedBiomarkers";

function withDerivedFlag<T extends { id: string }>(rows: T[]) {
  const derivedIds = new Set(getDerivedOutputIds());
  return rows.map(b => ({ ...b, is_derived: derivedIds.has(b.id) }));
}

export async function GET(req: NextRequest) {
  const categoryId = req.nextUrl.searchParams.get("categoryId");
  if (!categoryId) return NextResponse.json(withDerivedFlag(getDisplayBiomarkers()));
  return NextResponse.json(withDerivedFlag(getBiomarkersByCategory(categoryId)));
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
  if (!body.category_id) return NextResponse.json({ error: "category_id is required" }, { status: 400 });
  try {
    const bio = createBiomarker(body);
    return NextResponse.json(bio, { status: 201 });
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 400 });
  }
}
