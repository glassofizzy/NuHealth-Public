import { NextRequest, NextResponse } from "next/server";
import {
  getVaccines, getGuidelines, getDoses, getSchedules,
  getBiomarkerLinks, getConditionRules, getActiveConditions, addDose,
} from "@/lib/vaccineDb";
import { getDb, getLatestResults } from "@/lib/db";
import { v4 as uuid } from "uuid";

export async function GET() {
  try {
    const vaccines       = getVaccines();
    const guidelines     = getGuidelines();
    const doses          = getDoses();
    const biomarkerLinks = getBiomarkerLinks();
    const conditionRules = getConditionRules();
    const activeConditions = getActiveConditions();
    const schedules = [
      ...getSchedules("sg"),
      ...getSchedules("who"),
    ];

    // Build biomarkerEvidence for serology-aware status. Reuse getLatestResults() —
    // the dashboard's own source of truth — which resolves the correct reference range
    // per patient context and recomputes `status` fresh (stored status is unreliable;
    // many rows are NULL). The vaccine engine maps optimal→immune, borderline→equivocal,
    // atrisk→low, gated on the result being dated on/after the last dose.
    const immunityLinks = biomarkerLinks.filter(l => l.role === "immunity");
    const biomarkerEvidence: Record<string, Record<string, {
      status: "optimal" | "borderline" | "atrisk" | null;
      value: number | null; qualitativeResult: string | null;
      resultDate: string | null; biomarkerName: string; unit: string | null;
    }>> = {};

    try {
      const latestByBio = new Map(getLatestResults().map(r => [r.biomarker_id, r]));
      for (const link of immunityLinks) {
        const r = latestByBio.get(link.biomarker_id);
        if (!r) continue;
        if (!biomarkerEvidence[link.vaccine_id]) biomarkerEvidence[link.vaccine_id] = {};
        biomarkerEvidence[link.vaccine_id][link.biomarker_id] = {
          status: (r.status as "optimal" | "borderline" | "atrisk" | null) ?? null,
          value: r.value,
          qualitativeResult: r.qualitative_result ?? null,
          resultDate: r.report_date,
          biomarkerName: r.biomarker_name,
          unit: r.unit ?? null,
        };
      }
    } catch (evidenceErr) {
      console.error("[GET /api/vaccinations] biomarkerEvidence build failed:", evidenceErr);
      // Non-fatal — return empty evidence so the page still loads
    }

    return NextResponse.json({ vaccines, guidelines, schedules, doses, biomarkerLinks, conditionRules, activeConditions, biomarkerEvidence });
  } catch (err) {
    console.error("[GET /api/vaccinations] fatal:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json() as Record<string, unknown>;

  if (body.type === "dose") {
    const id = addDose({
      vaccine_id: body.vaccine_id as string,
      dose_num:   body.dose_num   != null ? Number(body.dose_num) : null,
      date:       body.date       as string,
      brand:      body.brand      as string | null ?? null,
      location:   body.location   as string | null ?? null,
      provider:   body.provider   as string | null ?? null,
      lot_number: body.lot_number as string | null ?? null,
      file_path:  body.file_path  as string | null ?? null,
      file_hash:  body.file_hash  as string | null ?? null,
      effects:    (body.effects   as string[] | null) ?? [],
      flagged:    (body.flagged   as string[] | null) ?? [],
    });
    return NextResponse.json({ id });
  }

  if (body.type === "vaccine") {
    const db = getDb();
    const id = (body.id as string) || uuid();
    db.prepare(`INSERT INTO vaccines
      (id,name,abbr,type,diseases,about,formulation,side_effects,interactions,contraindications,flags_contraindicated,sort_order)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      id, body.name, body.abbr ?? null, body.vaccine_type ?? "unknown",
      JSON.stringify(body.diseases ?? []),
      body.about ?? null, body.formulation ?? null,
      JSON.stringify(body.side_effects ?? []),
      JSON.stringify(body.interactions ?? []),
      JSON.stringify(body.contraindications ?? []),
      JSON.stringify(body.flags_contraindicated ?? []),
      body.sort_order ?? 999,
    );
    if (body.guideline_id) {
      db.prepare(`INSERT OR IGNORE INTO vaccine_schedules
        (id,vaccine_id,guideline_id,doses,booster_months,age_min,age_max,note)
        VALUES (?,?,?,?,?,?,?,?)
      `).run(
        uuid(), id, body.guideline_id,
        body.doses ?? null, body.booster_months ?? null,
        body.age_min ?? null, body.age_max ?? null,
        body.note ?? null,
      );
    }
    return NextResponse.json({ id });
  }

  return NextResponse.json({ error: "Unknown type" }, { status: 400 });
}
