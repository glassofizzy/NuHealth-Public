"use client";
import { useEffect, useMemo, useState } from "react";
import { ChapterIcon } from "@/components/ui/ChapterIcon";
import { BiomarkerTrack } from "@/components/ui/BiomarkerTrack";
import { LinkEditor } from "@/components/ui/LinkEditor";
import { ObservationLogEditor } from "@/components/ui/ObservationLog";
import { InteractionBanners } from "@/components/ui/InteractionFlags";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import { TonalCard } from "@/components/treatments/TonalCard";
import {
  CHAPTER_STATUSES, chapterStatusLabel, deriveChapterDisplay,
  type ChapterDomain, type ChapterStatus, type ChapterView,
} from "@/lib/healthChapterTypes";
import { deriveDisplay, type TreatmentView } from "@/lib/treatmentTypes";
import { getChapterDrawerCards, type ChapterDrawerCardId } from "@/lib/healthChapterDrawerCards";

type Opt = { id: string; label: string };

const DOMAIN_LABEL: Record<ChapterDomain, string> = {
  condition: "Condition",
  infection: "Infection",
  msk: "Musculoskeletal",
  allergy: "Allergy / intolerance",
  goal: "Goal",
  reproductive: "Reproductive",
};

function fmtDate(d: string | null): string {
  if (!d) return "-";
  return new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="vax-field"><span className="label">{label}</span>{children}</label>;
}

function factDateLabel(c: ChapterView): string {
  const d = deriveChapterDisplay(c);
  if (!c.start_date) return "-";
  return d.current ? `Since ${fmtDate(c.start_date)}` : `${fmtDate(c.start_date)}${c.end_date ? ` -> ${fmtDate(c.end_date)}` : ""}`;
}

function severityClass(severity: string | null): string {
  const s = severity?.toLowerCase();
  return s === "severe" ? "sev-severe" : s === "moderate" ? "sev-moderate" : s === "mild" ? "sev-mild" : "";
}

function pillClassForTreatment(t: TreatmentView): string {
  const d = deriveDisplay(t);
  return d.label === "Active" ? "tx-active" : d.toneClass;
}

