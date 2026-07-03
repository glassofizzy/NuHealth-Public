import { NextRequest, NextResponse } from "next/server";
import { getRetrievalOutcome, upsertRetrievalOutcome } from "@/lib/db";
import type { RetrievalOutcomeInput } from "@/lib/db";

interface Params { params: Promise<{ id: string }> }

/** GET /api/ivf/cycles/[id]/retrieval — returns { outcome } or { outcome: null } */
export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const outcome = getRetrievalOutcome(id);
    return NextResponse.json({ outcome });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** POST /api/ivf/cycles/[id]/retrieval — create or update retrieval outcome */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const body = (await req.json()) as Partial<RetrievalOutcomeInput>;
    const outcome = upsertRetrievalOutcome({ ...body, cycle_id: id });
    return NextResponse.json({ outcome }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** PATCH /api/ivf/cycles/[id]/retrieval — same upsert semantics as POST */
export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const body = (await req.json()) as Partial<RetrievalOutcomeInput>;
    const outcome = upsertRetrievalOutcome({ ...body, cycle_id: id });
    return NextResponse.json({ outcome });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
