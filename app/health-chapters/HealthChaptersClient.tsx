"use client";
import { useState, useEffect, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { ChapterIcon } from "@/components/ui/ChapterIcon";
import { ChapterTonalDrawer } from "@/components/health/ChapterTonalDrawer";
import { hasAttention, AttentionPill } from "@/components/ui/InteractionFlags";
import { useDrawerUrl } from "@/lib/useDrawerUrl";
import {
  CHAPTER_CATEGORIES, CHAPTER_DOMAINS, CHAPTER_STATUSES,
  deriveChapterDisplay, chapterStatusLabel,
  type ChapterView, type ChapterDomain, type ChapterStatus,
} from "@/lib/healthChapterTypes";
import type { TreatmentView } from "@/lib/treatmentTypes";

interface ApiResponse { chapters: ChapterView[] }

function fmtDate(d: string | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}
function todayISO(): string { return new Date().toISOString().slice(0, 10); }

// (chapters now render as cards — see HcCard below; the old compact ChapterRow + metaLine were removed in S10a.)

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="vax-field"><span className="label">{label}</span>{children}</label>;
}

const DOMAIN_LABEL: Record<ChapterDomain, string> = {
  condition: "Condition", infection: "Infection", msk: "Musculoskeletal", allergy: "Allergy / intolerance", goal: "Goal", reproductive: "Reproductive",
};

function onsetLabel(c: ChapterView): string {
  if (!c.start_date) return "—";
  return deriveChapterDisplay(c).current
    ? `Since ${fmtDate(c.start_date)}`
    : `${fmtDate(c.start_date)}${c.end_date ? ` → ${fmtDate(c.end_date)}` : ""}`;
}
function cardAbout(c: ChapterView): string {
  if (c.domain === "reproductive" && c.reproductive) {
    const r = c.reproductive;
    return r.cycle_count === 0 ? "No cycles yet" : `${r.cycle_count} IVF cycle${r.cycle_count !== 1 ? "s" : ""}${r.latest_status ? ` · latest ${r.latest_status}` : ""}.`;
  }
  return c.notes ?? "";
}

// ── Chapter card (3-up grid; design_handoff "narrative" variant) ──────────────
function HcCard({ c, onOpen }: { c: ChapterView; onOpen: () => void }) {
  const d = deriveChapterDisplay(c);
  const sev = c.severity?.toLowerCase();
  const sevClass = sev === "severe" ? "sev-severe" : sev === "moderate" ? "sev-moderate" : sev === "mild" ? "sev-mild" : null;
  const about = cardAbout(c);
  const attention = hasAttention(c.flags);
  return (
    <div className="hc-card" onClick={onOpen} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}>
      <div className="hc-card-head">
        <span className="hc-card-glyph"><ChapterIcon domain={c.domain} size={18} /></span>
        <div className="hc-card-id">
          <div className="hc-card-name">
            {attention && <span className="tx-bang" title="Needs attention">!</span>}
            {c.label}
            {c.domain === "allergy" && sevClass && <span className={`hc-sev ${sevClass}`}>{c.severity}</span>}
          </div>
          <div className="hc-card-dom">{DOMAIN_LABEL[c.domain]}{c.subtype ? ` · ${c.subtype}` : ""}</div>
        </div>
        <div className="hc-card-status">
          {attention ? <AttentionPill /> : <span className={`status-pill ${d.toneClass}`}>{d.label}</span>}
          <div className="hc-card-meta">{onsetLabel(c)}</div>
        </div>
      </div>
      <div className="hc-card-body">
        {about && <p className="hc-card-about">{about}</p>}
      </div>
    </div>
  );
}

interface CForm {
  domain: ChapterDomain; label: string; subtype: string; status: ChapterStatus;
  severity: string; provider: string; start_date: string; end_date: string; notes: string;
  allergen: string; reaction_type: "" | "IgE" | "intolerance";
}
const EMPTY_C: CForm = {
  domain: "condition", label: "", subtype: "", status: "active",
  severity: "", provider: "", start_date: "", end_date: "", notes: "", allergen: "", reaction_type: "",
};

