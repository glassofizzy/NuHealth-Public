import "server-only";
import { getDb, getResultsForBiomarker, computeStatus, resolveRanges, getUserProfile } from "./db";
import { v4 as uuid } from "uuid";
import { computeFreshness, isVolatilityClass } from "./freshness";
import type { OutcomeView, RecordedOutcome, OutcomeStatus, OutcomeReading, Freshness } from "./outcomeTypes";

const RANK: Record<string, number> = { atrisk: 0, borderline: 1, optimal: 2 };

/** Status for a value via the canonical resolveRanges + computeStatus path. */
function statusFor(biomarkerId: string, value: number, cyclePhase: string | null, date: string | null,
  qualitative: string | null, op: string | null): OutcomeStatus {
  const profile = getUserProfile();
  const sex = profile?.sex ?? null;
  const age = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;
  const range = resolveRanges(biomarkerId, cyclePhase, date, sex, age);
  if (!range) return null;
  const bioQual = getDb().prepare("SELECT qualitative_expected FROM biomarkers WHERE id = ?")
    .get(biomarkerId) as { qualitative_expected: string | null } | undefined;
  return computeStatus(value, { ...range, qualitative_expected: bioQual?.qualitative_expected ?? null }, qualitative, op) as OutcomeStatus;
}

/** Live outcome for one biomarker relative to a treatment's start date. */
function computeOutcome(biomarkerId: string, startDate: string | null): OutcomeView | null {
  const bio = getDb().prepare("SELECT name, unit, volatility_class FROM biomarkers WHERE id = ?")
    .get(biomarkerId) as { name: string; unit: string | null; volatility_class: string | null } | undefined;
  if (!bio) return null;
  const today = new Date().toISOString().slice(0, 10);
  const base: OutcomeView = {
    biomarker_id: biomarkerId, name: bio.name, unit: bio.unit,
    baseline_value: null, baseline_date: null, baseline_status: null,
    current_value: null, current_date: null, current_status: null,
    pct_change: null, direction: "flat", trend: "flat",
    last_tested: null, freshness: null, due_for_retest: false,
    has_reading_since_start: false, readings: [],
  };
  const history = getResultsForBiomarker(biomarkerId).filter(h => !h.qualitative_result && isFinite(h.value));
  if (history.length === 0) return base;

  const current = history[history.length - 1];
  let baseline = history[0];
  if (startDate) {
    const before = history.filter(h => h.report_date <= startDate);
    if (before.length) baseline = before[before.length - 1];
  }
  const sameReading = baseline.report_date === current.report_date;
  const curStatus = statusFor(biomarkerId, current.value, current.cycle_phase ?? null, current.report_date, current.qualitative_result ?? null, current.value_operator ?? null);
  const baseStatus = sameReading ? null : statusFor(biomarkerId, baseline.value, baseline.cycle_phase ?? null, baseline.report_date, baseline.qualitative_result ?? null, baseline.value_operator ?? null);

  const direction: OutcomeView["direction"] = sameReading || current.value === baseline.value ? "flat" : current.value > baseline.value ? "up" : "down";
  let trend: OutcomeView["trend"] = "flat";
  if (!sameReading && curStatus && baseStatus) {
    const d = RANK[curStatus] - RANK[baseStatus];
    trend = d > 0 ? "improved" : d < 0 ? "worse" : "flat";
  }
  const pct = !sameReading && baseline.value !== 0 ? ((current.value - baseline.value) / baseline.value) * 100 : null;
  const cls = isVolatilityClass(bio.volatility_class) ? bio.volatility_class : null;
  const freshness = computeFreshness(cls, current.report_date, today) as Freshness;
  const readings: OutcomeReading[] = history.slice(-24).map(h => ({
    date: h.report_date, value: h.value,
    status: statusFor(biomarkerId, h.value, h.cycle_phase ?? null, h.report_date, h.qualitative_result ?? null, h.value_operator ?? null),
  }));

  return {
    ...base,
    baseline_value: sameReading ? null : baseline.value,
    baseline_date: sameReading ? null : baseline.report_date,
    baseline_status: baseStatus,
    current_value: current.value, current_date: current.report_date, current_status: curStatus,
    pct_change: pct, direction, trend,
    last_tested: current.report_date, freshness,
    due_for_retest: freshness === "stale" || freshness === "historical",
    has_reading_since_start: startDate ? history.some(h => h.report_date >= startDate) : true,
    readings,
  };
}

