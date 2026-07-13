"use client";
import { useState, useEffect, useRef } from "react";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import { Field, StackSelect } from "@/components/ui/FormField";
import { InteractionBanners, hasCatalogProfile } from "@/components/ui/InteractionFlags";
import {
  TREATMENT_STATUSES, deriveDisplay, statusLabel, openPause,
  type TreatmentView, type TreatmentStatus, type TreatmentGroup,
} from "@/lib/treatmentTypes";
import { TonalCard, AiTag } from "./TonalCard";
import { WhatItsForCard } from "./WhatItsForCard";
import { DosageCard, type SupplementFactRow } from "./DosageCard";
import { SideEffectsCard } from "./SideEffectsCard";
import { useSupplementLibrary, useDosageInsight } from "./useDrawerData";
import { useDrugLibraryProfile, useProcedureLibraryProfile } from "./useTreatmentLibraryProfile";
import { DrugProfileCard, ProcedureProfileCard, AlternativesCard } from "./LibraryProfileCards";
import type { DosageInsight } from "./drawerTypes";

type Opt = { id: string; label: string };

function fmtDate(d: string | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}

function pillClassFor(t: TreatmentView): string {
  const d = deriveDisplay(t);
  return d.label === "Active" ? "tx-active" : d.toneClass;
}

const SIDE_EFFECT_FALLBACK = ["nausea", "diarrhea", "constipation", "headache", "flushing", "jittery", "insomnia"];