// ── Add chapter / episode modal ───────────────────────────────────────────────
function AddChapterModal({ fixedParent, onAdd, onClose }: {
  fixedParent?: { id: string; domain: ChapterDomain };
  onAdd: (f: CForm, parentId?: string) => void; onClose: () => void;
}) {
  const [f, setF] = useState<CForm>({ ...EMPTY_C, domain: fixedParent?.domain ?? "condition" });
  const set = <K extends keyof CForm>(k: K, v: CForm[K]) => setF(prev => ({ ...prev, [k]: v }));
  const canSave = f.label.trim().length > 0;
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="vax-modal">
        <div className="vax-modal-head">
          <h3 className="display" style={{ fontSize: 26, margin: 0 }}>{fixedParent ? "Add an episode" : "Add a health chapter"}</h3>
          <button className="drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="vax-modal-body">
          <div className="vax-form-grid">
            {!fixedParent && (
              <Field label="Type">
                <select className="vax-input" value={f.domain} onChange={(e) => set("domain", e.target.value as ChapterDomain)}>
                  {CHAPTER_DOMAINS.filter(d => d !== "reproductive").map(d => <option key={d} value={d}>{DOMAIN_LABEL[d]}</option>)}
                </select>
              </Field>
            )}
            <Field label="Name"><input className="vax-input" placeholder="e.g. Hashimoto's thyroiditis" value={f.label} onChange={(e) => set("label", e.target.value)} autoFocus /></Field>
            <Field label="Sub-type (optional)"><input className="vax-input" placeholder="e.g. metabolic / immune" value={f.subtype} onChange={(e) => set("subtype", e.target.value)} /></Field>
            <Field label="Status">
              <select className="vax-input" value={f.status} onChange={(e) => set("status", e.target.value as ChapterStatus)}>
                {CHAPTER_STATUSES.map(s => <option key={s} value={s}>{chapterStatusLabel(s)}</option>)}
              </select>
            </Field>
            <Field label="Severity"><input className="vax-input" placeholder="mild / moderate / severe" value={f.severity} onChange={(e) => set("severity", e.target.value)} /></Field>
            <Field label="Care provider"><input className="vax-input" placeholder="Clinic / doctor" value={f.provider} onChange={(e) => set("provider", e.target.value)} /></Field>
            <Field label="Onset date"><input type="date" className="vax-input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="Resolution date"><input type="date" className="vax-input" value={f.end_date} onChange={(e) => set("end_date", e.target.value)} /></Field>
            {f.domain === "allergy" && (<>
              <Field label="Allergen"><input className="vax-input" placeholder="e.g. penicillin" value={f.allergen} onChange={(e) => set("allergen", e.target.value)} /></Field>
              <Field label="Reaction type">
                <select className="vax-input" value={f.reaction_type} onChange={(e) => set("reaction_type", e.target.value as CForm["reaction_type"])}>
                  <option value="">—</option><option value="IgE">IgE (allergy)</option><option value="intolerance">Intolerance</option>
                </select>
              </Field>
            </>)}
          </div>
          <div style={{ marginTop: 16 }}>
            <Field label="Notes"><textarea className="vax-input" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
          </div>
          <div className="vax-modal-foot">
            <button className="pill-btn ghost" onClick={onClose}>Cancel</button>
            <button className="pill-btn" disabled={!canSave} style={{ opacity: canSave ? 1 : 0.5 }} onClick={() => onAdd(f, fixedParent?.id)}>{fixedParent ? "Add episode" : "Add chapter"}</button>
          </div>
        </div>
      </div>
    </>
  );
}

