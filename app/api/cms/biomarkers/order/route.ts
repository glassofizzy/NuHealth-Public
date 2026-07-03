import { NextRequest, NextResponse } from "next/server";
import { reorderBiomarkers } from "@/lib/db";

export async function PATCH(req: NextRequest) {
  const body = await req.json() as { categoryId?: unknown; biomarkerIds?: unknown };
  try {
    if (typeof body.categoryId !== "string" || !body.categoryId) {
      return NextResponse.json({ error: "categoryId is required" }, { status: 400 });
    }
    if (!Array.isArray(body.biomarkerIds)) {
      return NextResponse.json({ error: "biomarkerIds must be an array" }, { status: 400 });
    }
    reorderBiomarkers(body.categoryId, body.biomarkerIds);
    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
