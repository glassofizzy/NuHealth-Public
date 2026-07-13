"use client";
import { fmtPct, type OutcomeView, type RecordedOutcome } from "@/lib/outcomeTypes";
import { BiomarkerTrack } from "@/components/ui/BiomarkerTrack";
import type { BiomarkerTrackMarker, BiomarkerTrackPoint, BiomarkerTrackView } from "@/lib/healthChapterTypes";
import type { LinkStatus } from "@/lib/entityLinkTypes";

function fmtVal(v: number | null): string {
  return v == null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function fmtDate(d: string | null): string {
  return d ? new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" }) : "—";
}

function statusOrFallback(status: OutcomeView["current_status"]): LinkStatus {
  return status ?? "borderline";
}

function outcomePoint(value: number | null, date: string | null, status: OutcomeView["current_status"]): BiomarkerTrackPoint | null {
  if (value == null || !date) return null;
  return { value, date, status: statusOrFallback(status) };
}

function trackFromOutcome(o: OutcomeView, markers: BiomarkerTrackMarker[]): BiomarkerTrackView | null {
  const now = outcomePoint(o.current_value, o.current_date, o.current_status);
  if (!now) return null;
  const baseline = outcomePoint(o.baseline_value, o.baseline_date, o.baseline_status) ?? now;
  const hasTwoDistinctReadings = baseline.date !== now.date || baseline.value !== now.value;
  return {
    biomarker_id: o.biomarker_id,
    name: o.name,
    unit: o.unit,
    baseline,
    now,
    markers,
    pending: false,
    reading_count: hasTwoDistinctReadings ? 2 : 1,
  };
}

/** Treatment → biomarker outcomes as shared baseline → now tracks with treatment markers,
 *  plus retest eval, empty state, and the auto-built recorded progression (S8/S8.1/S10b). */
export function OutcomesSection({ outcomes, recorded, markers = [] }: {
  outcomes: OutcomeView[];
  recorded: RecordedOutcome[];
  markers?: BiomarkerTrackMarker[];
}) {
  if (outcomes.length === 0) return null;
  return (
    <div className="oc-list">
      {outcomes.map(o => {
        const dir = o.trend === "improved" ? "good" : o.trend === "worse" ? "bad" : null;
        const evalLabel = o.trend === "improved" ? "Improving" : o.trend === "worse" ? "Worsening"
          : o.due_for_retest ? "Re-test due" : "Stable";
        const recs = recorded.filter(r => r.biomarker_id === o.biomarker_id);
        const track = trackFromOutcome(o, markers);
        return (
          <div key={o.biomarker_id} className="tx-outcome">
            <div className="tx-outcome-head">
              <span className="tx-outcome-marker">{o.name}</span>
              <span className={`tx-outcome-eval ${dir ? `dir-${dir}` : ""}`}>{evalLabel}</span>
            </div>

            {!o.has_reading_since_start ? (
              <div className="oc-empty" style={{ marginTop: 12 }}>No reading since this treatment started. <a href="/upload">Log a test →</a></div>
            ) : track ? (
              <BiomarkerTrack data={track} />
            ) : (
              <div className="oc-empty" style={{ marginTop: 12 }}>No numeric reading available yet. <a href="/upload">Log a test →</a></div>
            )}

            {recs.length > 1 && (
              <div className="tx-barbell-progression">
                {recs.map(r => (
                  <div key={r.id} className="oc-rec-row">
                    <span className="oc-rec-meta">{fmtDate(r.current_date)}: {fmtVal(r.baseline_value)} → {fmtVal(r.current_value)}{r.pct_change != null ? ` (${fmtPct(r.pct_change)})` : ""}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
