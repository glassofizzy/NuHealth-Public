import Link from "next/link";
import {
  getLatestResults, getActiveSymptoms, getUserProfile,
  getReports, getResultsForBiomarker, getCategories,
} from "@/lib/db";
import { getActiveInterventions } from "@/lib/treatmentDb";
import { getCachedInsights } from "@/lib/insights";
import { symptomLabel } from "@/lib/symptoms";
import { formatResultValue } from "@/lib/formatResultValue";
import PrintButton from "@/components/PrintButton";

export const dynamic = "force-dynamic";

const LIFE_STAGE_LABEL: Record<string, string> = {
  cycle_optimization: "Cycle optimization", fertility_planning: "Fertility planning",
  egg_freezing_ivf: "Egg freezing / IVF", pregnancy_prep: "Pregnancy prep",
  postpartum: "Postpartum", perimenopause: "Perimenopause",
  performance: "Performance / strength", longevity: "Longevity / metabolic",
  endo_pcos_support: "Endometriosis / PCOS support",
};
const FERTILITY_GOAL_LABEL: Record<string, string> = {
  trying_to_conceive: "Trying to conceive", not_trying: "Not trying",
  preventing: "Preventing pregnancy", exploring: "Exploring options",
};
const CONF_LABEL: Record<string, string> = { strong: "Strong", moderate: "Moderate", weak: "Weak" };