/** Live outcomes for every biomarker a treatment monitors/targets (via entity_links). */
export function getOutcomesForTreatment(treatmentId: string, startDate: string | null): OutcomeView[] {
  const rows = getDb().prepare(
    "SELECT DISTINCT target_id FROM entity_links WHERE source_type='treatment_record' AND source_id=? AND target_type='biomarker' AND relation IN ('monitors','targets')"
  ).all(treatmentId) as { target_id: string }[];
  return rows.map(r => computeOutcome(r.target_id, startDate)).filter((o): o is OutcomeView => o !== null);
}

/** Auto-capture: append one immutable snapshot per post-start reading not yet recorded,
 *  for each biomarker the treatment monitors/targets. Idempotent (keyed on
 *  treatment+biomarker+current_date); baseline pinned at/before the treatment start.
 *  Called on read (treatments GET) — readings enter via several paths with no chokepoint.
 *  Append-only; never rewrites test_results. */
export function syncOutcomeSnapshots(treatmentId: string, startDate: string | null): void {
  const db = getDb();
  const links = db.prepare(
    "SELECT DISTINCT target_id FROM entity_links WHERE source_type='treatment_record' AND source_id=? AND target_type='biomarker' AND relation IN ('monitors','targets')"
  ).all(treatmentId) as { target_id: string }[];
  // NB: "current_date" is quoted — bareword current_date is the SQLite CURRENT_DATE keyword.
  const exists = db.prepare('SELECT 1 FROM outcome_observations WHERE treatment_record_id=? AND biomarker_id=? AND "current_date"=?');
  const ins = db.prepare(`INSERT INTO outcome_observations
    (id, treatment_record_id, biomarker_id, baseline_value, baseline_date, baseline_status, current_value, current_date, current_status, pct_change, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`);

  for (const { target_id: biomarkerId } of links) {
    const history = getResultsForBiomarker(biomarkerId).filter(h => !h.qualitative_result && isFinite(h.value));
    if (history.length === 0) continue;
    let baseline = history[0];
    if (startDate) {
      const before = history.filter(h => h.report_date <= startDate);
      if (before.length) baseline = before[before.length - 1];
    }
    // Each post-start reading is a checkpoint: baseline (pinned) → that reading.
    const checkpoints = startDate ? history.filter(h => h.report_date > startDate) : history.slice(1);
    for (const reading of checkpoints) {
      if (reading.report_date === baseline.report_date) continue;
      if (exists.get(treatmentId, biomarkerId, reading.report_date)) continue;
      const baseStatus = statusFor(biomarkerId, baseline.value, baseline.cycle_phase ?? null, baseline.report_date, baseline.qualitative_result ?? null, baseline.value_operator ?? null);
      const curStatus = statusFor(biomarkerId, reading.value, reading.cycle_phase ?? null, reading.report_date, reading.qualitative_result ?? null, reading.value_operator ?? null);
      const pct = baseline.value !== 0 ? ((reading.value - baseline.value) / baseline.value) * 100 : null;
      ins.run(uuid(), treatmentId, biomarkerId, baseline.value, baseline.report_date, baseStatus,
        reading.value, reading.report_date, curStatus, pct);
    }
  }
}

/** Recorded snapshots for a treatment, newest checkpoint first (the auto-built progression). */
export function getRecordedOutcomes(treatmentId: string): RecordedOutcome[] {
  return getDb().prepare(`
    SELECT o.*, b.name AS name FROM outcome_observations o
    LEFT JOIN biomarkers b ON b.id = o.biomarker_id
    WHERE o.treatment_record_id = ? ORDER BY o.current_date DESC, o.recorded_at DESC
  `).all(treatmentId) as RecordedOutcome[];
}
