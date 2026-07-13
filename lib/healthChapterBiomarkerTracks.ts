import "server-only";
import { computeStatus, getDb, getResultsForBiomarker, getUserProfile, resolveRanges } from "./db";
import type { LinkStatus, LinkView } from "./entityLinkTypes";
import type { BiomarkerTrackMarker, BiomarkerTrackView, ChapterView } from "./healthChapterTypes";

const VALID_STATUS = new Set<LinkStatus>(["optimal", "borderline", "atrisk"]);

function statusForResult(biomarkerId: string, result: ReturnType<typeof getResultsForBiomarker>[number]): LinkStatus {
  const profile = getUserProfile();
  const sex = profile?.sex ?? null;
  const age = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;
  const range = resolveRanges(biomarkerId, result.cycle_phase ?? null, result.report_date, sex, age);
  if (range) {
    const bioQual = getDb().prepare("SELECT qualitative_expected FROM biomarkers WHERE id = ?")
      .get(biomarkerId) as { qualitative_expected: string | null } | undefined;
    return computeStatus(
      result.value,
      { ...range, qualitative_expected: bioQual?.qualitative_expected ?? null },
      result.qualitative_result ?? null,
      result.value_operator ?? null
    );
  }
  return VALID_STATUS.has(result.status as LinkStatus) ? result.status as LinkStatus : "borderline";
}

function fmtMarkerRows(ids: string[]): BiomarkerTrackMarker[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = getDb().prepare(`
    SELECT id, type, label, dose, start_date
    FROM treatment_records
    WHERE id IN (${placeholders}) AND start_date IS NOT NULL
    ORDER BY start_date ASC
  `).all(...ids) as Array<{ id: string; type: string; label: string; dose: string | null; start_date: string }>;
  return rows.map(r => ({ label: r.label, type: r.type, dose: r.dose, date: r.start_date }));
}

export function getHealthChapterBiomarkerTracks(c: ChapterView, links: LinkView[]): BiomarkerTrackView[] {
  const biomarkerIds = links
    .filter(l => l.other_type === "biomarker" && l.relation === "monitors")
    .map(l => l.other_id);
  if (biomarkerIds.length === 0) return [];

  const treatmentIds = links
    .filter(l => l.other_type === "treatment_record" && l.relation === "treats")
    .map(l => l.other_id);
  const markers = fmtMarkerRows(treatmentIds);

  return biomarkerIds.flatMap(biomarkerId => {
    const bio = getDb().prepare("SELECT name, unit FROM biomarkers WHERE id = ?")
      .get(biomarkerId) as { name: string; unit: string | null } | undefined;
    if (!bio) return [];

    const all = getResultsForBiomarker(biomarkerId);
    let trail = all.filter(r =>
      (!c.start_date || r.report_date >= c.start_date) &&
      (!c.end_date || r.report_date <= c.end_date)
    );
    if (trail.length === 0 && all.length > 0) trail = all.slice(-1);
    if (trail.length === 0) return [];

    const first = trail[0];
    const last = trail[trail.length - 1];
    return [{
      biomarker_id: biomarkerId,
      name: bio.name,
      unit: bio.unit,
      baseline: { value: first.value, date: first.report_date, status: statusForResult(biomarkerId, first) },
      now: { value: last.value, date: last.report_date, status: statusForResult(biomarkerId, last) },
      markers,
      pending: false,
      reading_count: trail.length,
    }];
  });
}
