import { NextRequest, NextResponse } from "next/server";
import { reorderCategories } from "@/lib/db";

export async function PATCH(req: NextRequest) {
  const body = await req.json() as { categoryIds?: unknown };
  try {
    if (!Array.isArray(body.categoryIds)) {
      return NextResponse.json({ error: "categoryIds must be an array" }, { status: 400 });
    }
    reorderCategories(body.categoryIds);
    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
