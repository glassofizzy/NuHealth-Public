import { NextRequest, NextResponse } from "next/server";
import { getAliasesForBiomarker, addAlias, removeAlias } from "@/lib/db";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return NextResponse.json(getAliasesForBiomarker(id));
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { alias } = await req.json() as { alias: string };
  if (!alias?.trim()) return NextResponse.json({ error: "alias is required" }, { status: 400 });
  addAlias(alias, id);
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const { alias } = await req.json() as { alias: string };
  if (!alias?.trim()) return NextResponse.json({ error: "alias is required" }, { status: 400 });
  removeAlias(alias);
  return NextResponse.json({ ok: true });
}
