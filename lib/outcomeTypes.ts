// Client-safe: types for treatment → biomarker outcome tracking (S8).
// Live outcomes are computed from test_results; RecordedOutcome rows are immutable snapshots.

export type OutcomeStatus = "optimal" | "borderline" | "atrisk" | null;
export type Freshness = "current" | "recent" | "stale" | "historical" | "timeless";

export interface OutcomeReading { date: string; value: number; status: OutcomeStatus }

/** Live, always-fresh outcome for one monitored biomarker of a treatment. */
export interface OutcomeView {
  biomarker_id: string;
  name: string;
  unit: string | null;
  baseline_value: number | null;   // reading at/before the treatment start
  baseline_date: string | null;
  baseline_status: OutcomeStatus;
  current_value: number | null;    // latest reading
  current_date: string | null;
  current_status: OutcomeStatus;
  pct_change: number | null;        // null when baseline missing or zero
  direction: "up" | "down" | "flat";
  trend: "improved" | "worse" | "flat";
  // Retest signal
  last_tested: string | null;
  freshness: Freshness | null;      // null = no readings at all
  due_for_retest: boolean;          // stale/historical → time to recheck
  has_reading_since_start: boolean; // false → "log a test" empty state
  readings: OutcomeReading[];       // trajectory for the before/after sparkline
}

/** An immutable recorded milestone (outcome_observations row). */
export interface RecordedOutcome {
  id: string;
  treatment_record_id: string;
  biomarker_id: string;
  name: string | null;
  baseline_value: number | null;
  baseline_date: string | null;
  current_value: number | null;
  current_date: string | null;
  pct_change: number | null;
  note: string | null;
  recorded_at: string;
}

export function fmtPct(p: number | null): string {
  if (p == null) return "";
  const r = Math.round(p);
  return `${r > 0 ? "+" : ""}${r}%`;
}
