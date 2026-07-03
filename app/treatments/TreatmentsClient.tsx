"use client";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import Link from "next/link";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import { BiomarkerChipView } from "@/components/ui/BiomarkerChip";
import { LinkEditor } from "@/components/ui/LinkEditor";
import { ObservationLogEditor } from "@/components/ui/ObservationLog";
import { OutcomesSection } from "@/components/ui/OutcomesSection";
import { Accordion } from "@/components/ui/Accordion";
import { VaxDrawer, AddDoseModal, statusPill, DoseTrack } from "@/components/ui/VaxDrawer";
import { hasAttention, AttentionPill, InteractionBanners, CatalogProfile, hasCatalogProfile } from "@/components/ui/InteractionFlags";
import { useDrawerUrl } from "@/lib/useDrawerUrl";
import { useVaccineData } from "@/hooks/useVaccineData";
import type { UserProfile } from "@/lib/db";
import type { Vaccine } from "@/lib/vaccineTypes";
import type { VaxStatusResult, ContraFlag } from "@/lib/vaccineEngine";
import {
  TREATMENT_CATEGORIES, ADDABLE_TYPES, TREATMENT_STATUSES,
  deriveDisplay, statusLabel, openPause,
  type TreatmentView, type TreatmentType, type TreatmentStatus,
  type TreatmentGroup,
} from "@/lib/treatmentTypes";

type VaxStateFilter = "all" | "overdue" | "due" | "complete" | "na";

interface DosageInsight {
  alert_level: "ok" | "info" | "caution" | "warning";
  summary: string;
  explanation: string;
  absorption_note: string | null;
  form_note: string | null;
  factors_considered: string[];
  generated_at: string;
  dose_snapshot: string;
  schedule_snapshot: string;
}

interface LibraryEntry {
  id: string;
  compound: string;
  rda_display: string | null;
  ul_display: string | null;
  ul_mg: number | null;
  absorption_window_mg: number | null;
  forms: string;
  form_recommendation: string | null;
  use_cases: string;
  intake_guidance: string;
  synergies: string;
  antagonists: string;
  contraindications: string;
  brand_alerts: string;
  enrichment_reviewed: number;
}

interface MatchedRda {
  rda_mg: number | null;
  ul_mg: number | null;
  gender: string;
  age_min: number | null;
  age_max: number | null;
  phase: string | null;
}

type Opt = { id: string; label: string };

interface ApiResponse {
  treatments: TreatmentView[];
  stacks: TreatmentGroup[];
}

function fmtDate(d: string | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}
function todayISO(): string { return new Date().toISOString().slice(0, 10); }

