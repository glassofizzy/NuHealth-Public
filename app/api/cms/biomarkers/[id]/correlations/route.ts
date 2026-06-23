import { NextRequest, NextResponse } from "next/server";
import { getCorrelationsForBiomarker, addCorrelation, removeCorrelation, updateCorrelationNote } from "@/lib/db";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return NextResponse.json(getCorrelationsForBiomarker(id));
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { relatedId, direction, note } = await req.json() as {
    relatedId: string;
    direction: "positive" | "negative";
    note?: string | null;
  };
  if (!relatedId) return NextResponse.json({ error: "relatedId is required" }, { status: 400 });
  if (!direction) return NextResponse.json({ error: "direction is required" }, { status: 400 });
  if (id === relatedId) return NextResponse.json({ error: "Cannot correlate a biomarker with itself" }, { status: 400 });
  addCorrelation(id, relatedId, direction, note);
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { relatedId, note } = await req.json() as { relatedId: string; note: string };
  if (!relatedId) return NextResponse.json({ error: "relatedId is required" }, { status: 400 });
  updateCorrelationNote(id, relatedId, note);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { relatedId } = await req.json() as { relatedId: string };
  if (!relatedId) return NextResponse.json({ error: "relatedId is required" }, { status: 400 });
  removeCorrelation(id, relatedId);
  return NextResponse.json({ ok: true });
}
