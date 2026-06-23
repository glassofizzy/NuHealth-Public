import { NextRequest, NextResponse } from "next/server";
import { getIvfCycleById, upsertStimDay } from "@/lib/db";
import type { StimDayInput } from "@/lib/db";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as StimDayInput;

    if (!body.cycle_id) {
      return NextResponse.json({ error: "cycle_id is required" }, { status: 400 });
    }
    if (!body.date) {
      return NextResponse.json({ error: "date is required" }, { status: 400 });
    }

    const cycle = getIvfCycleById(body.cycle_id);
    if (!cycle) {
      return NextResponse.json({ error: "Cycle not found" }, { status: 404 });
    }

    const day = upsertStimDay(body);
    return NextResponse.json(day, { status: 201 });
  } catch (err) {
    console.error("POST /api/ivf/days:", err);
    return NextResponse.json({ error: "Failed to save day" }, { status: 500 });
  }
}
