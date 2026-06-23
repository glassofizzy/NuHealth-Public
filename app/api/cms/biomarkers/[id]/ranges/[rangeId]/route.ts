import { NextRequest, NextResponse } from "next/server";
import { updateRangeFields, deleteRange } from "@/lib/db";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string; rangeId: string }> }) {
  const { rangeId } = await params;
  const body = await req.json();
  try {
    const range = updateRangeFields(rangeId, body);
    return NextResponse.json(range);
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 400 });
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ rangeId: string }> }) {
  const { rangeId } = await params;
  deleteRange(rangeId);
  return NextResponse.json({ ok: true });
}