function TreatmentCompactRows({ treatments }: { treatments: TreatmentView[] }) {
  if (treatments.length === 0) return null;
  return (
    <div className="tx-compact hc-linked-treatments">
      {treatments.map(t => {
        const d = deriveDisplay(t);
        const meta = [t.schedule, t.indication].filter(Boolean).join(" · ");
        return (
          <div key={t.id} className="tx-compact-row">
            <span className="tx-compact-name">
              <span className="tx-ico"><TreatmentIcon type={t.type} size={16} /></span>
              {t.label}{t.dose && <span className="tx-dose">{t.dose}</span>}
            </span>
            <span className="tx-compact-meta">
              {meta && <span className="tx-compact-freq">{meta}</span>}
            </span>
            <span className={`status-pill ${pillClassForTreatment(t)}`}>{d.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function OverviewCard({ c, f, set, onChanged, onAddEpisode, onOpenEpisode }: {
  c: ChapterView;
  f: DetailsForm;
  set: (k: keyof DetailsForm, v: DetailsForm[keyof DetailsForm]) => void;
  onChanged: () => void;
  onAddEpisode: () => void;
  onOpenEpisode: (id: string) => void;
}) {
  const d = deriveChapterDisplay(c);
  return (
    <div className="txn">
      <div className="tx-facts">
        <div className="tx-fact">
          <div className="label">{d.current ? "Onset" : "Duration"}</div>
          <div className="tx-fact-val">{factDateLabel(c)}</div>
        </div>
        <div className="tx-fact">
          <div className="label">Type</div>
          <div className="tx-fact-val">{DOMAIN_LABEL[c.domain]}{c.subtype ? ` · ${c.subtype}` : ""}</div>
        </div>
        {c.severity && (
          <div className="tx-fact">
            <div className="label">Severity</div>
            <div className="tx-fact-val">{c.severity}</div>
          </div>
        )}
        {c.provider && (
          <div className="tx-fact">
            <div className="label">Care</div>
            <div className="tx-fact-val">{c.provider}</div>
          </div>
        )}
      </div>
      {c.notes && (
        <div>
          <div className="txd-acc-lbl">Notes</div>
          <p className="txn-insight-body" style={{ margin: 0 }}>{c.notes}</p>
        </div>
      )}
      <div>
        <div className="txd-acc-lbl">Details</div>
        <DetailsCard c={c} f={f} set={set} />
      </div>
      {(c.domain === "condition" || c.domain === "infection") && (
        <div>
          <EpisodesCard c={c} onAddEpisode={onAddEpisode} onOpenEpisode={onOpenEpisode} />
        </div>
      )}
      <div className="hc-overview-logs">
        <ObservationLogEditor subjectType="health_chapter" subjectId={c.id} logs={c.logs ?? []}
          label="Symptoms & notes" addLabel="+ Log symptom / note" defaultKind="symptom" onChanged={onChanged} />
      </div>
    </div>
  );
}

interface DetailsForm {
  status: ChapterStatus;
  subtype: string;
  severity: string;
  provider: string;
  start_date: string;
  end_date: string;
  allergen: string;
  reaction_type: "" | "IgE" | "intolerance";
}

function DetailsCard({ c, f, set }: {
  c: ChapterView;
  f: DetailsForm;
  set: (k: keyof DetailsForm, v: DetailsForm[keyof DetailsForm]) => void;
}) {
  return (
    <div className="txd-form">
      <Field label="Status">
        <select className="vax-input" value={f.status} onChange={(e) => set("status", e.target.value as ChapterStatus)}>
          {CHAPTER_STATUSES.map(s => <option key={s} value={s}>{chapterStatusLabel(s)}</option>)}
        </select>
      </Field>
      <Field label="Sub-type"><input className="vax-input" value={f.subtype} onChange={(e) => set("subtype", e.target.value)} /></Field>
      <Field label="Severity"><input className="vax-input" value={f.severity} onChange={(e) => set("severity", e.target.value)} /></Field>
      <Field label="Care provider"><input className="vax-input" value={f.provider} onChange={(e) => set("provider", e.target.value)} /></Field>
      <Field label="Onset date"><input type="date" className="vax-input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
      <Field label="Resolution date"><input type="date" className="vax-input" value={f.end_date} onChange={(e) => set("end_date", e.target.value)} /></Field>
      {c.domain === "allergy" && (
        <>
          <Field label="Allergen"><input className="vax-input" value={f.allergen} onChange={(e) => set("allergen", e.target.value)} /></Field>
          <Field label="Reaction type">
            <select className="vax-input" value={f.reaction_type} onChange={(e) => set("reaction_type", e.target.value as "" | "IgE" | "intolerance")}>
              <option value="">-</option><option value="IgE">IgE (allergy)</option><option value="intolerance">Intolerance</option>
            </select>
          </Field>
        </>
      )}
    </div>
  );
}

function EpisodesCard({ c, onAddEpisode, onOpenEpisode }: {
  c: ChapterView; onAddEpisode: () => void; onOpenEpisode: (id: string) => void;
}) {
  return (
    <div className="txn">
      <div className="hc-episode-head">
        <span className="txd-acc-lbl">Chapter episodes</span>
        <button className="pill-btn ghost" onClick={onAddEpisode}>+ Episode</button>
      </div>
      {c.episodes.length === 0 ? (
        <div className="txd-none">No episodes logged yet.</div>
      ) : (
        <div className="tx-compact">
          {c.episodes.map(e => {
            const ed = deriveChapterDisplay(e);
            return (
              <div key={e.id} className="tx-compact-row" role="button" tabIndex={0}
                onClick={() => onOpenEpisode(e.id)} onKeyDown={(k) => { if (k.key === "Enter") onOpenEpisode(e.id); }}>
                <span className="tx-compact-name">
                  <span className="tx-ico"><ChapterIcon domain={e.domain} size={15} /></span>
                  {e.label}
                </span>
                <span className="tx-compact-meta">
                  {e.start_date && <span className="tx-compact-freq">{fmtDate(e.start_date)}</span>}
                </span>
                <span className={`status-pill ${ed.toneClass}`}>{ed.label}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MicrobiologyCard({ c }: { c: ChapterView }) {
  const inf = c.infection;
  if (!inf?.culture) return null;
  return (
    <div className="txn">
      <div className="hc-micro-panel">
        <div>
          <div className="txd-acc-lbl">Culture</div>
          <div className="hc-micro-title">{inf.culture.organism_name ?? "Organism"}</div>
          <div className="hc-micro-meta">{inf.culture.specimen_type} · {inf.culture.growth_result}</div>
        </div>
        {inf.culture.viable_count != null && (
          <div className="hc-micro-count">
            <span>{inf.culture.viable_count.toLocaleString("en-US")}</span>
            <small>{inf.culture.viable_count_unit}</small>
          </div>
        )}
      </div>
      {inf.culture.notes && <p className="txn-insight-body" style={{ margin: 0 }}>{inf.culture.notes}</p>}
      {inf.sensitivities.length > 0 && (
        <div>
          <div className="txd-acc-lbl">Antibiotic sensitivity</div>
          <div className="hc-sensitivity-grid">
            {inf.sensitivities.map((s, i) => (
              <span key={i} className={`hc-sens-pill sens-${s.sensitivity_class.toLowerCase()}`}>
                <span>{s.antibiotic}</span>
                <b>{s.sensitivity_class}</b>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TreatmentsCard({ c, treatmentOpts, treatmentViews, onChanged }: {
  c: ChapterView; treatmentOpts: Opt[]; treatmentViews: TreatmentView[]; onChanged: () => void;
}) {
  const treatmentIds = new Set((c.links ?? [])
    .filter(l => l.other_type === "treatment_record" && l.relation === "treats")
    .map(l => l.other_id));
  const linkedTreatments = treatmentViews.filter(t => treatmentIds.has(t.id));
  return (
    <div className="txn">
      {linkedTreatments.length === 0 && <div className="txd-none">No treatments linked to this chapter.</div>}
      <TreatmentCompactRows treatments={linkedTreatments} />
      <div className="txd-links" style={{ marginTop: linkedTreatments.length > 0 ? 0 : -22 }}>
        <LinkEditor entityType="health_chapter" entityId={c.id} links={c.links ?? []} onChanged={onChanged}
          groups={[
            { key: "tx", label: "Treatments", addLabel: "+ Link treatment", otherType: "treatment_record", relation: "treats", entityIsSource: false, options: treatmentOpts },
          ]} />
      </div>
    </div>
  );
}

function BiomarkersCard({ c, bioOpts, onChanged }: {
  c: ChapterView; bioOpts: Opt[]; onChanged: () => void;
}) {
  const tracks = c.biomarkerTracks ?? [];
  return (
    <div className="txn">
      {tracks.length > 0 ? (
        <div className="bmk-set">
          {tracks.map(track => <BiomarkerTrack key={track.biomarker_id} data={track} />)}
        </div>
      ) : (
        <div className="txd-none">No biomarker readings available for linked markers yet.</div>
      )}
      <div className="txd-links" style={{ marginTop: tracks.length > 0 ? 0 : -22 }}>
        <LinkEditor entityType="health_chapter" entityId={c.id} links={c.links ?? []} onChanged={onChanged}
          groups={[
            { key: "bio", label: "Monitored biomarkers", addLabel: "+ Link biomarker", otherType: "biomarker", relation: "monitors", entityIsSource: true, options: bioOpts },
          ]} />
      </div>
    </div>
  );
}

function RelatedCard({ c, chapterOpts, chapters, onChanged }: {
  c: ChapterView; chapterOpts: Opt[]; chapters: ChapterView[]; onChanged: () => void;
}) {
  const relatedIds = new Set((c.links ?? [])
    .filter(l => l.other_type === "health_chapter" && l.relation === "related")
    .map(l => l.other_id));
  const related = chapters.filter(ch => relatedIds.has(ch.id));
  return (
    <div className="txn">
      {related.length > 0 && (
        <div className="hc-related">
          {related.map(r => {
            const rd = deriveChapterDisplay(r);
            return (
              <div key={r.id} className={`hc-related-chip hc-dom-${r.domain}`}>
                <span className="hc-related-glyph"><ChapterIcon domain={r.domain} size={15} /></span>
                <span>
                  <div>{r.label}</div>
                  <div className="hc-related-status">{rd.label}</div>
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className="txd-links" style={{ marginTop: related.length > 0 ? 0 : -22 }}>
        <LinkEditor entityType="health_chapter" entityId={c.id} links={c.links ?? []} onChanged={onChanged}
          groups={[
            { key: "rel", label: "Related chapters", addLabel: "+ Link chapter", otherType: "health_chapter", relation: "related", entityIsSource: true, options: chapterOpts.filter(o => o.id !== c.id) },
          ]} />
      </div>
    </div>
  );
}

function SafetyCard({ c }: { c: ChapterView }) {
  const avoid = c.allergy?.avoid_flags ?? [];
  return (
    <div className="txn">
      <div className="hc-safety-rule">
        <span className="hc-safety-mark">!</span>
        <div>
          <div className="hc-safety-title">This chapter can affect prescribing safety</div>
          <div className="hc-safety-msg">
            {c.notes || "Review linked treatment warnings before starting or changing care."}
          </div>
        </div>
      </div>
      {avoid.length > 0 && (
        <div>
          <div className="txd-acc-lbl warn">Avoid flags</div>
          <div className="hc-sensitivity-grid">
            {avoid.map(flag => <span key={flag} className="hc-sens-pill sens-r"><span>{flag}</span><b>avoid</b></span>)}
          </div>
        </div>
      )}
    </div>
  );
}

export function ChapterTonalDrawer({ c, chapters, bioOpts, treatmentOpts, treatmentViews, onClose, onSave, onDelete, onResolve, onAddEpisode, onOpenEpisode, onChanged }: {
  c: ChapterView;
  chapters: ChapterView[];
  bioOpts: Opt[];
  treatmentOpts: Opt[];
  treatmentViews: TreatmentView[];
  onClose: () => void;
  onSave: (patch: Record<string, unknown>) => void | Promise<void>;
  onDelete: () => void;
  onResolve: () => void;
  onAddEpisode: () => void;
  onOpenEpisode: (id: string) => void;
  onChanged: () => void;
}) {
  const [f, setF] = useState({
    label: c.label, status: c.status, subtype: c.subtype ?? "", severity: c.severity ?? "",
    provider: c.provider ?? "", start_date: c.start_date ?? "", end_date: c.end_date ?? "",
    allergen: c.allergy?.allergen ?? "", reaction_type: (c.allergy?.reaction_type ?? "") as "" | "IgE" | "intolerance",
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF(prev => ({ ...prev, [k]: v }));
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const d = deriveChapterDisplay(c);
  const chapterOpts = useMemo(() => chapters.map(ch => ({ id: ch.id, label: ch.label })), [chapters]);
  const includeRelated = chapterOpts.filter(o => o.id !== c.id).length > 0
    || (c.links ?? []).some(l => l.other_type === "health_chapter" && l.relation === "related");
  const cards = useMemo(() => getChapterDrawerCards(c, { includeRelated }), [c, includeRelated]);
  const [cardOpen, setCardOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(cards.map(card => [card.id, card.defaultOpen])));

  useEffect(() => {
    setF({
      label: c.label, status: c.status, subtype: c.subtype ?? "", severity: c.severity ?? "",
      provider: c.provider ?? "", start_date: c.start_date ?? "", end_date: c.end_date ?? "",
      allergen: c.allergy?.allergen ?? "", reaction_type: (c.allergy?.reaction_type ?? "") as "" | "IgE" | "intolerance",
    });
    setCardOpen(Object.fromEntries(cards.map(card => [card.id, card.defaultOpen])));
  }, [c.id, cards]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const doSave = async () => {
    setSaved("saving");
    const orNull = (v: string) => v || null;
    const patch: Record<string, unknown> = {
      label: f.label.trim() || c.label,
      status: f.status,
      subtype: orNull(f.subtype),
      severity: orNull(f.severity),
      provider: orNull(f.provider),
      start_date: orNull(f.start_date),
      end_date: orNull(f.end_date),
    };
    if (c.domain === "allergy") {
      patch.allergen = orNull(f.allergen);
      patch.reaction_type = f.reaction_type || null;
    }
    await onSave(patch);
    setSaved("saved");
    setTimeout(() => setSaved("idle"), 1600);
  };

  const renderCard = (id: ChapterDrawerCardId) => {
    if (id === "overview") {
      return <OverviewCard c={c} f={f} set={set} onChanged={onChanged} onAddEpisode={onAddEpisode} onOpenEpisode={onOpenEpisode} />;
    }
    if (id === "microbiology") return <MicrobiologyCard c={c} />;
    if (id === "treatments") return <TreatmentsCard c={c} treatmentOpts={treatmentOpts} treatmentViews={treatmentViews} onChanged={onChanged} />;
    if (id === "biomarkers") return <BiomarkersCard c={c} bioOpts={bioOpts} onChanged={onChanged} />;
    if (id === "related") return <RelatedCard c={c} chapterOpts={chapterOpts} chapters={chapters} onChanged={onChanged} />;
    if (id === "safety") return <SafetyCard c={c} />;
    return null;
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer txd">
        <header className="txd-head">
          <div className="txd-head-bar">
            <div className="txd-head-id">
              <span className="txd-glyph"><ChapterIcon domain={c.domain} size={19} /></span>
              <input className="txd-title-input" aria-label="Name" value={f.label}
                style={{ width: `${Math.max(6, Math.min(f.label.length + 2, 30))}ch` }}
                onChange={(e) => set("label", e.target.value)} />
              <span className={`status-pill ${d.toneClass}`}>{d.label}</span>
              <span className="txd-typebadge">{DOMAIN_LABEL[c.domain]}</span>
              {c.severity && <span className={`hc-sev ${severityClass(c.severity)}`}>{c.severity}</span>}
            </div>
            <button className="drawer-close" onClick={onClose} aria-label="Close">✕</button>
          </div>
        </header>

        <div className="txd-body">
          <InteractionBanners flags={c.flags} selfType="health_chapter" selfId={c.id} />
          <div className="txd-tonal">
            {cards.map((card, i) => (
              <TonalCard key={card.id} num={String(i + 1).padStart(2, "0")} title={card.title}
                className={card.alert ? "hc-alert" : undefined}
                open={!!cardOpen[card.id]} onToggle={() => setCardOpen(o => ({ ...o, [card.id]: !o[card.id] }))}>
                {renderCard(card.id)}
              </TonalCard>
            ))}
          </div>
        </div>

        <footer className="txd-foot">
          <div className="txd-foot-left">
            <button className="pill-btn" disabled={saved === "saving"} onClick={doSave}>
              {saved === "saving" ? "Saving..." : "Save changes"}
            </button>
            {d.current && <button className="pill-btn ghost" onClick={onResolve}>Mark resolved</button>}
            {saved === "saved" && <span className="txd-saved">Saved</span>}
          </div>
          <button className="txd-delete" onClick={onDelete}>Delete</button>
        </footer>
      </aside>
    </>
  );
}
