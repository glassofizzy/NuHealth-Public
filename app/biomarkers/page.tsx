import { getDisplayBiomarkers, getDisplayCategories, getLatestResults, resolveRanges, getUserProfile, getDb } from "@/lib/db";
import BiomearkersClient from "./BiomearkersClient";

export const dynamic = "force-dynamic";

export default function BiomearkersPage() {
  const biomarkers    = getDisplayBiomarkers();
  const categories    = getDisplayCategories();
  const latestResults = getLatestResults();

  // Resolve ranges with the same sex/age precision as getLatestResults(), so
  // markers whose only ranges are sex-specific (e.g. Ferritin has no gender-neutral
  // population default) still resolve a range — otherwise the status pill, gated on
  // `r && range`, is silently suppressed.
  const profile = getUserProfile();
  const userSex = profile?.sex ?? null;
  const userAge = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;

  const resultMap = new Map(latestResults.map(r => [r.biomarker_id, r]));

  // Vaccine cross-reference: biomarker_id → most-recent dose date for its vaccine
  const db = getDb();
  const vaxLinkRows = db.prepare(`
    SELECT vbl.biomarker_id, MAX(vd.date) as last_dose_date
    FROM vaccine_biomarker_links vbl
    JOIN vaccine_doses vd ON vd.vaccine_id = vbl.vaccine_id
    WHERE vbl.role = 'immunity'
    GROUP BY vbl.biomarker_id
  `).all() as { biomarker_id: string; last_dose_date: string }[];
  const vaccinatedAfter = new Map(vaxLinkRows.map(r => [r.biomarker_id, r.last_dose_date]));

  // Only surface markers that actually have a reading — markers with no result
  // are hidden from the page rather than rendered as empty "No data" cards.
  const enriched = biomarkers
    .filter(b => resultMap.has(b.id))
    .map(b => {
      const r = resultMap.get(b.id)!;
      const range = resolveRanges(b.id, r.cycle_phase, r.report_date, userSex, userAge);
      const lastDoseDate = vaccinatedAfter.get(b.id) ?? null;
      const isVaccinated = !!(lastDoseDate && lastDoseDate > r.report_date);
      return { biomarker: b, result: r, range, isVaccinated };
    });

  return <BiomearkersClient enriched={enriched} categories={categories} />;
}