// ── Section: category sub-headers + rows ──────────────────────────────────────
function ChapterSection({ title, count, chapters, onOpen }: {
  title: string; count: number; chapters: ChapterView[]; onOpen: (c: ChapterView) => void;
}) {
  return (
    <section className="cat-section">
      <div className="cat-head"><h2>{title}<span className="tx-section-count">{count}</span></h2></div>
      {CHAPTER_CATEGORIES.map(cat => {
        const items = chapters.filter(c => c.domain === cat.domain);
        if (items.length === 0) return null;
        return (
          <div key={cat.domain}>
            <div className="tx-subhead">
              <span className="tx-ico"><ChapterIcon domain={cat.domain} size={14} /></span>
              {cat.label}<span className="tx-subhead-count">{items.length}</span>
              <span className="tx-subhead-rule" />
            </div>
            <div className="hc-card-grid">{items.map(c => <HcCard key={c.id} c={c} onOpen={() => onOpen(c)} />)}</div>
          </div>
        );
      })}
    </section>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function HealthChaptersClient({ initialDetailId = null }: { initialDetailId?: string | null }) {
  const [chapters, setChapters] = useState<ChapterView[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState<{ open: boolean; parent?: { id: string; domain: ChapterDomain } }>({ open: false });
  const router = useRouter();
  const { detailId, open: openDetail, close: closeDetail } = useDrawerUrl("/health-chapters", initialDetailId);
  // Reproductive chapters open the full-page IVF Management (/ivf), not the drawer.
  const openChapter = useCallback((c: ChapterView) => {
    if (c.domain === "reproductive") { router.push("/ivf"); return; }
    openDetail(c.id);
  }, [router, openDetail]);

  const load = useCallback(async () => {
    const res = await fetch("/api/health-chapters");
    const json = await res.json() as ApiResponse;
    setChapters(json.chapters ?? []);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const [bioOpts, setBioOpts] = useState<{ id: string; label: string }[]>([]);
  const [treatmentOpts, setTreatmentOpts] = useState<{ id: string; label: string }[]>([]);
  const [treatmentViews, setTreatmentViews] = useState<TreatmentView[]>([]);
  useEffect(() => {
    fetch("/api/biomarkers").then(r => r.json()).then(j => setBioOpts((j.biomarkers ?? []).map((b: { id: string; name: string }) => ({ id: b.id, label: b.name }))));
    fetch("/api/treatments").then(r => r.json()).then(j => {
      const treatments = (j.treatments ?? []) as TreatmentView[];
      setTreatmentViews(treatments);
      setTreatmentOpts(treatments.map(t => ({ id: t.id, label: t.label })));
    });
  }, []);

  // Flat lookup includes episodes so a child can open in the drawer.
  const byId = useMemo(() => {
    const m = new Map<string, ChapterView>();
    for (const c of chapters) {
      m.set(c.id, c);
      for (const e of c.episodes) m.set(e.id, { ...e, allergy: null, episodes: [] });
    }
    return m;
  }, [chapters]);
  const detail = detailId ? byId.get(detailId) ?? null : null;

  const current = chapters.filter(c => deriveChapterDisplay(c).current);
  const past = chapters.filter(c => !deriveChapterDisplay(c).current);

  const addChapter = async (f: CForm, parentId?: string) => {
    await fetch("/api/health-chapters", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        domain: f.domain, label: f.label.trim(), subtype: f.subtype || null, status: f.status,
        severity: f.severity || null, provider: f.provider || null,
        start_date: f.start_date || null, end_date: f.end_date || null, notes: f.notes || null,
        parent_id: parentId ?? null,
        allergen: f.allergen || null, reaction_type: f.reaction_type || null,
      }),
    });
    setAdding({ open: false }); await load();
  };
  const patchChapter = async (id: string, patch: Record<string, unknown>) => {
    await fetch(`/api/health-chapters/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    await load();
  };
  const deleteChapter = async (id: string) => {
    if (!window.confirm("Delete this chapter? Any episodes are kept (un-nested).")) return;
    await fetch(`/api/health-chapters/${id}`, { method: "DELETE" }); closeDetail(); await load();
  };

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Health Chapters</h1>
          <p className="page-sub">The story of your health — conditions, musculoskeletal issues, allergies, infections and goals. What&apos;s current, what resolved, and how each connects to your treatments and biomarkers.</p>
        </div>
        <div className="page-meta hc-page-meta">
          <div className="label">On record</div>
          <div className="num">{chapters.length} chapter{chapters.length !== 1 ? "s" : ""}</div>
          <div className="hc-page-substat">{current.length} active · {past.length} resolved</div>
          <button className="pill-btn" style={{ marginTop: 10 }} onClick={() => setAdding({ open: true })}>+ Add chapter</button>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">Loading…</div>
      ) : chapters.length === 0 ? (
        <div className="empty-state">
          <p>No health chapters yet.</p>
          <button className="pill-btn" onClick={() => setAdding({ open: true })}>+ Add your first chapter</button>
        </div>
      ) : (
        <>
          {current.length > 0 && <ChapterSection title="Active & current" count={current.length} chapters={current} onOpen={openChapter} />}
          {past.length > 0 && <ChapterSection title="Resolved" count={past.length} chapters={past} onOpen={openChapter} />}
        </>
      )}

      {adding.open && <AddChapterModal fixedParent={adding.parent} onAdd={addChapter} onClose={() => setAdding({ open: false })} />}
      {detail && (
        <ChapterTonalDrawer
          key={detail.id}
          c={detail}
          chapters={chapters}
          bioOpts={bioOpts}
          treatmentOpts={treatmentOpts}
          treatmentViews={treatmentViews}
          onChanged={load}
          onClose={closeDetail}
          onSave={(patch) => patchChapter(detail.id, patch)}
          onDelete={() => deleteChapter(detail.id)}
          onResolve={() => patchChapter(detail.id, { status: "resolved", end_date: detail.end_date ?? todayISO() })}
          onAddEpisode={() => setAdding({ open: true, parent: { id: detail.id, domain: detail.domain } })}
          onOpenEpisode={(id) => openDetail(id)}
        />
      )}
    </div>
  );
}
