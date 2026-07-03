import { NextRequest, NextResponse } from "next/server";
import { getIvfCycles, createIvfCycle } from "@/lib/db";

export async function GET() {
  try {
    const cycles = getIvfCycles();
    return NextResponse.json({ cycles });
  } catch (err) {
    console.error("GET /api/ivf/cycles:", err);
    return NextResponse.json({ error: "Failed to load cycles" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    if (!body.name || typeof body.name !== "string" || !body.name.trim()) {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    if (!body.start_date || typeof body.start_date !== "string" || !body.start_date.trim()) {
      return NextResponse.json({ error: "start_date is required" }, { status: 400 });
    }

    const cycle = createIvfCycle({
      name: body.name.trim(),
      start_date: body.start_date.trim(),
      status: body.status ?? "planned",
      retrieval_date: body.retrieval_date ?? null,
      protocol: body.protocol ?? null,
      clinic_name: body.clinic_name ?? null,
      doctor_name: body.doctor_name ?? null,
      notes: body.notes ?? null,
    });

    return NextResponse.json(cycle, { status: 201 });
  } catch (err) {
    console.error("POST /api/ivf/cycles:", err);
    return NextResponse.json({ error: "Failed to create cycle" }, { status: 500 });
  }
}
