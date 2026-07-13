"use client";

import { useState, useEffect } from "react";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import { Accordion } from "@/components/ui/Accordion";
import { InteractionBanners } from "@/components/ui/InteractionFlags";
import GeminiAuthPrompt from "@/components/upload/GeminiAuthPrompt";
import type { TreatmentType } from "@/lib/treatmentTypes";
import type { ExplorationView, ExplorerSource, ExplorerSeverity, ExplorerConfidence } from "@/lib/treatmentExplorerTypes";

/**
 * Treatment Explorer report — the "Open report →" slide-over for a candidate.
 * Reuses the treatment drawer chrome (user decision 2026-07-10): same shell,
 * banners, accordions, pills. Candidates are never treatment records — the
 * header shows the dashed "Exploratory" pill instead of a status pill, and the
 * footer CTAs are Discard | Add to record | Save this check.
 */

const SEV_BANNER: Record<ExplorerSeverity, string> = { warning: "block", caution: "caution", info: "info" };
const SEV_PILL: Record<ExplorerSeverity, string> = { warning: "status-atrisk", caution: "status-borderline", info: "status-optimal" };
const URGENCY_PILL: Record<string, string> = { urgent: "status-atrisk", prompt: "status-borderline", routine: "status-optimal" };
const WHEN_LABEL: Record<string, string> = {
  baseline: "Baseline before starting",
  recheck_4_6_weeks: "Recheck in 4–6 weeks",
  recheck_3_months: "Recheck in 3 months",
  if_symptomatic: "Test if symptoms appear",
};

function fmtDate(d: string): string {
  return new Date(d.replace(" ", "T") + (d.includes("Z") || d.includes("+") ? "" : "Z"))
    .toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}

function ConfidenceChip({ c }: { c: ExplorerConfidence }) {
  return <span className="label" style={{ fontSize: 10, whiteSpace: "nowrap" }}>{c} confidence</span>;
}

function Sources({ sources }: { sources: ExplorerSource[] }) {
  if (sources.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 6 }}>
      {sources.map((s, i) => (
        <a key={i} href={s.url} target="_blank" rel="noopener noreferrer"
          style={{ fontSize: 11, color: "var(--ink-3)", textDecoration: "none" }}>
          {s.title}{s.publisher && <> — {s.publisher}</>} ↗
        </a>
      ))}
    </div>
  );
}

function SectionH({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, margin: "22px 0 10px" }}>
      {children}
    </div>
  );
}

