import { NextRequest, NextResponse } from "next/server";
import { getIvfCycleById, updateIvfCycle, deleteIvfCycle } from "@/lib/db";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const cycle = getIvfCycleById(id);
    if (!cycle) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(cycle);
  } catch (err) {
    console.error("GET /api/ivf/cycles/[id]:", err);
    return NextResponse.json({ error: "Failed to load cycle" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const cycle = getIvfCycleById(id);
    if (!cycle) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const body = await req.json();
    const updated = updateIvfCycle(id, {
      name: body.name,
      start_date: body.start_date,
      retrieval_date: body.retrieval_date,
      status: body.status,
      protocol: body.protocol,
      clinic_name: body.clinic_name,
      doctor_name: body.doctor_name,
      notes: body.notes,
    });
    return NextResponse.json(updated);
  } catch (err) {
    console.error("PATCH /api/ivf/cycles/[id]:", err);
    return NextResponse.json({ error: "Failed to update cycle" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const cycle = getIvfCycleById(id);
    if (!cycle) return NextResponse.json({ error: "Not found" }, { status: 404 });
    deleteIvfCycle(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/ivf/cycles/[id]:", err);
    return NextResponse.json({ error: "Failed to delete cycle" }, { status: 500 });
  }
}
