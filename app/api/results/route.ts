import { NextRequest, NextResponse } from "next/server";
import { getDb, getResultsForBiomarker, getResultsForReport, getLatestResults, resolveRanges, computeStatus } from "@/lib/db";
import { refreshDosageAlerts } from "@/lib/treatmentDosageInsight";
import { recomputeAllDerived } from "@/lib/derivedBiomarkers";
import { v4 as uuid } from "uuid";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const reportId = searchParams.get("reportId");
  const biomarkerId = searchParams.get("biomarkerId");

  if (reportId) {
    return NextResponse.json(getResultsForReport(reportId));
  }
  if (biomarkerId) {
    return NextResponse.json(getResultsForBiomarker(biomarkerId));
  }
  return NextResponse.json(getLatestResults());
}

export async function POST(req: NextRequest) {
  const body = await req.json() as {
    reportId: string; biomarkerId: string; value: number;
    cyclePhase?: string; cycleDay?: number; notes?: string;
  };
  const db = getDb();

  const range = resolveRanges(body.biomarkerId, body.cyclePhase || null);
  const status = range ? computeStatus(body.value, range) : null;

  const id = uuid();
  db.prepare(
    "INSERT INTO test_results (id, report_id, biomarker_id, value, status, cycle_phase, cycle_day, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(id, body.reportId, body.biomarkerId, body.value, status, body.cyclePhase || null, body.cycleDay || null, body.notes || null);

  // A new reading may change biomarker-gated supplement doses — recompute affected alerts.
  try { refreshDosageAlerts({ biomarkerIds: [body.biomarkerId] }); } catch (err) { console.error("[results] refreshDosageAlerts", err); }

  // A new weight/height/waist/HbA1c reading changes BMI, WHtR, WHR or eAG.
  try { recomputeAllDerived(); } catch (err) { console.error("[results] recomputeAllDerived", err); }

  return NextResponse.json({ id, status });
}

export async function DELETE(req: NextRequest) {
  const { id } = await req.json() as { id: string };
  getDb().prepare("DELETE FROM test_results WHERE id = ?").run(id);

  // Removing a reading can change which value is "latest" for a derived input.
  try { recomputeAllDerived(); } catch (err) { console.error("[results] recomputeAllDerived", err); }

  return NextResponse.json({ ok: true });
}
