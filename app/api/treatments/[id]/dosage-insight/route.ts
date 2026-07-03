import { NextRequest, NextResponse } from "next/server";
import { generateDosageInsight } from "@/lib/treatmentDosageInsight";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const result = await generateDosageInsight(id);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[GET /api/treatments/[id]/dosage-insight]", err);
    return NextResponse.json({ type: "error", message: "Internal error" }, { status: 500 });
  }
}

export async function POST(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const result = await generateDosageInsight(id, { forceRefresh: true });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[POST /api/treatments/[id]/dosage-insight]", err);
    return NextResponse.json({ type: "error", message: "Internal error" }, { status: 500 });
  }
}
