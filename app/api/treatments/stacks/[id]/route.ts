import { NextRequest, NextResponse } from "next/server";
import { updateStack, deleteStack, endStack } from "@/lib/treatmentDb";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json() as Record<string, unknown>;
  // { action: "end" } bulk-completes every still-current member + the stack.
  if (body.action === "end") {
    const today = new Date().toISOString().slice(0, 10);
    const ended = endStack(id, (body.end_date as string) || today);
    return NextResponse.json({ ok: true, ended });
  }
  updateStack(id, body);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  deleteStack(id); // members survive (group_id SET NULL); links purged by trigger
  return NextResponse.json({ ok: true });
}
