"use client";
import { fmtPct, type OutcomeView, type RecordedOutcome } from "@/lib/outcomeTypes";

function fmtVal(v: number | null): string {
  return v == null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function fmtDate(d: string | null): string {
  return d ? new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" }) : "—";
}
function fmtShort(d: string | null): string {
  return d ? new Date(d).toLocaleDateString("en-SG", { year: "2-digit", month: "short" }) : "";
}

/** Treatment → biomarker outcomes as the design "barbell" (baseline → now + % change),
 *  with retest eval, empty state, and the auto-built recorded progression (S8/S8.1/S10b). */
export function OutcomesSection({ outcomes, recorded }: {
  outcomes: OutcomeView[];
  recorded: RecordedOutcome[];
}) {
  if (outcomes.length === 0) return null;
  return (
    <div className="oc-list">
      {outcomes.map(o => {
        const dir = o.trend === "improved" ? "good" : o.trend === "worse" ? "bad" : null;
        const evalLabel = o.trend === "improved" ? "Improving" : o.trend === "worse" ? "Worsening"
          : o.due_for_retest ? "Re-test due" : "Stable";
        const recs = recorded.filter(r => r.biomarker_id === o.biomarker_id);
        return (
          <div key={o.biomarker_id} className="tx-outcome">
            <div className="tx-outcome-head">
              <span className="tx-outcome-marker">{o.name}</span>
              <span className={`tx-outcome-eval ${dir ? `dir-${dir}` : ""}`}>{evalLabel}</span>
            </div>

            {!o.has_reading_since_start ? (
              <div className="oc-empty" style={{ marginTop: 12 }}>No reading since this treatment started. <a href="/upload">Log a test →</a></div>
            ) : (
              <div className="tx-barbell">
                <div className="tx-barbell-end">
                  <div className="tx-barbell-val">{fmtVal(o.baseline_value)}</div>
                  <div className="tx-barbell-lbl">Baseline{o.baseline_date ? ` · ${fmtShort(o.baseline_date)}` : ""}</div>
                </div>
                <div className="tx-barbell-track">
                  {o.pct_change != null && <span className={`tx-barbell-delta ${dir ?? ""}`}>{fmtPct(o.pct_change)}</span>}
                  <span className="tx-barbell-arrow">→</span>
                </div>
                <div className="tx-barbell-end">
                  <div className={`tx-barbell-val ${dir ? `dir-${dir}` : ""}`}>{fmtVal(o.current_value)}</div>
                  <div className="tx-barbell-lbl">Now{o.unit ? ` · ${o.unit}` : ""}</div>
                </div>
              </div>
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
