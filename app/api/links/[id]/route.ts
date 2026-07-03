import { NextRequest, NextResponse } from "next/server";
import { deleteLink } from "@/lib/entityLinks";

export const dynamic = "force-dynamic";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  deleteLink(id);
  return NextResponse.json({ ok: true });
}
