import { NextRequest, NextResponse } from "next/server";
import { getPanelsForBiomarker, addBiomarkerToPanel, removeBiomarkerFromPanel } from "@/lib/db";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return NextResponse.json(getPanelsForBiomarker(id));
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { panelId } = await req.json() as { panelId: string };
  if (!panelId) return NextResponse.json({ error: "panelId is required" }, { status: 400 });
  addBiomarkerToPanel(id, panelId);
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { panelId } = await req.json() as { panelId: string };
  if (!panelId) return NextResponse.json({ error: "panelId is required" }, { status: 400 });
  removeBiomarkerFromPanel(id, panelId);
  return NextResponse.json({ ok: true });
}
