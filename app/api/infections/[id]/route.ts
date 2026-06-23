import { NextRequest, NextResponse } from "next/server";
import { getInfectionEpisode, updateInfectionEpisode, deleteInfectionEpisode } from "@/lib/db";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const episode = getInfectionEpisode(id);
  if (!episode) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(episode);
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json() as Record<string, unknown>;
  const allowed = ["label", "start_date", "end_date", "notes", "parent_id"] as const;
  const patch: Record<string, unknown> = {};
  for (const key of allowed) {
    if (key in body) patch[key] = body[key];
  }
  const updated = updateInfectionEpisode(id, patch);
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(updated);
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const existing = getInfectionEpisode(id);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  deleteInfectionEpisode(id);
  return new NextResponse(null, { status: 204 });
}
