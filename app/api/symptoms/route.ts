import { NextRequest, NextResponse } from "next/server";
import { getSymptoms, upsertSymptom, deleteSymptom } from "@/lib/db";
import { isKnownSymptom } from "@/lib/symptoms";

export async function GET() {
  return NextResponse.json({ symptoms: getSymptoms() });
}

export async function POST(req: NextRequest) {
  const body = await req.json() as {
    symptom?: string;
    severity?: string | null;
    onset?: string | null;
    active?: boolean | number;
    notes?: string | null;
  };

  if (!body.symptom || !isKnownSymptom(body.symptom)) {
    return NextResponse.json({ error: "Unknown symptom" }, { status: 400 });
  }

  upsertSymptom({
    symptom: body.symptom,
    severity: body.severity ?? null,
    onset: body.onset ?? null,
    active: body.active == null ? 1 : (body.active ? 1 : 0),
    notes: body.notes ?? null,
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const { symptom } = await req.json() as { symptom?: string };
  if (!symptom) {
    return NextResponse.json({ error: "Missing symptom" }, { status: 400 });
  }
  deleteSymptom(symptom);
  return NextResponse.json({ ok: true });
}