export function ExplorationReportDrawer({ exploration: x, onClose, onDiscard, onAddToRecord, onSaveCheck, onChanged }: {
  exploration: ExplorationView;
  /** ✕ / ESC / backdrop / "Close" — just closes the drawer. */
  onClose: () => void;
  onDiscard: () => void;
  onAddToRecord: () => void;
  /** "Save this check" — archives the exploration: it leaves the banner and
   *  moves to the Exploration history section below Past Treatments. */
  onSaveCheck: () => void;
  /** Refresh the band (after a retry kicks a new run). */
  onChanged: () => void;
}) {
  const d = x.deterministic;
  const n = x.narrative;
  const [reauthing, setReauthing] = useState(false);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rerun = async (forceClaude: boolean) => {
    setRetrying(true);
    try {
      await fetch(`/api/treatments/explore/${x.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rerun", ...(forceClaude && { forceClaude: true }) }),
      });
    } finally {
      setRetrying(false);
      onChanged();
      onClose(); // the band card shows Researching…
    }
  };
  const reauthThenRerun = async () => {
    setReauthing(true);
    try {
      const r = await fetch("/api/auth/gemini-reauth", { method: "POST" }).then(res => res.json()) as { ok: boolean };
      if (r.ok) await rerun(false);
    } catch { /* stays on the error state */ }
    setReauthing(false);
  };

  const dosageAlert = d?.dosageAlert && (d.dosageAlert.level === "warning" || d.dosageAlert.level === "caution") ? d.dosageAlert : null;
  const lib = d?.libraryProfile ?? null;
  const relations = [...(d?.helpsWith ?? []).map(r => ({ ...r, kind: "helps" as const })),
                     ...(d?.competesWith ?? []).map(r => ({ ...r, kind: "competes" as const }))];

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" style={{ width: "max(460px, 50vw)" }}>
        <div className="drawer-head">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span className="tx-ico" style={{ color: "var(--ink-2)" }}><TreatmentIcon type={x.proposed.type as TreatmentType} size={18} /></span>
            <span className="vax-type-tag">{x.proposed.type}</span>
            <span className="txc-exploratory">Exploratory</span>
          </div>
          <button className="drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="drawer-content" style={{ padding: "24px 28px" }}>
          <h2 className="display" style={{ fontSize: 28, margin: "0 0 4px" }}>{x.proposed.name}</h2>
          <div className="label" style={{ marginBottom: 14 }}>
            {[x.proposed.brand, x.proposed.indication && `for ${x.proposed.indication}`, `checked ${fmtDate(x.updated_at)}`]
              .filter(Boolean).join(" · ")}
          </div>
          {(x.proposed.dose || x.proposed.schedule) && (
            <div className="tx-drawer-dose">
              <span className="val">{x.proposed.dose ?? "—"}</span>
              {x.proposed.schedule && <span className="sched">{x.proposed.schedule}</span>}
            </div>
          )}

          {/* Run state (the narrative half may still be researching / failed). */}
          {x.run_status === "running" && (
            <div className="vax-banner info" style={{ marginBottom: 12 }}>
              <div className="vax-banner-mark"><span className="txc-saved-spin" aria-hidden /></div>
              <div className="vax-banner-body"><p className="vax-banner-msg">Analyzing your record… the full report appears here when the research completes.</p></div>
            </div>
          )}
          {x.run_status === "error" && (
            x.narrative_error === "gemini_auth" ? (
              <GeminiAuthPrompt
                claudeAvailable
                reauthing={reauthing}
                busy={retrying}
                onReauth={reauthThenRerun}
                onUseClaude={() => rerun(true)}
                note="The research run needs Gemini credentials. Re-authenticate, or research with Claude instead."
                busyLabel="Researching…"
              />
            ) : (
              <div className="vax-banner caution" style={{ marginBottom: 12 }}>
                <div className="vax-banner-mark">!</div>
                <div className="vax-banner-body">
                  <div className="vax-banner-head"><span className="vax-banner-title">Research failed</span></div>
                  <p className="vax-banner-msg">The safety checks below still apply. You can retry the research run.</p>
                  <button className="pill-btn ghost" style={{ marginTop: 8, fontSize: 11 }} disabled={retrying} onClick={() => rerun(false)}>
                    {retrying ? "Retrying…" : "Retry research"}
                  </button>
                </div>
              </div>
            )
          )}

          {n?.summary && <p style={{ fontSize: 14.5, lineHeight: 1.6, color: "var(--ink)", margin: "0 0 6px" }}>{n.summary}</p>}

          {/* Deterministic safety — reviewed rules + dose math. */}
          <InteractionBanners flags={d?.flags} selfType="treatment_record" selfId="exploration:proposed" />
          {dosageAlert && (
            <div className={`vax-banner ${dosageAlert.level === "warning" ? "block" : "caution"}`} style={{ marginBottom: 10 }}>
              <div className="vax-banner-mark">!</div>
              <div className="vax-banner-body">
                <div className="vax-banner-head"><span className="vax-banner-title">Dose check</span></div>
                <p className="vax-banner-msg">{dosageAlert.reason}</p>
              </div>
            </div>
          )}
          {(d?.contraindications?.length ?? 0) > 0 && (
            <div style={{ fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.55, marginBottom: 6 }}>
              {d!.contraindications.map((c, i) => (
                <div key={i}>
                  <strong>{c.condition}</strong>{c.note && <> — {c.note}</>}
                  {c.preliminary && <span className="label" style={{ fontSize: 9.5, marginLeft: 6 }}>preliminary</span>}
                </div>
              ))}
            </div>
          )}

          {n && n.watchOuts.length > 0 && (
            <>
              <SectionH>Watch out for</SectionH>
              {n.watchOuts.map((w, i) => (
                <div key={i} className={`vax-banner ${SEV_BANNER[w.severity]}`} style={{ marginBottom: 10 }}>
                  <div className="vax-banner-mark">!</div>
                  <div className="vax-banner-body">
                    <div className="vax-banner-head">
                      <span className="vax-banner-title">{w.title}</span>
                      <ConfidenceChip c={w.confidence} />
                    </div>
                    <p className="vax-banner-msg">{w.detail}</p>
                    <Sources sources={w.sources} />
                  </div>
                </div>
              ))}
            </>
          )}

          {n?.recommendedDose && (
            <>
              <SectionH>Commonly used protocol</SectionH>
              <div style={{ border: "1px solid var(--hair)", borderRadius: 8, padding: "12px 14px", background: "var(--surface)" }}>
                <div style={{ fontSize: 18, fontFamily: "var(--num-font)", color: "var(--ink)" }}>{n.recommendedDose.dose_range}</div>
                <div style={{ fontSize: 12.5, color: "var(--ink-2)", marginTop: 4, lineHeight: 1.5 }}>{n.recommendedDose.protocol}</div>
                <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 6 }}>{n.recommendedDose.source} — confirm with your doctor before starting.</div>
              </div>
            </>
          )}

          {lib && (
            <Accordion title={`${lib.kind === "procedure" ? "What it involves" : lib.kind === "drug" ? "Reference profile" : "Dosage guidance"}${lib.preliminary ? " · preliminary" : ""}`}>
              <div style={{ fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.6 }}>
                {lib.preliminary && <p style={{ margin: "0 0 8px", color: "var(--ink-3)", fontSize: 11.5 }}>Freshly researched reference data — not yet curator-reviewed.</p>}
                {lib.overview && <p style={{ margin: "0 0 8px" }}>{lib.overview}</p>}
                {lib.use_cases.length > 0 && (
                  <div style={{ marginBottom: 6 }}><strong>Used for:</strong> {lib.use_cases.map(u => u.label).join(" · ")}</div>
                )}
                {lib.rda_display && <div><strong>Reference intake:</strong> {lib.rda_display}</div>}
                {(lib.ul_display || lib.ul_mg != null) && <div><strong>Upper limit:</strong> {lib.ul_display ?? `${lib.ul_mg} mg/day`}</div>}
                {lib.absorption_window_mg != null && <div><strong>Absorption window:</strong> ~{lib.absorption_window_mg} mg per dose</div>}
                {lib.form_recommendation && <div style={{ marginTop: 6 }}>{lib.form_recommendation}</div>}
                {lib.matchedDosing?.baseline && <div style={{ marginTop: 6 }}><strong>For you:</strong> {lib.matchedDosing.baseline}</div>}
                {lib.matchedDosing?.situational.map((s, i) => <div key={i}>· {s}</div>)}
                {(lib.sections ?? []).map((sec, si) => (
                  <div key={si} style={{ marginTop: 8 }}>
                    <strong>{sec.label}:</strong>
                    <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                      {sec.items.map((it, i) => <li key={i}>{it}</li>)}
                    </ul>
                  </div>
                ))}
                {lib.intake_guidance.length > 0 && (
                  <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                    {lib.intake_guidance.map((g, i) => <li key={i}>{g.rule} — <span style={{ color: "var(--ink-3)" }}>{g.reason}</span></li>)}
                  </ul>
                )}
                {lib.sideEffects.length > 0 && <div style={{ marginTop: 8 }}><strong>Side effects:</strong> {lib.sideEffects.join(", ")}</div>}
                {lib.interactions.length > 0 && <div style={{ marginTop: 4 }}><strong>Interacts with:</strong> {lib.interactions.join(", ")}</div>}
              </div>
            </Accordion>
          )}

          {lib?.alternatives && lib.alternatives.length > 0 && (
            <>
              <SectionH>Could also explore{lib.preliminary ? " · preliminary" : ""}</SectionH>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {lib.alternatives.map((a, i) => (
                  <div key={i} style={{ fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.5 }}>
                    <strong>{a.name}</strong>
                    <span style={{ color: "var(--ink-3)" }}> · {a.type}{a.for_condition ? ` · for ${a.for_condition}` : ""}</span>
                    {a.note && <div style={{ color: "var(--ink-3)", marginTop: 1 }}>{a.note}</div>}
                  </div>
                ))}
              </div>
            </>
          )}

          {relations.length > 0 && (
            <>
              <SectionH>Helps with · Competes with</SectionH>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {relations.map((r, i) => (
                  <div key={i} style={{ fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.5 }}>
                    <span className={`status-pill ${r.kind === "helps" ? "status-optimal" : "status-borderline"}`} style={{ marginRight: 8 }}>
                      {r.kind === "helps" ? "Helps" : "Competes"}
                    </span>
                    <strong>{r.compound}</strong>
                    {r.activeMatch && <span style={{ color: "var(--c-borderline)" }}> — you take {r.activeMatch}</span>}
                    {r.note && <div style={{ marginTop: 2, color: "var(--ink-3)" }}>{r.note}</div>}
                  </div>
                ))}
              </div>
            </>
          )}

          {n && n.interactionsWithCurrent.length > 0 && (
            <>
              <SectionH>With what you take now</SectionH>
              {n.interactionsWithCurrent.map((it, i) => (
                <div key={i} style={{ marginBottom: 10, fontSize: 12.5, lineHeight: 1.55 }}>
                  <span className={`status-pill ${SEV_PILL[it.severity]}`} style={{ marginRight: 8 }}>{it.severity}</span>
                  <strong>{it.with}</strong> — {it.note}
                  <Sources sources={it.sources} />
                </div>
              ))}
            </>
          )}

          {n && n.biomarkersToWatch.length > 0 && (
            <>
              <SectionH>Biomarkers to watch</SectionH>
              <div style={{ border: "1px solid var(--hair)", borderRadius: 8, overflow: "hidden" }}>
                {n.biomarkersToWatch.map((b, i) => (
                  <div key={i} style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1.1fr", gap: 8, padding: "8px 12px", alignItems: "center", borderBottom: "1px solid var(--hair)", background: i % 2 === 0 ? "var(--surface-2)" : "var(--surface)" }}>
                    <div>
                      <div style={{ fontSize: 13, color: "var(--ink)" }}>{b.name}</div>
                      <div style={{ fontSize: 11, color: "var(--ink-3)" }}>{b.why}</div>
                    </div>
                    <div style={{ fontSize: 12.5, textAlign: "right", fontFamily: "var(--num-font)", color: b.currentValue ? "var(--ink-2)" : "var(--ink-4)" }}>
                      {b.currentValue ?? "not tested"}
                      {b.currentStatus && <div style={{ fontSize: 10, color: "var(--ink-3)" }}>{b.currentStatus}</div>}
                    </div>
                    <div style={{ fontSize: 11, textAlign: "right", color: "var(--ink-3)" }}>{WHEN_LABEL[b.when] ?? b.when}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          {(d?.staleness.length ?? 0) > 0 && (
            <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--ink-3)", lineHeight: 1.55 }}>
              {d!.staleness.slice(0, 4).map((s, i) => <div key={i}>{s.note}</div>)}
            </div>
          )}

          {n && n.symptomWatchList.length > 0 && (
            <>
              <SectionH>Symptoms that would matter</SectionH>
              {n.symptomWatchList.map((s, i) => (
                <div key={i} style={{ marginBottom: 8, fontSize: 12.5, lineHeight: 1.5 }}>
                  <span className={`status-pill ${URGENCY_PILL[s.urgency] ?? "status-optimal"}`} style={{ marginRight: 8 }}>{s.urgency}</span>
                  <strong>{s.symptom}</strong> — <span style={{ color: "var(--ink-3)" }}>{s.why}</span>
                </div>
              ))}
            </>
          )}

          {n && n.alternatives.length > 0 && (
            <>
              <SectionH>Options to ask your doctor about</SectionH>
              {n.alternatives.map((a, i) => (
                <div key={i} style={{ marginBottom: 10, fontSize: 12.5, lineHeight: 1.55 }}>
                  <strong>{a.name}</strong> <span className="label" style={{ fontSize: 10 }}>{a.type} · {a.evidence}</span>
                  <div style={{ color: "var(--ink-2)", marginTop: 2 }}>{a.why}</div>
                  <Sources sources={a.sources} />
                </div>
              ))}
            </>
          )}

          {n && n.questionsForDoctor.length > 0 && (
            <>
              <SectionH>Questions for your doctor</SectionH>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.7 }}>
                {n.questionsForDoctor.map((q, i) => <li key={i}>{q}</li>)}
              </ul>
            </>
          )}

          <p className="cp-note" style={{ marginTop: 20 }}>
            Advisory — not a diagnosis or a prescription. Discuss with your doctor before starting.
          </p>

          <div style={{ display: "flex", gap: 8, marginTop: 24, flexWrap: "wrap" }}>
            <button className="pill-btn ghost" style={{ color: "var(--c-atrisk)" }}
              onClick={() => { if (window.confirm("Discard this check? The research is deleted.")) onDiscard(); }}>
              Discard
            </button>
            <button className="pill-btn" style={{ marginLeft: "auto" }} onClick={onAddToRecord}>Add to record</button>
            {x.status === "explored"
              ? <button className="pill-btn ghost" onClick={onSaveCheck}>Save this check</button>
              : <button className="pill-btn ghost" onClick={onClose}>Close</button>}
          </div>
        </div>
      </aside>
    </>
  );
}
