"use client";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import Link from "next/link";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import { BiomarkerChipView } from "@/components/ui/BiomarkerChip";
import { VaxDrawer, AddDoseModal, statusPill, DoseTrack } from "@/components/ui/VaxDrawer";
import { hasAttention, AttentionPill } from "@/components/ui/InteractionFlags";
import GeminiAuthPrompt from "@/components/upload/GeminiAuthPrompt";
import { ExploreBand, useExplorations } from "@/components/treatments/ExploreBand";
import { ExplorationHistory } from "@/components/treatments/ExplorationHistory";
import { ExplorationReportDrawer } from "@/components/treatments/ExplorationReportDrawer";
import { TreatmentDrawer } from "@/components/treatments/TreatmentDrawer";
import { Field, StackSelect } from "@/components/ui/FormField";
import type { DosageInsight, DosageAlert } from "@/components/treatments/drawerTypes";
import type { ExplorationView } from "@/lib/treatmentExplorerTypes";
import { useDrawerUrl } from "@/lib/useDrawerUrl";
import { useVaccineData } from "@/hooks/useVaccineData";
import type { UserProfile } from "@/lib/db";
import type { Vaccine } from "@/lib/vaccineTypes";
import type { VaxStatusResult, ContraFlag } from "@/lib/vaccineEngine";
import {
  TREATMENT_CATEGORIES, ADDABLE_TYPES, TREATMENT_STATUSES,
  deriveDisplay, statusLabel,
  type TreatmentView, type TreatmentType, type TreatmentStatus,
  type TreatmentGroup,
} from "@/lib/treatmentTypes";

type VaxStateFilter = "all" | "overdue" | "due" | "complete" | "na";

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
  const insightLevel = t.type === "supplement"
    ? ((t.attributes?.dosage_alert as DosageAlert | undefined)?.level
       ?? (t.attributes?.dosage_insight as DosageInsight | undefined)?.alert_level)
    : undefined;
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

// Group-member ordering: active rows first (paused above past), then by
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

// ── Add treatment modal — Add to record ↔ Just exploring (Treatment Explorer) ──
type AddMode = "record" | "explore";

const SegRecordIcon = () => (
  <svg className="txc-seg-ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="9" /><line x1="12" y1="8.4" x2="12" y2="15.6" /><line x1="8.4" y1="12" x2="15.6" y2="12" />
  </svg>
);
const SegExploreIcon = () => (
  <svg className="txc-seg-ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="10.5" cy="10.5" r="6.5" /><line x1="15.4" y1="15.4" x2="20.5" y2="20.5" />
  </svg>
);

