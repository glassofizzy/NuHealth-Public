import { NextRequest, NextResponse } from "next/server";
import { addBrandAlert, removeBrandAlert } from "@/lib/supplementLibraryEnrich";
import type { BrandAlert } from "@/lib/supplementLibraryEnrich";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const body = await req.json() as Partial<BrandAlert>;
    if (!body.brand || !body.note || !body.type) {
      return NextResponse.json({ error: "brand, type, and note are required" }, { status: 400 });
    }
    const alert: BrandAlert = {
      brand: String(body.brand).trim(),
      date: body.date ?? new Date().toISOString().slice(0, 10),
      type: body.type,
      note: String(body.note).trim(),
      source: body.source ?? "",
    };
    const result = addBrandAlert(id, alert);
    if (!result.ok) return NextResponse.json({ error: "Library entry not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[POST /api/supplement-library/[id]/brand-alerts]", err);
    return NextResponse.json({ error: "Failed to add brand alert" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const idx = parseInt(searchParams.get("idx") ?? "", 10);
  if (isNaN(idx)) return NextResponse.json({ error: "idx query param required" }, { status: 400 });
  const result = removeBrandAlert(id, idx);
  if (!result.ok) return NextResponse.json({ error: "Not found or invalid index" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