// ── "Side effects you've noticed" collapsible (tonal handoff .txd-collapse) ──
function SideEffectsCollapse({ value, onChange, presets }: {
  value: string[]; onChange: (v: string[]) => void; presets: string[];
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const suggestions = (presets.length > 0 ? presets : SIDE_EFFECT_FALLBACK)
    .map(s => s.toLowerCase().trim())
    .filter(s => s && !value.some(v => v.toLowerCase() === s))
    .slice(0, 8);
  const add = (raw: string) => {
    const s = raw.trim();
    if (!s || value.some(v => v.toLowerCase() === s.toLowerCase())) return;
    onChange([...value, s]);
    setDraft("");
  };
  return (
    <div className={`txd-collapse${open ? " open" : ""}`}>
      <button className="txd-collapse-head" onClick={() => setOpen(o => !o)}>
        <span className="txd-collapse-ic" aria-hidden>{open ? "−" : "+"}</span>
        <span className="txd-collapse-lbl">Side effects you&apos;ve noticed</span>
        {!open && value.length > 0 && <span className="txd-collapse-count">{value.length}</span>}
      </button>
      {!open && value.length > 0 && (
        <div className="txd-collapse-summary">
          {value.map(s => <span key={s} className="txd-se-chip readonly">{s}</span>)}
        </div>
      )}
      {open && (
        <div className="txd-collapse-body">
          <div className="txd-se-input-row">
            {value.map(s => (
              <span key={s} className="txd-se-chip">{s}
                <button onClick={() => onChange(value.filter(x => x !== s))} aria-label={`Remove ${s}`}>×</button>
              </span>
            ))}
            <input className="txd-se-input"
              placeholder={value.length ? "Add another…" : "Type an effect and press Enter…"}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(draft); } }} />
          </div>
          {suggestions.length > 0 && (
            <div className="txd-se-suggest">
              {suggestions.map(s => <button key={s} className="txd-se-sug" onClick={() => add(s)}>+ {s}</button>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function NotesCollapse({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`txd-collapse${open ? " open" : ""}`}>
      <button className="txd-collapse-head" onClick={() => setOpen(o => !o)}>
        <span className="txd-collapse-ic" aria-hidden>{open ? "−" : "+"}</span>
        <span className="txd-collapse-lbl">{value || open ? "Notes" : "Add notes"}</span>
      </button>
      {!open && value && <div className="txd-collapse-summary txd-notes-preview">{value}</div>}
      {open && (
        <div className="txd-collapse-body">
          <textarea className="vax-input" rows={3} value={value} onChange={(e) => onChange(e.target.value)} />
        </div>
      )}
    </div>
  );
}

// ── Editable detail drawer — "Tonal Cards" layout ─────────────────────────────
export function TreatmentDrawer({ t, stacks, bioOpts, chapOpts, onClose, onSave, onDelete, onEnd, onChanged }: {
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
  const [sideEffects, setSideEffects] = useState<string[]>(
    Array.isArray(t.attributes?.reported_side_effects)
      ? (t.attributes!.reported_side_effects as unknown[]).filter((x): x is string => typeof x === "string")
      : []
  );
  const isSupplement = t.type === "supplement";
  const supplementFacts = isSupplement
    ? (t.attributes?.supplement_facts as SupplementFactRow[] | undefined)
    : undefined;
  const importedBrand = isSupplement ? (t.attributes?.brand as string | undefined) : undefined;

  const isDrug = t.type === "medication" || t.type === "injection";
  const isProcedure = t.type === "procedure" || t.type === "physio";
  const supLib = useSupplementLibrary(t.catalog_id, t.id, isSupplement);
  const drugLib = useDrugLibraryProfile(t.catalog_id, isDrug);
  const procLib = useProcedureLibraryProfile(t.catalog_id, isProcedure);
  const { insight, loading: insightLoading, refreshing, refresh } = useDosageInsight(
    t.id, t.attributes?.dosage_insight as DosageInsight | undefined, isSupplement);

  const [cardOpen, setCardOpen] = useState<Record<string, boolean>>({
    details: true, uses: true, dosage: true, intake: false, intx: false,
  });
  const toggleCard = (id: string) => setCardOpen(o => ({ ...o, [id]: !o[id] }));

  // A caution/warning insight surfaces the Dosage card — once per insight
  // arrival, so a deliberate user collapse isn't fought.
  const autoOpened = useRef<string | null>(null);
  useEffect(() => {
    if (insight?.type !== "insight") return;
    const { alert_level, generated_at } = insight.data;
    if ((alert_level === "caution" || alert_level === "warning") && autoOpened.current !== generated_at) {
      autoOpened.current = generated_at;
      setCardOpen(o => ({ ...o, dosage: true }));
    }
  }, [insight]);

  const doSave = async () => {
    setSaved("saving");
    const patch: Record<string, unknown> = { ...f, label: f.label.trim() || t.label, group_id: f.group_id || null };
    if (isSupplement) {
      patch.attributes = { source_product_url: f.product_url.trim() || null, reported_side_effects: sideEffects };
    }
    await onSave(patch);
    setSaved("saved"); setTimeout(() => setSaved("idle"), 1600);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pause = t.status === "paused" ? openPause(t.attributes) : null;

  // ── card content ────────────────────────────────────────────────────────────
  const detailsNode = (
    <>
      <div className="txd-form">
        <Field label="Status">
          <select className="vax-input" value={f.status} onChange={(e) => set("status", e.target.value as TreatmentStatus)}>
            {TREATMENT_STATUSES.map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}
          </select>
        </Field>
        <Field label="Group"><StackSelect value={f.group_id} stacks={stacks} onChange={(v) => set("group_id", v)} /></Field>
        <Field label="Dose"><input className="vax-input" value={f.dose} onChange={(e) => set("dose", e.target.value)} /></Field>
        <Field label="Frequency"><input className="vax-input" value={f.schedule} onChange={(e) => set("schedule", e.target.value)} /></Field>
        <Field label="For (indication)"><input className="vax-input" value={f.indication} onChange={(e) => set("indication", e.target.value)} /></Field>
        <Field label="Provider"><input className="vax-input" placeholder="Clinic / doctor" value={f.provider} onChange={(e) => set("provider", e.target.value)} /></Field>
        <Field label="Start date"><input type="date" className="vax-input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
        <Field label="End date"><input type="date" className="vax-input" value={f.end_date} onChange={(e) => set("end_date", e.target.value)} /></Field>
        {isSupplement && (
          <div className="full">
            <Field label="Product URL">
              <input className="vax-input" placeholder="https://sg.iherb.com/pr/…" value={f.product_url} onChange={(e) => set("product_url", e.target.value)} />
            </Field>
            {f.product_url && (
              <a href={f.product_url} target="_blank" rel="noopener noreferrer"
                style={{ fontSize: 11, color: "var(--c-optimal)", textDecoration: "none", display: "inline-block", marginTop: 4 }}>
                Open product page ↗
              </a>
            )}
          </div>
        )}
      </div>
      {t.type === "medication" && (
        <div className="txn-muted" style={{ marginTop: 14 }}>Dosage is prescribed — discuss changes with your doctor.</div>
      )}
      {isSupplement && (
        <SideEffectsCollapse value={sideEffects} onChange={setSideEffects} presets={t.catalogProfile?.sideEffects ?? []} />
      )}
      <NotesCollapse value={f.notes} onChange={(v) => set("notes", v)} />
    </>
  );

  const showUsesTag = isSupplement && supLib.useCases.length > 0;
  const hasDosageCard = isSupplement && (
    supLib.loading || !!supLib.lib || !!supLib.matchedDosing || insightLoading || !!insight ||
    (supplementFacts?.length ?? 0) > 0
  );
  const hasIntakeCard = isSupplement && supLib.intakeRules.length > 0;
  const seTagged = hasCatalogProfile(t.catalogProfile) || supLib.synergies.length > 0 || supLib.antagonists.length > 0;
  const logCount = t.logs?.length ?? 0;

  const cards: { id: string; title: string; tag?: React.ReactNode; headExtra?: React.ReactNode; node: React.ReactNode }[] = [
    { id: "details", title: "Details", node: detailsNode },
    {
      id: "uses", title: "What it's for", tag: showUsesTag ? <AiTag /> : undefined,
      node: <WhatItsForCard t={t} useCases={supLib.useCases} indication={f.indication} bioOpts={bioOpts} chapOpts={chapOpts} onChanged={onChanged} />,
    },
  ];
  if (hasDosageCard) {
    cards.push({
      id: "dosage", title: "Dosage",
      node: (
        <DosageCard lib={supLib.lib} matchedDosing={supLib.matchedDosing} libLoading={supLib.loading}
          doseStr={f.dose} brandAlerts={supLib.brandAlerts}
          supplementFacts={supplementFacts} importedBrand={importedBrand}
          insight={insight} insightLoading={insightLoading} refreshing={refreshing} onRefresh={refresh} />
      ),
    });
  }
  if (hasIntakeCard) {
    cards.push({
      id: "intake", title: "How to take it",
      node: (
        <ul className="txn-guide">
          {supLib.intakeRules.map((r, i) => (
            <li key={i}>
              <span className="txn-guide-head">{r.rule}</span>
              {r.reason && <span className="txn-guide-why">{r.reason}</span>}
            </li>
          ))}
        </ul>
      ),
    });
  }
  if (isDrug && drugLib) {
    cards.push({ id: "drugprofile", title: "Dosage & guidance", tag: <AiTag />, node: <DrugProfileCard e={drugLib} /> });
  }
  if (isProcedure && procLib) {
    cards.push({ id: "procprofile", title: "What it involves", tag: <AiTag />, node: <ProcedureProfileCard e={procLib} /> });
  }
  const libAlternatives = (isDrug ? drugLib?.alternatives : isProcedure ? procLib?.alternatives : undefined) ?? [];
  if (libAlternatives.length > 0) {
    cards.push({ id: "alternatives", title: "Could also explore", tag: <AiTag />, node: <AlternativesCard alternatives={libAlternatives} /> });
  }
  cards.push({
    id: "intx",
    title: isSupplement ? "Side effects & interactions" : "Side effects",
    tag: seTagged ? <AiTag /> : undefined,
    headExtra: !cardOpen.intx && logCount > 0 ? <span className="txd-collapse-count">{logCount} logged</span> : undefined,
    node: <SideEffectsCard t={t} synergies={supLib.synergies} antagonists={supLib.antagonists} onChanged={onChanged} />,
  });

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer txd">
        <header className="txd-head">
          <div className="txd-head-bar">
            <div className="txd-head-id">
              <span className="txd-glyph"><TreatmentIcon type={t.type} size={19} /></span>
              <input className="txd-title-input" aria-label="Name" value={f.label}
                style={{ width: `${Math.max(6, Math.min(f.label.length + 2, 30))}ch` }}
                onChange={(e) => set("label", e.target.value)} />
              <span className={`status-pill ${pillClassFor(t)}`}>{d.label}</span>
              {t.class && <span className="txd-typebadge">{t.class}</span>}
            </div>
            <button className="drawer-close" onClick={onClose} aria-label="Close">✕</button>
          </div>
          {pause && <div className="txd-paused">Paused since {fmtDate(pause.from)}</div>}
        </header>

        <div className="txd-body">
          <InteractionBanners flags={t.flags} selfType="treatment_record" selfId={t.id}
            onDismiss={async (flag, reason) => {
              await fetch("/api/interaction-flags", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ flagId: flag.id, ruleId: flag.ruleId, reason }),
              });
              onChanged();
            }}
            onRestore={async (flag) => {
              await fetch(`/api/interaction-flags?flagId=${encodeURIComponent(flag.id)}`, { method: "DELETE" });
              onChanged();
            }} />
          <div className="txd-tonal">
            {cards.map((c, i) => (
              <TonalCard key={c.id} num={String(i + 1).padStart(2, "0")} title={c.title} tag={c.tag}
                headExtra={c.headExtra} open={!!cardOpen[c.id]} onToggle={() => toggleCard(c.id)}>
                {c.node}
              </TonalCard>
            ))}
          </div>
        </div>

        <footer className="txd-foot">
          <div className="txd-foot-left">
            <button className="pill-btn" disabled={saved === "saving"} onClick={doSave}>
              {saved === "saving" ? "Saving…" : "Save changes"}
            </button>
            {d.current && <button className="pill-btn ghost" onClick={onEnd}>End treatment</button>}
            {saved === "saved" && <span className="txd-saved">✓ Saved</span>}
          </div>
          <button className="txd-delete" onClick={onDelete}>Delete</button>
        </footer>
      </aside>
    </>
  );
}
