import { NextRequest, NextResponse } from "next/server";
import { getIvfCycleById, getStimDays } from "@/lib/db";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const cycle = getIvfCycleById(id);
    if (!cycle) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const days = getStimDays(id);
    return NextResponse.json({ days });
  } catch (err) {
    console.error("GET /api/ivf/cycles/[id]/days:", err);
    return NextResponse.json({ error: "Failed to load days" }, { status: 500 });
  }
}
