import { NextRequest, NextResponse } from "next/server";
import { deleteObservationLog } from "@/lib/observationDb";

export const dynamic = "force-dynamic";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  deleteObservationLog(id);
  return NextResponse.json({ ok: true });
}
