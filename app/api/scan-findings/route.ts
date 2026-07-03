import { NextRequest, NextResponse } from "next/server";
import { getScanFindings, createScanFinding } from "@/lib/db";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const reportId    = searchParams.get("reportId")    ?? undefined;
  const findingType = searchParams.get("type")        ?? undefined;
  return NextResponse.json({ findings: getScanFindings({ reportId, findingType }) });
}

export async function POST(req: NextRequest) {
  const body = await req.json() as {
    scan_date?: string;
    report_id?: string | null;
    finding_type?: string;
    finding_num?: number;
    dim_x?: number | null;
    dim_y?: number | null;
    dim_z?: number | null;
    mean_mm?: number | null;
    volume_cm3?: number | null;
    location?: string | null;
    subtype?: string | null;
    figo_class?: string | null;
    cavity_impact?: string | null;
    notes?: string | null;
    organ?: string | null;
    finding_category?: string | null;
    side?: string | null;
    grading_system?: string | null;
    grade?: string | null;
  };

  if (!body.scan_date) {
    return NextResponse.json({ error: "scan_date is required" }, { status: 400 });
  }

  const finding = createScanFinding({
    scan_date:        body.scan_date,
    report_id:        body.report_id ?? null,
    finding_type:     body.finding_type ?? undefined,
    finding_num:      body.finding_num ?? 1,
    dim_x:            body.dim_x ?? null,
    dim_y:            body.dim_y ?? null,
    dim_z:            body.dim_z ?? null,
    mean_mm:          body.mean_mm ?? null,
    volume_cm3:       body.volume_cm3 ?? null,
    location:         body.location ?? null,
    subtype:          body.subtype ?? null,
    figo_class:       body.figo_class ?? null,
    cavity_impact:    body.cavity_impact ?? null,
    notes:            body.notes ?? null,
    organ:            body.organ ?? null,
    finding_category: body.finding_category ?? null,
    side:             body.side ?? null,
    grading_system:   body.grading_system ?? null,
    grade:            body.grade ?? null,
  });

  return NextResponse.json({ finding }, { status: 201 });
}