function pillClassFor(t: TreatmentView): string {
  const d = deriveDisplay(t);
  return d.label === "Active" ? "tx-active" : d.toneClass;
}
// Top-right "⋯" actions dropdown for a group.
function ActionMenu({ items }: { items: { label: string; onClick: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);
  return (
    <div className="tx-menu-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="tx-collapse" aria-label="Group actions" aria-haspopup="menu" onClick={() => setOpen(o => !o)}>⋯</button>
      {open && (
        <div className="tx-menu" role="menu">
          {items.map((it, i) => (
            <button key={i} role="menuitem" className={`tx-menu-item${it.danger ? " danger" : ""}`}
              onClick={() => { setOpen(false); it.onClick(); }}>{it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── A treatment row (compact list layout — handoff TxCompactRow) ────────────────
function TxRow({ t, onOpen }: { t: TreatmentView; onOpen: () => void }) {
  const d = deriveDisplay(t);
  const freq = [t.schedule, t.indication].filter(Boolean).join(" · ");
  const chips = (t.links ?? []).filter(l => l.chip);
  const attention = hasAttention(t.flags);
  const insightLevel = t.type === "supplement" ? (t.attributes?.dosage_insight as DosageInsight | undefined)?.alert_level : undefined;
  const showInsightDot = insightLevel === "caution" || insightLevel === "warning";
  return (
    <div className="tx-compact-row" onClick={onOpen} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}>
      <span className="tx-compact-name">
        <span className="tx-ico"><TreatmentIcon type={t.type} size={16} /></span>
        {attention && <span className="tx-bang" title="Needs attention">!</span>}
        {showInsightDot && !attention && (
          <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: "50%", background: insightLevel === "warning" ? "var(--c-atrisk)" : "var(--c-borderline)", marginRight: 4, flexShrink: 0 }} title={`Dosage insight: ${insightLevel}`} />
        )}
        {t.label}{t.dose && <span className="tx-dose">{t.dose}</span>}
      </span>
      <span className="tx-compact-meta">
        {freq && <span className="tx-compact-freq">{freq}</span>}
        {chips.length > 0 && <span className="tx-chips">{chips.map(l => <BiomarkerChipView key={l.id} chip={l.chip!} />)}</span>}
      </span>
      {attention ? <AttentionPill /> : <span className={`status-pill ${pillClassFor(t)}`}>{d.label}</span>}
    </div>
  );
}

// ── Category sub-header (icon · UPPERCASE · count · rule) ──────────────────────
function CategorySub({ iconType, label, count }: { iconType: string; label: string; count: number }) {
  return (
    <div className="tx-subhead">
      <span className="tx-ico"><TreatmentIcon type={iconType} size={14} /></span>
      {label}<span className="tx-subhead-count">{count}</span>
      <span className="tx-subhead-rule" />
    </div>
  );
}

// ── A vaccine row (compact list layout, schedule-status pill) ───────────────────
function VaxRow({ vaccine, status, flags, onOpen }: { vaccine: Vaccine; status: VaxStatusResult; flags: ContraFlag[]; onOpen: () => void }) {
  // Only a `block` contraindication (e.g. live vaccine + pregnancy/immunosuppression)
  // raises the "!" — `encourage` guidance is positive and stays in the drawer.
  const blocked = flags.some(f => f.vaccine.id === vaccine.id && f.severity === "block");
  return (
    <div className="tx-compact-row" onClick={onOpen} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}>
      <span className="tx-compact-name">
        <span className="tx-ico"><TreatmentIcon type="vaccine" size={16} /></span>
        {blocked && <span className="tx-bang" title="Contraindicated for your health profile">!</span>}
        {vaccine.name}{vaccine.abbr && <span className="tx-dose">{vaccine.abbr}</span>}
      </span>
      <span className="tx-compact-meta">
        {status.detail && <span className="tx-compact-freq">{status.detail}</span>}
        <DoseTrack given={status.given} required={status.required} />
      </span>
      {statusPill(status)}
    </div>
  );
}

// ── Immunizations category (vaccines re-surfaced inline in the Treatments list) ─
function ImmunizationsCategory({ vax, filter, setFilter, onOpen }: {
  vax: ReturnType<typeof useVaccineData>;
  filter: VaxStateFilter; setFilter: (f: VaxStateFilter) => void;
  onOpen: (id: string) => void;
}) {
  const filtered = vax.vaccines.filter(v => filter === "all" || vax.statuses.get(v.id)?.state === filter);
  return (
    <div>
      <CategorySub iconType="vaccine" label="Immunizations" count={vax.vaccines.length} />
      <div className="tx-vax-filters">
        {vax.guideline && <span className="vax-guideline-tag">{vax.guideline.name}</span>}
        {(["all", "overdue", "due", "complete", "na"] as VaxStateFilter[]).map(f => (
          <button key={f} className={`pill-btn sm${filter === f ? "" : " ghost"}`} onClick={() => setFilter(f)}>
            {f === "all" ? `All (${vax.vaccines.length})`
              : f === "overdue" ? `Overdue (${vax.counts.overdue})`
              : f === "due" ? `Due (${vax.counts.due})`
              : f === "complete" ? `Up to date (${vax.counts.complete})`
              : "N/A"}
          </button>
        ))}
        <Link href="/treatments/immunizations/upload" className="pill-btn sm ghost" style={{ marginLeft: "auto" }}>Upload record</Link>
      </div>
      <div className="tx-compact">
        {filtered.map(v => {
          const res = vax.statuses.get(v.id) ?? { state: "na" as const, label: "N/A", detail: "", given: 0, required: null, lastDate: null, nextDue: null };
          return <VaxRow key={v.id} vaccine={v} status={res} flags={vax.flags} onOpen={() => onOpen(v.id)} />;
        })}
      </div>
    </div>
  );
}

// ── Reusable labelled field ───────────────────────────────────────────────────
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="vax-field"><span className="label">{label}</span>{children}</label>;
}
function StackSelect({ value, stacks, onChange }: { value: string; stacks: TreatmentGroup[]; onChange: (v: string) => void }) {
  return (
    <select className="vax-input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">— None —</option>
      {stacks.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
    </select>
  );
}

// Group-member ordering: active rows first (paused/planned above past), then by
// treatment type — procedure → injection → medication → supplement → therapy —
// then alphabetically by name (matches the Active-list default sort).
const MEMBER_TYPE_PRIORITY: Record<TreatmentType, number> = {
  procedure: 0, injection: 1, medication: 2, supplement: 3, physio: 4, vaccine: 5,
};
function memberStatusRank(t: TreatmentView): number {
  const d = deriveDisplay(t);
  return d.label === "Active" ? 0 : d.current ? 1 : 2;
}
function compareGroupMembers(a: TreatmentView, b: TreatmentView): number {
  return (memberStatusRank(a) - memberStatusRank(b))
    || ((MEMBER_TYPE_PRIORITY[a.type] ?? 99) - (MEMBER_TYPE_PRIORITY[b.type] ?? 99))
    || a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true });
}

// ── Group card ────────────────────────────────────────────────────────────────
function GroupCard({ stack, members, collapsedDefault, onOpen, onEdit, onEnd, onDelete, onAddTo }: {
  stack: TreatmentGroup; members: TreatmentView[]; collapsedDefault: boolean;
  onOpen: (t: TreatmentView) => void; onEdit: () => void; onEnd: () => void; onDelete: () => void; onAddTo: () => void;
}) {
  const [open, setOpen] = useState(!collapsedDefault);
  const sortedMembers = useMemo(() => [...members].sort(compareGroupMembers), [members]);
  const anyActive = members.some(m => deriveDisplay(m).current);
  const since = members.map(m => m.start_date).filter(Boolean).sort()[0] ?? null;
  const actions: { label: string; onClick: () => void; danger?: boolean }[] = [
    { label: "Add treatment", onClick: onAddTo },
    { label: "Edit group", onClick: onEdit },
    ...(anyActive ? [{ label: "End group", onClick: onEnd }] : []),
    { label: "Delete group", onClick: onDelete, danger: true },
  ];
  return (
    <div className="tx-group">
      <div className="tx-group-head">
        <div className="tx-badge">{members.length}</div>
        <div style={{ minWidth: 0 }}>
          <div className="tx-eyebrow">Group</div>
          <div className="tx-group-title">{stack.label}<span className={`status-pill ${anyActive ? "tx-active" : "status-na"}`}>{anyActive ? "Active" : "Ended"}</span></div>
          <div className="tx-group-meta">{since ? `Since ${fmtDate(since)} · ` : ""}{members.length} treatment{members.length !== 1 ? "s" : ""}</div>
          {stack.notes && <div className="tx-group-desc">{stack.notes}</div>}
        </div>
        <div className="tx-group-right">
          <div className="tx-avatars">{sortedMembers.slice(0, 4).map(m => <span key={m.id} className="tx-avatar"><TreatmentIcon type={m.type} size={13} /></span>)}</div>
          <ActionMenu items={actions} />
          <button className="tx-collapse" onClick={() => setOpen(o => !o)} aria-label={open ? "Collapse" : "Expand"}>{open ? "−" : "+"}</button>
        </div>
      </div>
      {open && (
        members.length > 0 ? (
          <div className="tx-group-body"><div className="tx-compact">{sortedMembers.map(t => <TxRow key={t.id} t={t} onOpen={() => onOpen(t)} />)}</div></div>
        ) : (
          <div className="tx-group-desc" style={{ padding: "0 20px 16px" }}>No treatments yet — use the ⋯ menu or pick this group when adding a treatment.</div>
        )
      )}
    </div>
  );
}

// ── Nutrition Info section (supplement drawer) ───────────────────────────────

type InsightResult =
  | { type: "insight"; data: DosageInsight }
  | { type: "rx" }
  | { type: "pending" }
  | { type: "no_lm" }
  | { type: "error"; message: string };

const INSIGHT_COLORS: Record<DosageInsight["alert_level"], string> = {
  ok: "var(--c-optimal)",
  info: "var(--c-borderline)",
  caution: "var(--c-borderline)",
  warning: "var(--c-atrisk)",
};
const INSIGHT_BG: Record<DosageInsight["alert_level"], string> = {
  ok: "var(--c-optimal-soft)",
  info: "var(--c-borderline-soft)",
  caution: "var(--c-borderline-soft)",
  warning: "var(--c-atrisk-soft)",
};

function NutritionInfoSection({ treatmentId, catalogId, initialInsight }: {
  treatmentId: string;
  catalogId: string | null;
  initialInsight?: DosageInsight;
}) {
  const [lib, setLib] = useState<LibraryEntry | null>(null);
  const [matchedRda, setMatchedRda] = useState<MatchedRda | null>(null);
  const [libLoading, setLibLoading] = useState(!!catalogId);
  const [insight, setInsight] = useState<InsightResult | null>(initialInsight ? { type: "insight", data: initialInsight } : null);
  const [insightLoading, setInsightLoading] = useState(!initialInsight);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(false);

  const parseArr = <T,>(v: string | T[]): T[] => {
    if (Array.isArray(v)) return v;
    try { const p = JSON.parse(v as string); return Array.isArray(p) ? p : []; } catch { return []; }
  };

  useEffect(() => {
    if (catalogId) {
      fetch(`/api/supplement-library?catalogId=${encodeURIComponent(catalogId)}`)
        .then(r => r.json())
        .then(j => { setLib(j.entry ?? null); setMatchedRda(j.matched_rda ?? null); setLibLoading(false); })
        .catch(() => setLibLoading(false));
    }
    fetch(`/api/treatments/${treatmentId}/dosage-insight`)
      .then(r => r.json())
      .then((j: InsightResult) => {
        setInsight(j);
        setInsightLoading(false);
        if (j.type === "insight" && (j.data.alert_level === "caution" || j.data.alert_level === "warning")) {
          setOpen(true);
        }
      })
      .catch(() => setInsightLoading(false));
  }, [treatmentId, catalogId]);

  async function refresh() {
    setRefreshing(true);
    const j = await fetch(`/api/treatments/${treatmentId}/dosage-insight`, { method: "POST" }).then(r => r.json()) as InsightResult;
    setInsight(j);
    setRefreshing(false);
  }

  const useCases = lib ? parseArr<{ label: string; evidence: string }>(lib.use_cases) : [];
  const intakeRules = lib ? parseArr<{ rule: string; reason?: string }>(lib.intake_guidance) : [];
  const synergies = lib ? parseArr<{ compound: string; benefit?: string }>(lib.synergies) : [];
  const antagonists = lib ? parseArr<{ compound: string; effect?: string }>(lib.antagonists) : [];
  const brandAlerts = lib ? parseArr<{ brand: string; date?: string; type: string; note: string }>(lib.brand_alerts) : [];
  const hasBrandAlerts = brandAlerts.length > 0;

  if (libLoading && insightLoading) {
    return (
      <div style={{ marginTop: 16, padding: "12px 0", color: "var(--ink-3)", fontSize: 13 }}>
        Loading nutrition info…
      </div>
    );
  }

  const hasLib = !!lib;
  const hasInsight = insight?.type === "insight";

  if (!hasLib && !hasInsight) return null;

  return (
    <div style={{ marginTop: 16 }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{ display: "flex", width: "100%", justifyContent: "space-between", alignItems: "center", background: "var(--surface)", border: "1px solid var(--hair)", borderRadius: 10, padding: "10px 14px", cursor: "pointer" }}
      >
        <span style={{ fontWeight: 600, fontSize: 14 }}>
          Nutrition Info
          {hasBrandAlerts && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: "var(--c-borderline)", background: "var(--c-borderline-soft)", padding: "2px 7px", borderRadius: 999 }}>⚠ brand alert</span>}
        </span>
        <span style={{ color: "var(--ink-3)" }}>{open ? "−" : "+"}</span>
      </button>

      {open && (
        <div style={{ border: "1px solid var(--hair)", borderTop: "none", borderRadius: "0 0 10px 10px", padding: "16px 16px 14px", background: "var(--surface-2)" }}>
          {/* Use cases */}
          {useCases.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 8 }}>For this supplement</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {useCases.map((u, i) => (
                  <span key={i} style={{ fontSize: 12, padding: "3px 10px", borderRadius: 999, background: "var(--c-optimal-soft)", color: "var(--c-optimal)", fontWeight: 500 }}>
                    {u.label}
                    {u.evidence && <span style={{ marginLeft: 5, fontSize: 10, opacity: 0.7 }}>{u.evidence}</span>}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Dosage reference */}
          {(matchedRda || lib?.rda_display || lib?.ul_display) && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 6 }}>Your dosage reference</div>
              {matchedRda ? (
                <div style={{ display: "flex", gap: 16 }}>
                  {matchedRda.rda_mg != null && (
                    <div>
                      <span style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)" }}>RDA</span>
                      <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)", fontFamily: "'JetBrains Mono', monospace" }}>{matchedRda.rda_mg} mg</div>
                    </div>
                  )}
                  {(matchedRda.ul_mg ?? lib?.ul_mg) != null && (
                    <div>
                      <span style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--ink-3)" }}>Upper Limit</span>
                      <div style={{ fontSize: 15, fontWeight: 600, color: "var(--c-atrisk)", fontFamily: "'JetBrains Mono', monospace" }}>{matchedRda.ul_mg ?? lib!.ul_mg} mg</div>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {lib?.rda_display && <div style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 2 }}><strong>RDA:</strong> {lib.rda_display}</div>}
                  {lib?.ul_display && <div style={{ fontSize: 13, color: "var(--ink-2)" }}><strong>Upper limit:</strong> {lib.ul_display}</div>}
                </>
              )}
            </div>
          )}

          {/* Intake guidance */}
          {intakeRules.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 6 }}>Intake guidance</div>
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {intakeRules.map((r, i) => (
                  <li key={i} style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 4 }}>
                    {r.rule}{r.reason && <span style={{ color: "var(--ink-3)", fontStyle: "italic" }}> — {r.reason}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Synergies & antagonists */}
          {(synergies.length > 0 || antagonists.length > 0) && (
            <div style={{ marginBottom: 14, display: "flex", gap: 16 }}>
              {synergies.length > 0 && (
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--c-optimal)", fontWeight: 500, marginBottom: 5 }}>Helps with</div>
                  {synergies.slice(0, 4).map((s, i) => (
                    <div key={i} style={{ fontSize: 12, color: "var(--ink-2)", marginBottom: 3 }}>• {s.compound}{s.benefit && <span style={{ color: "var(--ink-3)" }}> — {s.benefit}</span>}</div>
                  ))}
                </div>
              )}
              {antagonists.length > 0 && (
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--c-atrisk)", fontWeight: 500, marginBottom: 5 }}>Competes with</div>
                  {antagonists.slice(0, 4).map((a, i) => (
                    <div key={i} style={{ fontSize: 12, color: "var(--ink-2)", marginBottom: 3 }}>• {a.compound}{a.effect && <span style={{ color: "var(--ink-3)" }}> — {a.effect}</span>}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Brand alerts */}
          {hasBrandAlerts && (
            <div style={{ marginBottom: 14, padding: "10px 12px", background: "var(--c-borderline-soft)", borderRadius: 8, border: "1px solid var(--c-borderline)" }}>
              <div style={{ fontWeight: 600, fontSize: 13, color: "var(--c-borderline)", marginBottom: 6 }}>⚠ Brand alert{brandAlerts.length > 1 ? "s" : ""}</div>
              {brandAlerts.map((a, i) => (
                <div key={i} style={{ fontSize: 12, color: "var(--ink-2)", marginBottom: 4 }}>
                  <strong>{a.brand}</strong>{a.type && ` (${a.type})`}{a.date && ` · ${a.date}`}: {a.note}
                </div>
              ))}
            </div>
          )}

          {/* Dosage insight */}
          {insightLoading && <div style={{ fontSize: 12, color: "var(--ink-3)", marginBottom: 8 }}>Generating dosage insight…</div>}
          {insight?.type === "pending" && <div style={{ fontSize: 12, color: "var(--ink-3)", marginBottom: 8 }}>Library entry pending review — dosage insight available once approved.</div>}
          {insight?.type === "no_lm" && <div style={{ fontSize: 12, color: "var(--ink-3)", marginBottom: 8 }}>No AI provider configured — dosage insight unavailable.</div>}
          {insight?.type === "rx" && <div style={{ fontSize: 12, color: "var(--ink-3)", marginBottom: 8 }}>Dosage is prescribed — discuss changes with your doctor.</div>}
          {insight?.type === "insight" && (() => {
            const d = insight.data;
            return (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 8 }}>Dosage insight</div>
                <div style={{ padding: "10px 12px", borderRadius: 8, background: INSIGHT_BG[d.alert_level], border: `1px solid ${INSIGHT_COLORS[d.alert_level]}`, marginBottom: 10 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, color: INSIGHT_COLORS[d.alert_level], marginBottom: 4 }}>{d.summary}</div>
                  <div style={{ fontSize: 12, color: "var(--ink-2)", lineHeight: 1.5 }}>{d.explanation}</div>
                  {d.absorption_note && (
                    <div style={{ marginTop: 8, fontSize: 12, color: "var(--ink-3)", fontStyle: "italic" }}>Absorption: {d.absorption_note}</div>
                  )}
                  {d.form_note && (
                    <div style={{ marginTop: 4, fontSize: 12, color: "var(--ink-3)", fontStyle: "italic" }}>Form: {d.form_note}</div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <button onClick={refresh} disabled={refreshing} style={{ fontSize: 12, padding: "5px 12px", border: "1px solid var(--hair)", borderRadius: 999, background: "var(--surface)", cursor: "pointer", color: "var(--ink-2)" }}>
                    {refreshing ? "Refreshing…" : "Refresh insight"}
                  </button>
                  <span style={{ fontSize: 11, color: "var(--ink-4)" }}>Updated {new Date(d.generated_at).toLocaleDateString()}</span>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

interface FormState {
  type: TreatmentType; name: string; class: string; status: TreatmentStatus;
  dose: string; schedule: string; start_date: string; end_date: string;
  provider: string; indication: string; notes: string; group_id: string;
  product_url: string;
}
const EMPTY_FORM: FormState = {
  type: "medication", name: "", class: "", status: "active",
  dose: "", schedule: "", start_date: todayISO(), end_date: "",
  provider: "", indication: "", notes: "", group_id: "",
  product_url: "",
};

// ── Add treatment modal ───────────────────────────────────────────────────────
function AddTreatmentModal({ stacks, defaultGroupId, onAdd, onClose }: {
  stacks: TreatmentGroup[]; defaultGroupId?: string; onAdd: (f: FormState, importedAttrs?: Record<string, unknown>) => void; onClose: () => void;
}) {
  const [f, setF] = useState<FormState>({ ...EMPTY_FORM, group_id: defaultGroupId ?? "" });
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF(prev => ({ ...prev, [k]: v }));
  const canSave = f.name.trim().length > 0;
  const [importStatus, setImportStatus] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [importError, setImportError] = useState("");
  const [importedAttrs, setImportedAttrs] = useState<Record<string, unknown> | undefined>(undefined);
  const urlDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function tryImport(url: string) {
    if (!url.trim() || f.type !== "supplement") return;
    setImportStatus("loading");
    setImportError("");
    try {
      const r = await fetch("/api/treatments/import-product-url", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: url.trim() }),
      });
      const j = await r.json();
      if (!r.ok || j.error) { setImportStatus("error"); setImportError(j.error ?? "Import failed"); return; }
      const d = j.data;
      setImportStatus("ok");
      setImportedAttrs({ source_product_url: url.trim(), brand: d.brand, product_name: d.product_name, supplement_facts: d.supplement_facts });
      setF(prev => ({
        ...prev,
        name: d.suggested_label || prev.name,
        dose: d.suggested_dose || prev.dose,
      }));
    } catch { setImportStatus("error"); setImportError("Network error"); }
  }

  function onUrlChange(url: string) {
    set("product_url", url);
    if (urlDebounce.current) clearTimeout(urlDebounce.current);
    if (url.trim().startsWith("http")) {
      urlDebounce.current = setTimeout(() => tryImport(url), 800);
    }
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="vax-modal">
        <div className="vax-modal-head">
          <h3 className="display" style={{ fontSize: 26, margin: 0 }}>Add a treatment</h3>
          <button className="drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="vax-modal-body">
          <div className="vax-form-grid">
            <Field label="Type">
              <select className="vax-input" value={f.type} onChange={(e) => set("type", e.target.value as TreatmentType)}>
                {ADDABLE_TYPES.map(t => <option key={t.type} value={t.type}>{t.label}</option>)}
              </select>
            </Field>
            {f.type === "supplement" && (
              <Field label="Product URL (optional — auto-fills from iHerb, Amazon, etc.)">
                <input
                  className="vax-input"
                  placeholder="https://sg.iherb.com/pr/…"
                  value={f.product_url}
                  onChange={(e) => onUrlChange(e.target.value)}
                />
                {importStatus === "loading" && <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>Importing product info…</div>}
                {importStatus === "ok" && <div style={{ fontSize: 11, color: "var(--c-optimal)", marginTop: 4 }}>✓ Imported — review the fields below</div>}
                {importStatus === "error" && <div style={{ fontSize: 11, color: "var(--c-atrisk)", marginTop: 4 }}>{importError} — fill manually</div>}
              </Field>
            )}
            <Field label="Name">
              <input className="vax-input" placeholder="e.g. Atorvastatin" value={f.name} onChange={(e) => set("name", e.target.value)} autoFocus />
            </Field>
            <Field label="Class (optional)">
              <input className="vax-input" placeholder="e.g. statin" value={f.class} onChange={(e) => set("class", e.target.value)} />
            </Field>
            <Field label="Status">
              <select className="vax-input" value={f.status} onChange={(e) => set("status", e.target.value as TreatmentStatus)}>
                {TREATMENT_STATUSES.map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}
              </select>
            </Field>
            <Field label="Dose"><input className="vax-input" placeholder="e.g. 20mg" value={f.dose} onChange={(e) => set("dose", e.target.value)} /></Field>
            <Field label="Frequency"><input className="vax-input" placeholder="e.g. daily" value={f.schedule} onChange={(e) => set("schedule", e.target.value)} /></Field>
            <Field label="Start date"><input type="date" className="vax-input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="End date"><input type="date" className="vax-input" value={f.end_date} onChange={(e) => set("end_date", e.target.value)} /></Field>
            <Field label="Provider"><input className="vax-input" placeholder="Clinic / doctor" value={f.provider} onChange={(e) => set("provider", e.target.value)} /></Field>
            <Field label="For (indication)"><input className="vax-input" placeholder="e.g. high LDL" value={f.indication} onChange={(e) => set("indication", e.target.value)} /></Field>
            <Field label="Group (optional)"><StackSelect value={f.group_id} stacks={stacks} onChange={(v) => set("group_id", v)} /></Field>
          </div>
          <div style={{ marginTop: 16 }}>
            <Field label="Notes"><textarea className="vax-input" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
          </div>
          <div className="vax-modal-foot">
            <button className="pill-btn ghost" onClick={onClose}>Cancel</button>
            <button className="pill-btn" disabled={!canSave} style={{ opacity: canSave ? 1 : 0.5 }} onClick={() => onAdd(f, importedAttrs)}>Add treatment</button>
          </div>
        </div>
      </div>
    </>
  );
}

// ── Create / edit a group ─────────────────────────────────────────────────────
function StackModal({ initial, onSave, onClose }: {
  initial: TreatmentGroup | null; onSave: (v: { label: string; notes: string | null }) => void; onClose: () => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const canSave = label.trim().length > 0;
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="vax-modal">
        <div className="vax-modal-head">
          <h3 className="display" style={{ fontSize: 26, margin: 0 }}>{initial ? "Edit group" : "New group"}</h3>
          <button className="drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="vax-modal-body">
          <div className="vax-form-grid">
            <Field label="Name"><input className="vax-input" placeholder="e.g. Prenatal Support" value={label} onChange={(e) => setLabel(e.target.value)} autoFocus /></Field>
            <Field label="Notes (optional)"><input className="vax-input" value={notes ?? ""} onChange={(e) => setNotes(e.target.value)} /></Field>
          </div>
          <div className="vax-modal-foot">
            <button className="pill-btn ghost" onClick={onClose}>Cancel</button>
            <button className="pill-btn" disabled={!canSave} style={{ opacity: canSave ? 1 : 0.5 }}
              onClick={() => onSave({ label: label.trim(), notes: notes || null })}>{initial ? "Save" : "Create group"}</button>
          </div>
        </div>
      </div>
    </>
  );
}

// ── Editable detail drawer ────────────────────────────────────────────────────
function TreatmentDrawer({ t, stacks, bioOpts, chapOpts, onClose, onSave, onDelete, onEnd, onChanged }: {
  t: TreatmentView; stacks: TreatmentGroup[]; bioOpts: Opt[]; chapOpts: Opt[];
  onClose: () => void; onSave: (patch: Record<string, unknown>) => void | Promise<void>; onDelete: () => void; onEnd: () => void; onChanged: () => void;
}) {
  const [f, setF] = useState({
    label: t.label, status: t.status, dose: t.dose ?? "", schedule: t.schedule ?? "",
    start_date: t.start_date ?? "", end_date: t.end_date ?? "",
    provider: t.provider ?? "", indication: t.indication ?? "", notes: t.notes ?? "",
    group_id: t.group_id ?? "",
    product_url: (t.attributes?.source_product_url as string | undefined) ?? "",
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF(prev => ({ ...prev, [k]: v }));
  const d = deriveDisplay(t);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const supplementFacts = t.type === "supplement"
    ? (t.attributes?.supplement_facts as Array<{ nutrient: string; form: string | null; amount_per_serving: number; unit: string; elemental_mg: number | null }> | undefined)
    : undefined;
  const importedBrand = t.type === "supplement" ? (t.attributes?.brand as string | undefined) : undefined;
  const doSave = async () => {
    setSaved("saving");
    const patch: Record<string, unknown> = { ...f, label: f.label.trim() || t.label, group_id: f.group_id || null };
    if (t.type === "supplement") {
      patch.attributes = { source_product_url: f.product_url.trim() || null };
    }
    await onSave(patch);
    setSaved("saved"); setTimeout(() => setSaved("idle"), 1600);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" style={{ width: 460 }}>
        <div className="drawer-head">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span className="tx-ico" style={{ color: "var(--ink-2)" }}><TreatmentIcon type={t.type} size={18} /></span>
            <span className="vax-type-tag">{t.type}</span>
            <span className={`status-pill ${pillClassFor(t)}`}>{d.label}</span>
          </div>
          <button className="drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="drawer-content" style={{ padding: "24px 28px" }}>
          {/* Editable name — saved with the rest of the form via "Save changes". */}
          <input className="drawer-title-input" style={{ margin: "0 0 4px" }} aria-label="Name"
            value={f.label} onChange={(e) => set("label", e.target.value)} />
          {t.class && <div className="label" style={{ marginBottom: 10 }}>{t.class}</div>}
          <InteractionBanners flags={t.flags} selfType="treatment_record" selfId={t.id} />
          {t.dose && <div className="tx-drawer-dose"><span className="val">{t.dose}</span>{t.schedule && <span className="sched">{t.schedule}</span>}</div>}
          <div className="vax-form-grid">
            <Field label="Status">
              <select className="vax-input" value={f.status} onChange={(e) => set("status", e.target.value as TreatmentStatus)}>
                {TREATMENT_STATUSES.map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}
              </select>
            </Field>
            <Field label="Group"><StackSelect value={f.group_id} stacks={stacks} onChange={(v) => set("group_id", v)} /></Field>
            <Field label="Dose"><input className="vax-input" value={f.dose} onChange={(e) => set("dose", e.target.value)} /></Field>
            <Field label="Frequency"><input className="vax-input" value={f.schedule} onChange={(e) => set("schedule", e.target.value)} /></Field>
            <Field label="For (indication)"><input className="vax-input" value={f.indication} onChange={(e) => set("indication", e.target.value)} /></Field>
            <Field label="Provider"><input className="vax-input" value={f.provider} onChange={(e) => set("provider", e.target.value)} /></Field>
            <Field label="Start date"><input type="date" className="vax-input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="End date"><input type="date" className="vax-input" value={f.end_date} onChange={(e) => set("end_date", e.target.value)} /></Field>
          </div>
          {/* Read-only: the open pause window (server-maintained on the Active↔Paused toggle). */}
          {t.status === "paused" && openPause(t.attributes) && (
            <div className="label" style={{ marginTop: 8 }}>Paused since {fmtDate(openPause(t.attributes)!.from)}</div>
          )}
          <div style={{ marginTop: 16 }}>
            <Field label="Notes"><textarea className="vax-input" rows={3} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
          </div>
          {t.type === "supplement" && (
            <div style={{ marginTop: 16 }}>
              <Field label="Product URL">
                <input
                  className="vax-input"
                  placeholder="https://sg.iherb.com/pr/…"
                  value={f.product_url}
                  onChange={(e) => set("product_url", e.target.value)}
                />
                {f.product_url && (
                  <div style={{ marginTop: 4 }}>
                    <a href={f.product_url} target="_blank" rel="noopener noreferrer"
                      style={{ fontSize: 11, color: "var(--c-optimal)", textDecoration: "none" }}>
                      Open product page ↗
                    </a>
                  </div>
                )}
              </Field>
              {supplementFacts && supplementFacts.length > 0 && (
                <div style={{ marginTop: 4 }}>
                  <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 8 }}>
                    Supplement Facts{importedBrand && <span style={{ textTransform: "none", marginLeft: 6, fontWeight: 400 }}>— {importedBrand}</span>}
                  </div>
                  <div style={{ border: "1px solid var(--hair)", borderRadius: 8, overflow: "hidden" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", padding: "6px 12px", background: "var(--surface)", fontSize: 10, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, borderBottom: "1px solid var(--hair)" }}>
                      <span>Nutrient</span><span style={{ textAlign: "right" }}>Per serving</span><span style={{ textAlign: "right" }}>Elemental</span>
                    </div>
                    {supplementFacts.map((row, i) => (
                      <div key={i} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", padding: "7px 12px", borderBottom: "1px solid var(--hair)", alignItems: "center", background: i % 2 === 0 ? "var(--surface-2)" : "var(--surface)" }}>
                        <div>
                          <div style={{ fontSize: 13, color: "var(--ink)" }}>{row.nutrient}</div>
                          {row.form && <div style={{ fontSize: 11, color: "var(--ink-3)" }}>{row.form}</div>}
                        </div>
                        <div style={{ fontSize: 13, textAlign: "right", color: "var(--ink-2)" }}>{row.amount_per_serving} {row.unit}</div>
                        <div style={{ fontSize: 13, textAlign: "right", color: row.elemental_mg != null ? "var(--c-optimal)" : "var(--ink-4)" }}>
                          {row.elemental_mg != null ? `${row.elemental_mg} mg` : "—"}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <Accordion title="Linked biomarkers & conditions" defaultOpen>
            <LinkEditor entityType="treatment_record" entityId={t.id} links={t.links ?? []} onChanged={onChanged}
              groups={[
                { key: "bio", label: "Monitored biomarkers", addLabel: "+ Link biomarker", otherType: "biomarker", relation: "monitors", entityIsSource: true, options: bioOpts },
                { key: "chap", label: "Treats / targets", addLabel: "+ Link condition", otherType: "health_chapter", relation: "treats", entityIsSource: true, options: chapOpts },
              ]} />
          </Accordion>
          {(t.outcomes?.length ?? 0) > 0 && (
            <Accordion title="Outcomes" defaultOpen>
              <OutcomesSection outcomes={t.outcomes ?? []} recorded={t.recordedOutcomes ?? []} />
            </Accordion>
          )}
          {hasCatalogProfile(t.catalogProfile) && (
            <Accordion title="Possible side effects & interactions">
              <CatalogProfile profile={t.catalogProfile} />
            </Accordion>
          )}
          {t.type === "supplement" ? (
            <NutritionInfoSection
              treatmentId={t.id}
              catalogId={t.catalog_id}
              initialInsight={t.attributes?.dosage_insight as DosageInsight | undefined}
            />
          ) : t.type === "medication" ? (
            <div style={{ marginTop: 12, fontSize: 12, color: "var(--ink-3)", padding: "8px 12px", background: "var(--surface)", borderRadius: 8 }}>
              Dosage is prescribed — discuss changes with your doctor.
            </div>
          ) : null}
          <ObservationLogEditor subjectType="treatment_record" subjectId={t.id} logs={t.logs ?? []}
            label="Symptoms & side effects" addLabel="+ Log symptom / side effect" defaultKind="side_effect" onChanged={onChanged} />
          <div style={{ display: "flex", gap: 8, marginTop: 24, flexWrap: "wrap" }}>
            <button className="pill-btn" disabled={saved === "saving"} onClick={doSave}>{saved === "saving" ? "Saving…" : saved === "saved" ? "Saved ✓" : "Save changes"}</button>
            {d.current && <button className="pill-btn ghost" onClick={onEnd}>End treatment</button>}
            <button className="pill-btn ghost" style={{ marginLeft: "auto", color: "var(--c-atrisk)" }} onClick={onDelete}>Delete</button>
          </div>
        </div>
      </aside>
    </>
  );
}

// ── Main view ─────────────────────────────────────────────────────────────────
export default function TreatmentsClient({ initialDetailId = null, profile = null }: { initialDetailId?: string | null; profile?: UserProfile | null }) {
  const [data, setData] = useState<ApiResponse>({ treatments: [], stacks: [] });
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [addToStackId, setAddToStackId] = useState<string | undefined>(undefined);
  const { detailId, open: openDetail, close: closeDetail } = useDrawerUrl("/treatments", initialDetailId);
  const [stackModal, setStackModal] = useState<{ open: boolean; edit: TreatmentGroup | null }>({ open: false, edit: null });

  // Immunizations re-surfaced inline (S10c) — vaccines keep their own data model + drawer.
  const vax = useVaccineData(profile);
  const [vaxFilter, setVaxFilter] = useState<VaxStateFilter>("all");
  const [addingDoseFor, setAddingDoseFor] = useState<Vaccine | null>(null);
  // Past treatments collapse behind a toggle (handoff `.tx-history-toggle`), closed by default.
  const [historyOpen, setHistoryOpen] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/treatments");
    setData(await res.json() as ApiResponse);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const [bioOpts, setBioOpts] = useState<Opt[]>([]);
  const [chapOpts, setChapOpts] = useState<Opt[]>([]);
  useEffect(() => {
    fetch("/api/biomarkers").then(r => r.json()).then(j => setBioOpts((j.biomarkers ?? []).map((b: { id: string; name: string }) => ({ id: b.id, label: b.name }))));
    fetch("/api/health-chapters").then(r => r.json()).then(j => setChapOpts((j.chapters ?? []).map((c: { id: string; label: string }) => ({ id: c.id, label: c.label }))));
  }, []);

  const detail = useMemo(() => data.treatments.find(t => t.id === detailId) ?? null, [data.treatments, detailId]);
  // detailId may address a treatment record OR a vaccine — disambiguate by dataset.
  const vaxDetail = useMemo(() => vax.vaccines.find(v => v.id === detailId) ?? null, [vax.vaccines, detailId]);

  // Partition treatments + groups into Active vs Past.
  const { current, past, groupsActive, groupsPast, membersOf } = useMemo(() => {
    const membersOf = (gid: string) => data.treatments.filter(t => t.group_id === gid);
    const ungrouped = data.treatments.filter(t => !t.group_id);
    const current = ungrouped.filter(t => deriveDisplay(t).current);
    const past = ungrouped.filter(t => !deriveDisplay(t).current);
    const groupsActive = data.stacks.filter(s => { const m = membersOf(s.id); return m.length === 0 || m.some(x => deriveDisplay(x).current); });
    const groupsPast = data.stacks.filter(s => { const m = membersOf(s.id); return m.length > 0 && m.every(x => !deriveDisplay(x).current); });
    return { current, past, groupsActive, groupsPast, membersOf };
  }, [data]);

  const activeCount = current.length + groupsActive.reduce((n, s) => n + membersOf(s.id).filter(t => deriveDisplay(t).current).length, 0);
  const lastStarted = data.treatments.map(t => t.start_date).filter(Boolean).sort().at(-1) ?? null;

  const openAdd = (groupId?: string) => { setAddToStackId(groupId); setAdding(true); };

  const addTreatment = async (f: FormState, importedAttrs?: Record<string, unknown>) => {
    const id = await fetch("/api/treatments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: f.type, name: f.name.trim(), class: f.class || null, status: f.status,
        dose: f.dose || null, schedule: f.schedule || null,
        start_date: f.start_date || null, end_date: f.end_date || null,
        provider: f.provider || null, indication: f.indication || null, notes: f.notes || null,
        group_id: f.group_id || null,
      }),
    }).then(r => r.json()).then(j => j.id as string | undefined);
    if (id && importedAttrs && Object.keys(importedAttrs).length > 0) {
      await fetch(`/api/treatments/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attributes: importedAttrs }),
      });
    }
    setAdding(false); await load();
  };
  const patchTreatment = async (id: string, patch: Record<string, unknown>) => {
    await fetch(`/api/treatments/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    await load();
  };
  const deleteTreatment = async (id: string) => {
    await fetch(`/api/treatments/${id}`, { method: "DELETE" }); closeDetail(); await load();
  };
  const saveStack = async (v: { label: string; notes: string | null }) => {
    const edit = stackModal.edit;
    if (edit) await fetch(`/api/treatments/stacks/${edit.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(v) });
    else await fetch("/api/treatments/stacks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(v) });
    setStackModal({ open: false, edit: null }); await load();
  };
  const endStack = async (id: string) => {
    if (!window.confirm("End every active treatment in this group?")) return;
    await fetch(`/api/treatments/stacks/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "end" }) });
    await load();
  };
  const deleteStack = async (id: string) => {
    if (!window.confirm("Delete this group? Its treatments are kept (just ungrouped).")) return;
    await fetch(`/api/treatments/stacks/${id}`, { method: "DELETE" }); await load();
  };

  // Ungrouped treatments of a category, filtered by current/past.
  // Active items default-sort alphabetically by name (case-insensitive, numeric-aware);
  // past keeps chronological (API) order.
  const catItems = (types: TreatmentType[], wantCurrent: boolean) => {
    const items = (wantCurrent ? current : past).filter(t => types.includes(t.type));
    return wantCurrent
      ? [...items].sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true }))
      : items;
  };

  const hasContent = data.treatments.length + data.stacks.length + vax.vaccines.length > 0;

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Treatments</h1>
          <p className="page-sub">Everything you take or have done — medications, supplements, procedures and therapies — with what each is for and how it&apos;s going.</p>
        </div>
        <div className="page-meta hc-page-meta" style={{ textAlign: "right" }}>
          <div className="label">On record</div>
          <div className="num">{data.treatments.length} treatment{data.treatments.length !== 1 ? "s" : ""}</div>
          <div className="hc-page-substat">{lastStarted ? `Last started ${fmtDate(lastStarted)}` : `${activeCount} active`}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, justifyContent: "flex-end" }}>
            <button className="pill-btn ghost" onClick={() => setStackModal({ open: true, edit: null })}>+ New group</button>
            <button className="pill-btn" onClick={() => openAdd()}>+ Add treatment</button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">Loading…</div>
      ) : !hasContent ? (
        <div className="empty-state">
          <p>No treatments yet.</p>
          <button className="pill-btn" onClick={() => openAdd()}>+ Add your first treatment</button>
        </div>
      ) : (
        <>
          {/* ── Active & ongoing ── */}
          {(activeCount > 0 || groupsActive.length > 0 || vax.vaccines.length > 0) && (
            <section className="cat-section">
              <div className="cat-head"><h2>Active &amp; ongoing<span className="tx-section-count">{activeCount}</span></h2></div>
              {groupsActive.map(stack => (
                <GroupCard key={stack.id} stack={stack} members={membersOf(stack.id)} collapsedDefault={false}
                  onOpen={(t) => openDetail(t.id)} onEdit={() => setStackModal({ open: true, edit: stack })}
                  onEnd={() => endStack(stack.id)} onDelete={() => deleteStack(stack.id)} onAddTo={() => openAdd(stack.id)} />
              ))}
              {TREATMENT_CATEGORIES.map(cat => {
                const items = catItems(cat.types, true);
                if (items.length === 0) return null;
                return (
                  <div key={cat.id}>
                    <CategorySub iconType={cat.types[0]} label={cat.label} count={items.length} />
                    <div className="tx-compact">{items.map(t => <TxRow key={t.id} t={t} onOpen={() => openDetail(t.id)} />)}</div>
                  </div>
                );
              })}
              {vax.vaccines.length > 0 && (
                <ImmunizationsCategory vax={vax} filter={vaxFilter} setFilter={setVaxFilter} onOpen={openDetail} />
              )}
            </section>
          )}

          {/* ── Past (collapsible toggle, per handoff) ── */}
          {(past.length > 0 || groupsPast.length > 0) && (() => {
            const pastTotal = past.length + groupsPast.reduce((n, s) => n + membersOf(s.id).length, 0);
            return (
              <section className="cat-section">
                <button className={`tx-history-toggle${historyOpen ? " open" : ""}`} onClick={() => setHistoryOpen(o => !o)} aria-expanded={historyOpen}>
                  <div>
                    <div className="tx-history-title">Past Treatments</div>
                    <div className="tx-history-sub">{pastTotal} completed treatment{pastTotal !== 1 ? "s" : ""}{groupsPast.length > 0 ? ` · ${groupsPast.length} past cycle${groupsPast.length !== 1 ? "s" : ""}` : ""}</div>
                  </div>
                  <span className="tx-history-chev">{historyOpen ? "−" : "+"}</span>
                </button>
                {historyOpen && (
                  <div className="tx-history-panel">
                    {groupsPast.map(stack => (
                      <GroupCard key={stack.id} stack={stack} members={membersOf(stack.id)} collapsedDefault
                        onOpen={(t) => openDetail(t.id)} onEdit={() => setStackModal({ open: true, edit: stack })}
                        onEnd={() => endStack(stack.id)} onDelete={() => deleteStack(stack.id)} onAddTo={() => openAdd(stack.id)} />
                    ))}
                    {TREATMENT_CATEGORIES.map(cat => {
                      const items = catItems(cat.types, false);
                      if (items.length === 0) return null;
                      return (
                        <div key={cat.id}>
                          <CategorySub iconType={cat.types[0]} label={cat.label} count={items.length} />
                          <div className="tx-compact">{items.map(t => <TxRow key={t.id} t={t} onOpen={() => openDetail(t.id)} />)}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })()}
        </>
      )}

      {adding && <AddTreatmentModal stacks={data.stacks} defaultGroupId={addToStackId} onAdd={addTreatment} onClose={() => setAdding(false)} />}
      {stackModal.open && <StackModal initial={stackModal.edit} onSave={saveStack} onClose={() => setStackModal({ open: false, edit: null })} />}
      {detail && (
        <TreatmentDrawer t={detail} stacks={data.stacks} bioOpts={bioOpts} chapOpts={chapOpts} onClose={closeDetail}
          onSave={(patch) => patchTreatment(detail.id, patch)} onDelete={() => deleteTreatment(detail.id)}
          onEnd={() => patchTreatment(detail.id, { status: "completed", end_date: detail.end_date ?? todayISO() })} onChanged={load} />
      )}
      {!detail && vaxDetail && (() => {
        const sched = vax.schedules.find(s => s.vaccine_id === vaxDetail.id && s.guideline_id === vax.guidelineId) ?? null;
        const res = vax.statuses.get(vaxDetail.id);
        if (!res) return null;
        const myDoses = vax.doses
          .filter(d => d.vaccine_id === vaxDetail.id)
          .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
        const links = vax.biomarkerLinks.filter(l => l.vaccine_id === vaxDetail.id);
        const guidance = vax.guidanceMap.get(vaxDetail.id)!;
        return (
          <VaxDrawer
            vaccine={vaxDetail}
            schedule={sched}
            status={res}
            myDoses={myDoses}
            links={links}
            guidance={guidance}
            flags={vax.flags}
            onClose={closeDetail}
            onAddDose={() => { setAddingDoseFor(vaxDetail); closeDetail(); }}
          />
        );
      })()}
      {addingDoseFor && (
        <AddDoseModal
          vaccine={addingDoseFor}
          onClose={() => setAddingDoseFor(null)}
          onSaved={() => { setAddingDoseFor(null); vax.reload(); }}
        />
      )}
    </div>
  );
}
