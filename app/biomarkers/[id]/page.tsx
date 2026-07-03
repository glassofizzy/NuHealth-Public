import { getBiomarker, getBiomarkers, getCategories, getResultsForBiomarker, resolveRanges, computeStatus, getLatestResults, getAllRangesForBiomarker, getReports, getUserProfile, getCorrelationsForBiomarker, getPanelsForBiomarker, getDb } from "@/lib/db";
import { getTimelineEvents } from "@/lib/clinicalEvents";
import { notFound } from "next/navigation";
import TrendDetailClient from "./TrendDetailClient";

export const dynamic = "force-dynamic";

export default async function BiomarkerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bio = getBiomarker(id);
  if (!bio) notFound();

  const categories  = getCategories();
  const rawHistory  = getResultsForBiomarker(id);
  const lifeEvents  = getTimelineEvents();
  const category    = categories.find(c => c.id === bio.category_id);
  const profile     = getUserProfile();
  const userSex     = profile?.sex ?? null;
  const userAge     = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;

  const history = rawHistory.map(r => {
    const range = resolveRanges(id, r.cycle_phase, r.report_date, userSex, userAge);
    const rangeWithQual = range
      ? { ...range, qualitative_expected: bio.qualitative_expected ?? null }
      : null;
    const status = rangeWithQual
      ? computeStatus(r.value, rangeWithQual, r.qualitative_result, r.value_operator)
      : (r.status as "optimal" | "borderline" | "atrisk" | null) || "borderline";
    // Derive IVF cycle ID from the deterministic report ID (ivf-stim-{cycleId}-{YYYY-MM-DD}).
    const ivfCycleId = r.report_id?.startsWith('ivf-stim-')
      ? r.report_id.slice(9, -11)   // strip "ivf-stim-" prefix and "-YYYY-MM-DD" suffix
      : null;
    return {
      value: r.value,
      date: r.report_date,
      status: status as "optimal" | "borderline" | "atrisk",
      cyclePhase: r.cycle_phase,
      cycleId: ivfCycleId,
      ranges: {
        ref:     [range?.ref_min ?? 0, range?.ref_max ?? Infinity] as [number, number],
        optimal: [range?.optimal_min ?? 0, range?.optimal_max ?? Infinity] as [number, number],
      },
      valueOperator: r.value_operator,
      qualitativeResult: r.qualitative_result,
    };
  });

  const latest = history[history.length - 1] ?? null;
  const latestRange = latest ? resolveRanges(id, latest.cyclePhase, latest.date) : null;
  const allRanges = bio.phase_dependent ? getAllRangesForBiomarker(id) : [];

  // Build related markers and panel memberships
  const allBiomarkers = getBiomarkers();
  const bioMap = new Map(allBiomarkers.map(b => [b.id, b]));
  const latestResults = getLatestResults();
  const latestMap = new Map(latestResults.map(r => [r.biomarker_id, r]));

  const rawCorrs = getCorrelationsForBiomarker(id);
  const related = rawCorrs
    .map(c => {
      const rb = bioMap.get(c.related_id);
      if (!rb) return null;
      const lr = latestMap.get(c.related_id);
      return {
        id: c.related_id,
        name: rb.name,
        unit: rb.unit ?? null,
        direction: c.direction,
        note: c.note ?? "",
        latestValue: lr ? lr.value : null,
        latestStatus: lr ? lr.status : null,
        latestValueOperator: lr ? (lr.value_operator ?? null) : null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const panels = getPanelsForBiomarker(id).map(p => ({ id: p.id, name: p.name }));
  const latestReportId = getReports()[0]?.id ?? null;

  // Vaccine cross-reference for this biomarker
  const db = getDb();
  const vaxLinks = db.prepare(`
    SELECT vbl.vaccine_id, vbl.role, vbl.note, v.name as vaccine_name,
      (SELECT MAX(vd.date) FROM vaccine_doses vd WHERE vd.vaccine_id = vbl.vaccine_id) as last_dose_date
    FROM vaccine_biomarker_links vbl
    JOIN vaccines v ON v.id = vbl.vaccine_id
    WHERE vbl.biomarker_id = ?
  `).all(id) as { vaccine_id: string; role: string; note: string | null; vaccine_name: string; last_dose_date: string | null }[];

  const latestResult = latestMap.get(id);
  const relatedVaccines = vaxLinks.map(l => ({
    vaccineId: l.vaccine_id,
    vaccineName: l.vaccine_name,
    role: l.role as "immunity" | "active" | "exposure" | "screening",
    note: l.note,
    lastDoseDate: l.last_dose_date,
    doseAfterResult: !!(l.last_dose_date && latestResult && l.last_dose_date > latestResult.report_date),
  }));

  return (
    <TrendDetailClient
      bio={bio}
      category={category || null}
      history={history}
      latest={latest}
      latestRange={latestRange}
      lifeEvents={lifeEvents}
      related={related}
      panels={panels}
      allRanges={allRanges}
      latestReportId={latestReportId}
      relatedVaccines={relatedVaccines}
    />
  );
}
