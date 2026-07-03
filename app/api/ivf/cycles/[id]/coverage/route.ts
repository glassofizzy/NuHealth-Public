import { NextRequest, NextResponse } from "next/server";
import {
  getCoverageEntries,
  createCoverageEntry,
  getIvfCycleById,
} from "@/lib/db";
import type { IvfCoverageEntryInput } from "@/lib/db";

interface Params { params: Promise<{ id: string }> }

/** GET /api/ivf/cycles/[id]/coverage — returns { coverage } */
export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const coverage = getCoverageEntries(id);
    return NextResponse.json({ coverage });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** POST /api/ivf/cycles/[id]/coverage — add a coverage entry */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    if (!getIvfCycleById(id)) {
      return NextResponse.json({ error: "IVF cycle not found" }, { status: 404 });
    }
    const body = (await req.json()) as IvfCoverageEntryInput;
    if (!body.coverage_type || body.amount == null) {
      return NextResponse.json({ error: "coverage_type and amount are required" }, { status: 400 });
    }
    const entry = createCoverageEntry(id, body);
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