export default function DoctorPrepPage() {
  const profile = getUserProfile();
  const latest = getLatestResults();
  const symptoms = getActiveSymptoms();
  const reports = getReports();
  const cached = reports[0]?.id ? getCachedInsights(reports[0].id).insights : null;
  const catName = Object.fromEntries(getCategories().map(c => [c.id, c.name]));

  const abnormal = latest
    .filter(r => r.status === "atrisk" || r.status === "borderline")
    .sort((a, b) => (a.status === "atrisk" ? 0 : 1) - (b.status === "atrisk" ? 0 : 1));

  // Interventions live in treatment_records (C2); getActiveInterventions maps them to kinds.
  const meds = getActiveInterventions().filter(e => e.kind === "medication" || e.kind === "supplement");

  // Notable recent moves: ≥15% change between the two most recent readings.
  const trends = latest.map(r => {
    const h = getResultsForBiomarker(r.biomarker_id);
    if (h.length < 2) return null;
    const last = h[h.length - 1].value, prev = h[h.length - 2].value;
    if (prev === 0) return null;
    const pct = (last - prev) / Math.abs(prev);
    if (Math.abs(pct) < 0.15) return null;
    return { name: r.biomarker_name, prev, last, pct, unit: r.unit ?? "" };
  }).filter(Boolean) as { name: string; prev: number; last: number; pct: number; unit: string }[];

  const topPatterns = (cached?.patterns ?? []).slice(0, 3);
  const topRiskNarratives = (cached?.riskNarratives ?? []).slice(0, 3);
  const topCrossSystem = (cached?.crossSystemInsights ?? []).slice(0, 3);
  const goal = [profile?.life_stage ? LIFE_STAGE_LABEL[profile.life_stage] : null,
               profile?.fertility_goal ? FERTILITY_GOAL_LABEL[profile.fertility_goal] : null]
              .filter(Boolean).join(" · ");

  return (
    <div className="view packet">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Doctor prep</h1>
          <p className="page-sub">A one-page summary to bring to your appointment. Generated from your latest results and context.</p>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <PrintButton />
          <Link href="/insights" className="pill-btn ghost no-print" style={{ fontSize: 12 }}>← Back</Link>
        </div>
      </div>

      {goal && (
        <div className="packet-section">
          <h2>What I&apos;m trying to solve</h2>
          <p style={{ fontSize: 14 }}>{goal}</p>
        </div>
      )}

      {topPatterns.length > 0 && (
        <div className="packet-section">
          <h2>Top patterns</h2>
          <ol style={{ paddingLeft: 18, display: "flex", flexDirection: "column", gap: 8 }}>
            {topPatterns.map(p => (
              <li key={p.id} style={{ fontSize: 14, lineHeight: 1.5 }}>
                <strong>{p.name}</strong> <span style={{ color: "var(--ink-3)" }}>({CONF_LABEL[p.confidence] ?? p.confidence} confidence)</span>
                {p.storyline ? <> — {p.storyline}</> : null}
              </li>
            ))}
          </ol>
        </div>
      )}

      {topCrossSystem.length > 0 && (
        <div className="packet-section">
          <h2>Cross-system observations</h2>
          <ul style={{ paddingLeft: 18, display: "flex", flexDirection: "column", gap: 8 }}>
            {topCrossSystem.map((x, i) => (
              <li key={i} style={{ fontSize: 14, lineHeight: 1.5 }}>
                <strong>{x.systems.join(" · ")}</strong> — {x.observation}
                {x.whyItMatters ? <span style={{ color: "var(--ink-3)" }}> ({x.whyItMatters})</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      {topRiskNarratives.length > 0 && (
        <div className="packet-section">
          <h2>Longevity outlook</h2>
          <ul style={{ paddingLeft: 18, display: "flex", flexDirection: "column", gap: 10 }}>
            {topRiskNarratives.map((r, i) => {
              const title = r.domain.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
              return (
                <li key={i} style={{ fontSize: 14, lineHeight: 1.5 }}>
                  <strong>{title}</strong>{" "}
                  <span style={{ color: "var(--ink-3)" }}>({r.timeHorizon} · {r.longevityPriority} priority)</span>
                  {r.riskIncreasingSignals.length > 0 && (
                    <div style={{ marginTop: 2 }}>↑ {r.riskIncreasingSignals.join("; ")}</div>
                  )}
                  {r.protectiveSignals.length > 0 && (
                    <div>↓ {r.protectiveSignals.join("; ")}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="packet-section">
        <h2>Out-of-range results</h2>
        {abnormal.length === 0 ? (
          <p className="muted-line">All tracked markers are within range.</p>
        ) : (
          <table>
            <thead><tr><th>Biomarker</th><th>Category</th><th>Value</th><th>Status</th></tr></thead>
            <tbody>
              {abnormal.map(r => (
                <tr key={r.biomarker_id}>
                  <td>{r.biomarker_name}</td>
                  <td>{catName[r.category_id] ?? r.category_id}</td>
                  <td>{r.qualitative_result ?? `${formatResultValue(r.value, r.value_operator, null, null)} ${r.unit ?? ""}`}</td>
                  <td>{r.status === "atrisk" ? "Out of range" : "Caution"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {trends.length > 0 && (
        <div className="packet-section">
          <h2>Notable changes</h2>
          <table>
            <thead><tr><th>Biomarker</th><th>Previous</th><th>Latest</th><th>Change</th></tr></thead>
            <tbody>
              {trends.map((t, i) => (
                <tr key={i}>
                  <td>{t.name}</td>
                  <td>{t.prev} {t.unit}</td>
                  <td>{t.last} {t.unit}</td>
                  <td>{t.pct > 0 ? "+" : ""}{Math.round(t.pct * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {symptoms.length > 0 && (
        <div className="packet-section">
          <h2>Symptoms</h2>
          <p style={{ fontSize: 14 }}>{symptoms.map(s => symptomLabel(s.symptom) + (s.severity ? ` (${s.severity})` : "")).join(", ")}</p>
        </div>
      )}

      {meds.length > 0 && (
        <div className="packet-section">
          <h2>Medications &amp; supplements</h2>
          <p style={{ fontSize: 14 }}>{meds.map(e => e.label + (e.dose ? ` (${e.dose})` : "")).join(", ")}</p>
        </div>
      )}

      <div className="packet-section">
        <h2>Questions to ask</h2>
        {cached?.doctorQuestions && cached.doctorQuestions.length > 0 ? (
          <ol style={{ paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }}>
            {cached.doctorQuestions.map((q, i) => <li key={i} style={{ fontSize: 14, lineHeight: 1.5 }}>{q}</li>)}
          </ol>
        ) : (
          <p className="muted-line no-print">
            Generate analysis on the <Link href="/insights">Insights page</Link> to populate prioritized questions.
          </p>
        )}
      </div>

      <p className="muted-line" style={{ marginTop: 32 }}>{cached?.disclaimer ?? "This is lab pattern interpretation, not medical advice or diagnosis. Verify findings with your clinician."}</p>
    </div>
  );
}
