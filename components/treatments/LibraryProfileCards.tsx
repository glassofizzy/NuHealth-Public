"use client";
import type { DrugLibraryEntry, Alternative } from "@/lib/drugLibraryEnrich";
import type { ProcedureLibraryEntry } from "@/lib/procedureLibraryEnrich";

/**
 * Read-only drawer cards for the drug and procedure/therapy libraries — the
 * medication/injection and procedure/physio analogues of the supplement Dosage /
 * Intake cards. Deliberate deviation from the handoff (which models these types
 * with only the generic fact-rail) — see REQUIREMENTS.md §23.
 */

function Bullets({ items }: { items: string[] }) {
  return <ul className="txn-guide">{items.map((it, i) => <li key={i}><span className="txn-guide-head">{it}</span></li>)}</ul>;
}

export function DrugProfileCard({ e }: { e: DrugLibraryEntry }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, fontSize: 13, lineHeight: 1.55 }}>
      {e.boxed_warning && (
        <div style={{ borderLeft: "3px solid var(--c-atrisk)", background: "var(--c-atrisk-soft)", padding: "8px 12px", borderRadius: 6 }}>
          <strong>Boxed warning:</strong> {e.boxed_warning}
        </div>
      )}
      {e.dosing_guidelines.length > 0 && (
        <div>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>Dosing (reference — advisory only)</div>
          <ul className="txn-guide">
            {e.dosing_guidelines.map((g, i) => {
              const range = g.dose_min != null ? (g.dose_max != null && g.dose_max !== g.dose_min ? `${g.dose_min}–${g.dose_max}` : `${g.dose_min}`) : null;
              const dose = [range && g.unit ? `${range} ${g.unit}` : range, g.frequency].filter(Boolean).join(", ");
              return (
                <li key={i}>
                  <span className="txn-guide-head">{[g.indication, dose].filter(Boolean).join(" — ")}</span>
                  {(g.titration_note || g.route) && <span className="txn-guide-why">{[g.route, g.titration_note].filter(Boolean).join(" · ")}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {e.intake_guidance.length > 0 && (
        <div>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>How to take it</div>
          <ul className="txn-guide">
            {e.intake_guidance.map((r, i) => (
              <li key={i}><span className="txn-guide-head">{r.rule}</span>{r.reason && <span className="txn-guide-why">{r.reason}</span>}</li>
            ))}
          </ul>
        </div>
      )}
      {e.monitoring.length > 0 && (
        <div>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>Monitoring</div>
          <ul className="txn-guide">
            {e.monitoring.map((m, i) => (
              <li key={i}><span className="txn-guide-head">{m.parameter}</span>{(m.timing || m.reason) && <span className="txn-guide-why">{[m.timing, m.reason].filter(Boolean).join(" · ")}</span>}</li>
            ))}
          </ul>
        </div>
      )}
      {e.pregnancy_lactation && <div><strong>Pregnancy / lactation:</strong> {e.pregnancy_lactation}</div>}
    </div>
  );
}

export function ProcedureProfileCard({ e }: { e: ProcedureLibraryEntry }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, fontSize: 13, lineHeight: 1.55 }}>
      {e.overview && <p style={{ margin: 0 }}>{e.overview}</p>}
      {e.typical_course && <div><strong>Typical course:</strong> {e.typical_course}</div>}
      {e.preparation.length > 0 && <div><div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>Preparation</div><Bullets items={e.preparation} /></div>}
      {e.what_happens.length > 0 && <div><div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>What happens</div><Bullets items={e.what_happens} /></div>}
      {e.recovery_aftercare.length > 0 && <div><div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>Recovery &amp; aftercare</div><Bullets items={e.recovery_aftercare} /></div>}
      {e.risks_complications.length > 0 && (
        <div>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>Risks</div>
          <ul className="txn-guide">
            {e.risks_complications.map((r, i) => <li key={i}><span className="txn-guide-head">{r.risk}</span>{r.note && <span className="txn-guide-why">{r.note}</span>}</li>)}
          </ul>
        </div>
      )}
      {e.precautions.length > 0 && <div><div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 4 }}>Precautions</div><Bullets items={e.precautions} /></div>}
    </div>
  );
}

/** "Could also explore" — shared alternatives card; clicking an item is left to the caller. */
export function AlternativesCard({ alternatives }: { alternatives: Alternative[] }) {
  if (alternatives.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13, lineHeight: 1.5 }}>
      {alternatives.map((a, i) => (
        <div key={i}>
          <strong>{a.name}</strong>
          <span style={{ color: "var(--ink-3)" }}> · {a.type}{a.for_condition ? ` · for ${a.for_condition}` : ""}</span>
          {a.note && <div style={{ color: "var(--ink-3)", marginTop: 1 }}>{a.note}</div>}
        </div>
      ))}
    </div>
  );
}
