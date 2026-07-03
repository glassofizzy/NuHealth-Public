import { NextRequest, NextResponse } from "next/server";
import { updateChapter, deleteChapter, getChapter } from "@/lib/healthChapterDb";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json() as Record<string, unknown>;
  updateChapter(id, body); // whitelists chapter + allergy fields internally
  return NextResponse.json({ ok: true, chapter: getChapter(id) });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  deleteChapter(id);
  return NextResponse.json({ ok: true });
}