function AddTreatmentModal({ stacks, defaultGroupId, initialMode, initial, converting, onAdd, onExplored, onClose }: {
  stacks: TreatmentGroup[]; defaultGroupId?: string;
  initialMode?: AddMode;
  /** Prefill (Treatment Explorer convert — "Add to record"). */
  initial?: Partial<FormState>;
  /** Converting an exploration: the toggle is hidden (record mode only). */
  converting?: boolean;
  onAdd: (f: FormState, importedAttrs?: Record<string, unknown>) => void;
  /** A research run was kicked off — refresh the "considering" band. */
  onExplored: () => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<AddMode>(initialMode ?? "record");
  const [f, setF] = useState<FormState>({ ...EMPTY_FORM, group_id: defaultGroupId ?? "", ...initial });
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF(prev => ({ ...prev, [k]: v }));
  const canSave = f.name.trim().length > 0;

  // Explore mode — "Brand or link" is one field; a URL goes to product_url, else brand.
  const [brandOrLink, setBrandOrLink] = useState(initial?.product_url ?? "");
  const [exploring, setExploring] = useState(false);
  const [exploreAuth, setExploreAuth] = useState<{ explorationId: string; claudeAvailable: boolean } | null>(null);
  const [reauthing, setReauthing] = useState(false);

  const research = async () => {
    setExploring(true);
    try {
      const isUrl = /^https?:\/\//i.test(brandOrLink.trim());
      const r = await fetch("/api/treatments/explore", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: f.type, name: f.name.trim(),
          dose: f.dose || null, indication: f.indication || null,
          brand: !isUrl && brandOrLink.trim() ? brandOrLink.trim() : null,
          product_url: isUrl ? brandOrLink.trim() : null,
        }),
      }).then(res => res.json()) as { explorationId?: string; geminiAuthError?: boolean; claudeAvailable?: boolean };
      if (r.geminiAuthError && r.explorationId) {
        setExploreAuth({ explorationId: r.explorationId, claudeAvailable: r.claudeAvailable ?? false });
        return; // stay open — offer reauth / "Use Claude Instead"
      }
      onExplored(); onClose();
    } finally { setExploring(false); }
  };
  const rerunExploration = async (forceClaude: boolean) => {
    if (!exploreAuth) return;
    await fetch(`/api/treatments/explore/${exploreAuth.explorationId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rerun", ...(forceClaude && { forceClaude: true }) }),
    });
    onExplored(); onClose();
  };
  const reauthThenRerun = async () => {
    setReauthing(true);
    try {
      const r = await fetch("/api/auth/gemini-reauth", { method: "POST" }).then(res => res.json()) as { ok: boolean };
      if (r.ok) await rerunExploration(false);
    } catch { /* stay on prompt */ }
    setReauthing(false);
  };
  const [importStatus, setImportStatus] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [importError, setImportError] = useState("");
  const [importNeedsVerify, setImportNeedsVerify] = useState(false);
  const [labelImageUrl, setLabelImageUrl] = useState("");
  const [importedAttrs, setImportedAttrs] = useState<Record<string, unknown> | undefined>(undefined);
  const urlDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function tryImport(url: string, imageUrl?: string) {
    if (!url.trim() || f.type !== "supplement") return;
    setImportStatus("loading");
    setImportError("");
    try {
      const r = await fetch("/api/treatments/import-product-url", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim(), ...(imageUrl?.trim() && { imageUrl: imageUrl.trim() }) }),
      });
      const j = await r.json();
      if (!r.ok || j.error) { setImportStatus("error"); setImportError(j.error ?? "Import failed"); return; }
      const d = j.data;
      setImportStatus("ok");
      setImportNeedsVerify(!!j.needsVerify);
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
        <div className="vax-modal-head" style={{ gap: 14 }}>
          <h3 className="display" style={{ fontSize: 26, margin: 0, flexShrink: 0 }}>
            {mode === "explore" ? "Exploring a treatment" : "Add a treatment"}
          </h3>
          {!converting && (
            <div className="txc-segtoggle" style={{ marginLeft: "auto" }}>
              <button type="button" className={`txc-seg${mode === "record" ? " active" : ""}`} onClick={() => setMode("record")}>
                <SegRecordIcon />Add to record
              </button>
              <button type="button" className={`txc-seg${mode === "explore" ? " active" : ""}`} onClick={() => setMode("explore")}>
                <SegExploreIcon />Just exploring
              </button>
            </div>
          )}
          <button className="drawer-close" onClick={onClose} aria-label="Close" style={{ marginLeft: converting ? "auto" : 0 }}>✕</button>
        </div>
        {mode === "explore" ? (
          <div className="vax-modal-body">
            <p style={{ margin: "0 0 14px", fontSize: 12.5, color: "var(--ink-3)", lineHeight: 1.5 }}>
              Not added to your record — we first research how this candidate fits your conditions, treatments and biomarkers.
            </p>
            <div className="vax-form-grid">
              <Field label="Type">
                <select className="vax-input" value={f.type} onChange={(e) => set("type", e.target.value as TreatmentType)}>
                  {ADDABLE_TYPES.map(t => <option key={t.type} value={t.type}>{t.label}</option>)}
                </select>
              </Field>
              <Field label="Treatment name">
                <input className="vax-input" placeholder="e.g. Berberine" value={f.name} onChange={(e) => set("name", e.target.value)} autoFocus />
              </Field>
              <Field label="Brand or link (optional)">
                <input className="vax-input" placeholder="Brand name or product URL" value={brandOrLink} onChange={(e) => setBrandOrLink(e.target.value)} />
              </Field>
              <Field label="Treatment for">
                <input className="vax-input" placeholder="e.g. sleep, cholesterol" value={f.indication} onChange={(e) => set("indication", e.target.value)} />
              </Field>
              <Field label="Dose / serving">
                <input className="vax-input" placeholder="e.g. 400 mg" value={f.dose} onChange={(e) => set("dose", e.target.value)} />
              </Field>
            </div>
            {exploreAuth && (
              <GeminiAuthPrompt
                claudeAvailable={exploreAuth.claudeAvailable}
                reauthing={reauthing}
                busy={exploring}
                onReauth={reauthThenRerun}
                onUseClaude={() => rerunExploration(true)}
                note="Candidate saved — but Gemini credentials expired, so the research didn't run. Re-authenticate, or research with Claude instead."
                busyLabel="Researching…"
              />
            )}
            <div className="vax-modal-foot">
              <button className="pill-btn ghost" onClick={onClose}>Cancel</button>
              <button className="pill-btn" disabled={!canSave || exploring || !!exploreAuth} style={{ opacity: canSave && !exploreAuth ? 1 : 0.5 }} onClick={research}>
                {exploring ? "Starting…" : "Research"}
              </button>
            </div>
          </div>
        ) : (
        <div className="vax-modal-body">
          <div className="vax-form-grid">
            <div className="vax-sec-h">Identity</div>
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
                {importStatus === "ok" && (
                  <div style={{ fontSize: 11, color: importNeedsVerify ? "var(--ink-3)" : "var(--c-optimal)", marginTop: 4 }}>
                    {importNeedsVerify ? "Prefilled via web fetch — please double-check the facts below" : "✓ Imported — review the fields below"}
                  </div>
                )}
                {importStatus === "error" && (
                  <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 6, lineHeight: 1.5 }}>
                    Couldn&apos;t auto-read this page. Optional: paste the back-label image URL to read the Supplement Facts, or fill the fields manually.
                    <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                      <input
                        className="vax-input"
                        style={{ flex: 1, fontSize: 12 }}
                        placeholder="Back-label image URL (right-click the label → Copy image address)"
                        value={labelImageUrl}
                        onChange={(e) => setLabelImageUrl(e.target.value)}
                      />
                      <button
                        type="button"
                        className="tx-history-toggle"
                        disabled={!labelImageUrl.trim()}
                        onClick={() => tryImport(f.product_url, labelImageUrl)}
                      >Read label</button>
                    </div>
                  </div>
                )}
              </Field>
            )}
            <Field label="Name">
              <input className="vax-input" placeholder="e.g. Atorvastatin" value={f.name} onChange={(e) => set("name", e.target.value)} autoFocus />
            </Field>
            <Field label="Class (optional)">
              <input className="vax-input" placeholder="e.g. statin" value={f.class} onChange={(e) => set("class", e.target.value)} />
            </Field>
            <div className="vax-sec-h">Regimen</div>
            <Field label="Dose"><input className="vax-input" placeholder="e.g. 20mg" value={f.dose} onChange={(e) => set("dose", e.target.value)} /></Field>
            <Field label="Frequency"><input className="vax-input" placeholder="e.g. daily" value={f.schedule} onChange={(e) => set("schedule", e.target.value)} /></Field>
            <Field label="Status">
              <select className="vax-input" value={f.status} onChange={(e) => set("status", e.target.value as TreatmentStatus)}>
                {TREATMENT_STATUSES.map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}
              </select>
            </Field>
            <Field label="For (indication)"><input className="vax-input" placeholder="e.g. high LDL" value={f.indication} onChange={(e) => set("indication", e.target.value)} /></Field>
            <div className="vax-sec-h">Timeline</div>
            <Field label="Start date"><input type="date" className="vax-input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="End date"><input type="date" className="vax-input" value={f.end_date} onChange={(e) => set("end_date", e.target.value)} /></Field>
            <div className="vax-sec-h">Context</div>
            <Field label="Provider"><input className="vax-input" placeholder="Clinic / doctor" value={f.provider} onChange={(e) => set("provider", e.target.value)} /></Field>
            <Field label="Group (optional)"><StackSelect value={f.group_id} stacks={stacks} onChange={(v) => set("group_id", v)} /></Field>
          </div>
          <div style={{ marginTop: 16 }}>
            <div className="vax-sec-h" style={{ marginBottom: 8 }}>Details</div>
            <Field label="Notes"><textarea className="vax-input" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
          </div>
          <div className="vax-modal-foot">
            <button className="pill-btn ghost" onClick={onClose}>Cancel</button>
            <button className="pill-btn" disabled={!canSave} style={{ opacity: canSave ? 1 : 0.5 }} onClick={() => onAdd(f, importedAttrs)}>Add treatment</button>
          </div>
        </div>
        )}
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

  // Treatment Explorer — the "considering" band + Exploration history + report
  // drawer + convert flow. One fetch/poll shared by the band and the history.
  const explore = useExplorations();
  const bumpExplore = explore.refresh;
  const [reportFor, setReportFor] = useState<ExplorationView | null>(null);
  const [convertFrom, setConvertFrom] = useState<ExplorationView | null>(null);
  const discardExploration = async (id: string) => {
    await fetch(`/api/treatments/explore/${id}`, { method: "DELETE" });
    setReportFor(null); bumpExplore();
  };
  // "Save this check" — archive: leaves the banner, lands in Exploration history.
  const saveExplorationCheck = async (id: string) => {
    await fetch(`/api/treatments/explore/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "archive" }),
    });
    setReportFor(null); bumpExplore();
  };
  const startConvert = (x: ExplorationView) => {
    setReportFor(null);
    setConvertFrom(x);
    setAdding(true);
  };

  // Gemini ADC reauth CTA (shared upload-pipeline pattern): set when a treatment add
  // couldn't fire background discovery because credentials expired. The CTA re-runs
  // the skipped baseline pass after reauth, or on Claude via "Use Claude Instead".
  const [geminiAuth, setGeminiAuth] = useState<{ claudeAvailable: boolean } | null>(null);
  const [reauthing, setReauthing] = useState(false);
  const [rediscovering, setRediscovering] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const runDiscoveryNow = async (forceClaude: boolean) => {
    setRediscovering(true);
    setAuthError(null);
    try {
      const res = await fetch("/api/insights/discover", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "baseline", forceClaude }),
      });
      const j = await res.json() as { geminiAuthError?: boolean; claudeAvailable?: boolean; error?: string };
      if (j.geminiAuthError) setGeminiAuth({ claudeAvailable: j.claudeAvailable ?? false });
      else if (!res.ok || j.error) setAuthError(j.error ?? `Research failed (${res.status}) — try again.`);
      else { setGeminiAuth(null); await load(); }
    } catch {
      setAuthError("Network error — check your connection and try again.");
    }
    setRediscovering(false);
  };

  const reauthGemini = async () => {
    setReauthing(true);
    setAuthError(null);
    try {
      const res = await fetch("/api/auth/gemini-reauth", { method: "POST" });
      const j = await res.json() as { ok: boolean; error?: string };
      setReauthing(false);
      if (j.ok) await runDiscoveryNow(false);
      else setAuthError(j.error ?? "Re-authentication failed — try again.");
      return;
    } catch {
      setAuthError("Could not reach gcloud. Is the Google Cloud SDK installed?");
    }
    setReauthing(false);
  };

  const addTreatment = async (f: FormState, importedAttrs?: Record<string, unknown>) => {
    const created = await fetch("/api/treatments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: f.type, name: f.name.trim(), class: f.class || null, status: f.status,
        dose: f.dose || null, schedule: f.schedule || null,
        start_date: f.start_date || null, end_date: f.end_date || null,
        provider: f.provider || null, indication: f.indication || null, notes: f.notes || null,
        group_id: f.group_id || null,
        // Treatment Explorer convert: stamp provenance + flip the exploration to converted.
        ...(convertFrom && { exploration_id: convertFrom.id }),
      }),
    }).then(r => r.json()) as { id?: string; geminiAuthError?: boolean; claudeAvailable?: boolean };
    const id = created.id;
    if (created.geminiAuthError) setGeminiAuth({ claudeAvailable: created.claudeAvailable ?? false });
    if (id && importedAttrs && Object.keys(importedAttrs).length > 0) {
      await fetch(`/api/treatments/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attributes: importedAttrs }),
      });
    }
    setAdding(false);
    if (convertFrom) { setConvertFrom(null); bumpExplore(); } // card leaves the band
    await load();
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

      {/* Treatment Explorer — candidates being researched (not part of the record). */}
      <ExploreBand candidates={explore.candidates} onOpenReport={setReportFor} onRetry={explore.retry} />

      {geminiAuth && (
        <div style={{ marginBottom: 16 }}>
          <GeminiAuthPrompt
            claudeAvailable={geminiAuth.claudeAvailable}
            reauthing={reauthing}
            busy={rediscovering}
            onReauth={reauthGemini}
            onUseClaude={() => runDiscoveryNow(true)}
            note="Treatment saved — but Gemini credentials expired, so background research didn't run. Re-authenticate, or research with Claude instead."
            busyLabel="Researching…"
          />
          {authError && <p style={{ margin: "6px 0 0", fontSize: 11, color: "var(--c-atrisk, #c0392b)" }}>⚠ {authError}</p>}
        </div>
      )}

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

      {/* ── Exploration — saved checks (archived explorations; not part of the record) ── */}
      <ExplorationHistory archived={explore.archived} onOpen={setReportFor} />

      {adding && (
        <AddTreatmentModal
          stacks={data.stacks}
          defaultGroupId={addToStackId}
          converting={!!convertFrom}
          initial={convertFrom ? {
            type: convertFrom.proposed.type as TreatmentType,
            name: convertFrom.proposed.name,
            class: convertFrom.proposed.class ?? "",
            dose: convertFrom.proposed.dose ?? "",
            schedule: convertFrom.proposed.schedule ?? "",
            indication: convertFrom.proposed.indication ?? "",
            product_url: convertFrom.proposed.product_url ?? "",
          } : undefined}
          onAdd={addTreatment}
          onExplored={bumpExplore}
          onClose={() => { setAdding(false); setConvertFrom(null); }}
        />
      )}
      {stackModal.open && <StackModal initial={stackModal.edit} onSave={saveStack} onClose={() => setStackModal({ open: false, edit: null })} />}
      {reportFor && (
        <ExplorationReportDrawer
          exploration={reportFor}
          onClose={() => setReportFor(null)}
          onDiscard={() => discardExploration(reportFor.id)}
          onAddToRecord={() => startConvert(reportFor)}
          onSaveCheck={() => saveExplorationCheck(reportFor.id)}
          onChanged={bumpExplore}
        />
      )}
      {detail && (
        <TreatmentDrawer key={detail.id} t={detail} stacks={data.stacks} bioOpts={bioOpts} chapOpts={chapOpts} onClose={closeDetail}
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
