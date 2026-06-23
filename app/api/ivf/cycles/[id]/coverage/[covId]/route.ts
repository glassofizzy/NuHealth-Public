import { NextRequest, NextResponse } from "next/server";
import { updateCoverageEntry, deleteCoverageEntry } from "@/lib/db";
import type { IvfCoverageEntryInput } from "@/lib/db";

interface Params { params: Promise<{ id: string; covId: string }> }

/** PUT /api/ivf/cycles/[id]/coverage/[covId] — update a coverage entry */
export async function PUT(req: NextRequest, { params }: Params) {
  const { covId } = await params;
  try {
    const body = (await req.json()) as Partial<IvfCoverageEntryInput>;
    const entry = updateCoverageEntry(covId, body);
    if (!entry) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ entry });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** DELETE /api/ivf/cycles/[id]/coverage/[covId] — delete a coverage entry */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { covId } = await params;
  try {
    deleteCoverageEntry(covId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
