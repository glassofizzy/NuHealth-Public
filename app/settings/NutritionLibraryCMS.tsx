"use client";
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useScrollSpy } from "./useScrollSpy";
import type {
  SupplementLibraryEntry,
  DoseGuideline,
  DosePredicate,
  DoseFactor,
  DoseOp,
  FormVariant,
  UseCase,
  IntakeRule,
  NutrientRelation,
  ContraEntry,
  BrandAlert,
} from "@/lib/supplementLibraryEnrich";

// ── Types ─────────────────────────────────────────────────────────────────────

type RightView = { kind: "entry"; id: string } | { kind: "empty" };

// ── Main ─────────────────────────────────────────────────────────────────────

export default function NutritionLibraryCMS() {
  const [entries, setEntries] = useState<SupplementLibraryEntry[]>([]);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<RightView>({ kind: "empty" });
  const [addMode, setAddMode] = useState(false);
  const [newCompound, setNewCompound] = useState("");
  const [addError, setAddError] = useState("");
  const [backfillNote, setBackfillNote] = useState("");
  const [backfillBusy, setBackfillBusy] = useState(false);

  const load = useCallback(() => {
    fetch("/api/supplement-library")
      .then(r => r.json())
      .then(d => setEntries((d.entries ?? []) as SupplementLibraryEntry[]))
      .catch(() => setEntries([]));
  }, []);

  useEffect(load, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(e => e.compound.toLowerCase().includes(q));
  }, [entries, search]);

  // Pending entries first (reviewed=0), then alpha.
  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      if (a.enrichment_reviewed !== b.enrichment_reviewed) return a.enrichment_reviewed - b.enrichment_reviewed;
      return a.compound.localeCompare(b.compound);
    });
  }, [filtered]);

  const selected = view.kind === "entry" ? entries.find(e => e.id === view.id) ?? null : null;

  async function addCompound() {
    const trimmed = newCompound.trim();
    if (!trimmed) { setAddMode(false); setNewCompound(""); return; }
    const dup = entries.some(e => e.compound.toLowerCase() === trimmed.toLowerCase());
    if (dup) { setAddError("Compound already exists"); return; }
    const res = await fetch("/api/supplement-library", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ compound: trimmed }),
    });
    if (!res.ok) { setAddError("Failed to create entry"); return; }
    setAddMode(false); setNewCompound(""); setAddError(""); load();
  }

  async function backfill(force = false) {
    setBackfillBusy(true);
    setBackfillNote(force ? "Re-enriching all entries (including dosing guidelines)…" : "Enriching new supplement entries from authoritative sources…");
    const r = await fetch("/api/supplement-library/backfill", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
    });
    const j = await r.json();
    setBackfillNote(j.error ? `Error: ${j.error}` : `Enriched ${j.enriched}/${j.total} supplements — review below.`);
    setBackfillBusy(false);
    load();
  }

  return (
    <div style={{ display: "flex", gap: 22, alignItems: "stretch", flex: 1, minHeight: 0 }}>
      {/* ── Sidebar ── */}
      <div className="cms-sidecard" style={{ width: 320, flexShrink: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ padding: "14px 16px 6px" }}>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "var(--ink-4)", fontWeight: 600, marginBottom: 10 }}>Supplements</div>
          <input
            placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)}
            style={{ ...inputStyle, width: "100%" }}
          />
          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <button
              onClick={() => backfill(false)}
              disabled={backfillBusy}
              style={{ ...ghostBtn, flex: 1, fontSize: 12 }}
            >
              {backfillBusy ? "Enriching…" : "Enrich unfilled"}
            </button>
            <button
              onClick={() => backfill(true)}
              disabled={backfillBusy}
              title="Re-enriches all entries — updates dosing guidelines, use cases, and intake guidance from the latest sources"
              style={{ ...ghostBtn, fontSize: 12, flexShrink: 0 }}
            >
              Re-enrich all
            </button>
          </div>
          {backfillNote && <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 6 }}>{backfillNote}</div>}
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "4px 10px 8px" }}>
          {addMode ? (
            <div style={{ padding: "4px 2px 8px" }}>
              <div style={{ display: "flex", gap: 4 }}>
                <input
                  autoFocus
                  placeholder="e.g. Magnesium"
                  value={newCompound}
                  onChange={e => { setNewCompound(e.target.value); setAddError(""); }}
                  onKeyDown={e => { if (e.key === "Enter") addCompound(); if (e.key === "Escape") { setAddMode(false); setNewCompound(""); } }}
                  onBlur={addCompound}
                  style={{ ...inputStyle, flex: 1, fontSize: 12 }}
                />
                <button onMouseDown={e => { e.preventDefault(); setAddMode(false); setNewCompound(""); }} style={{ background: "transparent", border: "none", color: "var(--ink-3)", cursor: "pointer", fontSize: 14, padding: "4px 6px" }}>✕</button>
              </div>
              {addError && <div style={{ fontSize: 11, color: "var(--c-atrisk)", marginTop: 3 }}>{addError}</div>}
            </div>
          ) : (
            <button onClick={() => setAddMode(true)} style={{ ...rowStyle, color: "var(--c-optimal)", fontWeight: 500 }}>+ Add supplement</button>
          )}

          {sorted.map(e => {
            const active = view.kind === "entry" && view.id === e.id;
            const pending = e.enrichment_reviewed === 0 && e.enrichment_source;
            const alerts = (Array.isArray(e.brand_alerts) ? e.brand_alerts as BrandAlert[] : JSON.parse((e.brand_alerts as unknown as string) || "[]") as BrandAlert[]).length;
            return (
              <button key={e.id} onClick={() => setView({ kind: "entry", id: e.id })}
                style={{ ...rowStyle, padding: "9px 12px", borderRadius: 9, background: active ? "var(--c-optimal-soft)" : "transparent" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontWeight: active ? 600 : 500, color: active ? "var(--c-optimal)" : "var(--ink)", fontSize: 14, flex: 1 }}>
                    {e.compound}
                  </span>
                  {pending && (
                    <span style={{ fontSize: 10, padding: "2px 6px", borderRadius: 999, background: "var(--c-borderline-soft)", color: "var(--c-borderline)", fontWeight: 600 }}>⚠ review</span>
                  )}
                  {alerts > 0 && (
                    <span style={{ fontSize: 10, padding: "2px 6px", borderRadius: 999, background: "var(--c-atrisk-soft)", color: "var(--c-atrisk)", fontWeight: 600 }}>⚠ {alerts} alert{alerts > 1 ? "s" : ""}</span>
                  )}
                </div>
                {(e.use_cases as unknown as UseCase[]).length > 0 && (
                  <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>
                    {(e.use_cases as unknown as UseCase[]).slice(0, 2).map(u => u.label).join(" · ")}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Detail ── */}
      {selected ? (
        <SupplementDetail key={selected.id} entry={selected} onChanged={load} onDeleted={() => { setView({ kind: "empty" }); load(); }} />
      ) : (
        <div className="cms-card" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-4)", fontSize: 14 }}>
          Select a supplement to edit
        </div>
      )}
    </div>
  );
}

// ── Detail panel ─────────────────────────────────────────────────────────────

const SECTIONS = [
  { id: "nsec-details", label: "Details" },
  { id: "nsec-forms", label: "Forms" },
  { id: "nsec-usecases", label: "Use Cases" },
  { id: "nsec-intake", label: "Intake Guidance" },
  { id: "nsec-synergies", label: "Synergies" },
  { id: "nsec-contra", label: "Contraindications" },
  { id: "nsec-alerts", label: "Brand Alerts" },
  { id: "nsec-notes", label: "Notes" },
];

function SupplementDetail({ entry, onChanged, onDeleted }: {
  entry: SupplementLibraryEntry;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(150);
  useEffect(() => { if (headerRef.current) setOffset(headerRef.current.offsetHeight); }, [entry.id]);
  const { activeId, scrollTo } = useScrollSpy(scrollRef, SECTIONS.map(s => s.id), offset);

  const parseArr = <T,>(v: unknown): T[] => {
    if (Array.isArray(v)) return v as T[];
    try { const p = JSON.parse(v as string); return Array.isArray(p) ? p : []; } catch { return []; }
  };

  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [enrichBusy, setEnrichBusy] = useState(false);
  const [enrichNote, setEnrichNote] = useState("");
  const [approveBusy, setApproveBusy] = useState(false);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [form, setForm] = useState({
    compound: entry.compound,
    rda_display: entry.rda_display ?? "",
    ul_display: entry.ul_display ?? "",
    ul_mg: entry.ul_mg != null ? String(entry.ul_mg) : "",
    absorption_window_mg: entry.absorption_window_mg != null ? String(entry.absorption_window_mg) : "",
    form_recommendation: entry.form_recommendation ?? "",
    cms_notes: entry.cms_notes ?? "",
  });
  const [forms, setForms] = useState<FormVariant[]>(parseArr<FormVariant>(entry.forms));
  const [useCases, setUseCases] = useState<UseCase[]>(parseArr<UseCase>(entry.use_cases));
  const [intakeGuidance, setIntakeGuidance] = useState<IntakeRule[]>(parseArr<IntakeRule>(entry.intake_guidance));
  const [synergies, setSynergies] = useState<NutrientRelation[]>(parseArr<NutrientRelation>(entry.synergies));
  const [antagonists, setAntagonists] = useState<NutrientRelation[]>(parseArr<NutrientRelation>(entry.antagonists));
  const [contraindications, setContraindications] = useState<ContraEntry[]>(parseArr<ContraEntry>(entry.contraindications));
  const [brandAlerts, setBrandAlerts] = useState<BrandAlert[]>(parseArr<BrandAlert>(entry.brand_alerts));
  const [guidelines, setGuidelines] = useState<DoseGuideline[]>(parseArr<DoseGuideline>(entry.dosing_guidelines));

  useEffect(() => {
    setForm({ compound: entry.compound, rda_display: entry.rda_display ?? "", ul_display: entry.ul_display ?? "", ul_mg: entry.ul_mg != null ? String(entry.ul_mg) : "", absorption_window_mg: entry.absorption_window_mg != null ? String(entry.absorption_window_mg) : "", form_recommendation: entry.form_recommendation ?? "", cms_notes: entry.cms_notes ?? "" });
    setForms(parseArr<FormVariant>(entry.forms));
    setUseCases(parseArr<UseCase>(entry.use_cases));
    setIntakeGuidance(parseArr<IntakeRule>(entry.intake_guidance));
    setSynergies(parseArr<NutrientRelation>(entry.synergies));
    setAntagonists(parseArr<NutrientRelation>(entry.antagonists));
    setContraindications(parseArr<ContraEntry>(entry.contraindications));
    setBrandAlerts(parseArr<BrandAlert>(entry.brand_alerts));
    setGuidelines(parseArr<DoseGuideline>(entry.dosing_guidelines));
    setStatus("idle");
  }, [entry.id]);

  async function persist(patch: Record<string, unknown>) {
    setStatus("saving");
    await fetch(`/api/supplement-library/${entry.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
    });
    setStatus("saved");
    onChanged();
  }

  function queueSave(patch: Record<string, unknown>) {
    setStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => persist(patch), 700);
  }

  function setField<K extends keyof typeof form>(k: K, v: string) {
    const next = { ...form, [k]: v };
    setForm(next);
    queueSave({
      ...next,
      ul_mg: next.ul_mg ? parseFloat(next.ul_mg) : null,
      absorption_window_mg: next.absorption_window_mg ? parseFloat(next.absorption_window_mg) : null,
      dosing_guidelines: guidelines,
      forms, use_cases: useCases, intake_guidance: intakeGuidance,
      synergies, antagonists, contraindications,
    });
  }

  function saveArrays(patch: { dosing_guidelines?: DoseGuideline[]; forms?: FormVariant[]; use_cases?: UseCase[]; intake_guidance?: IntakeRule[]; synergies?: NutrientRelation[]; antagonists?: NutrientRelation[]; contraindications?: ContraEntry[] }) {
    queueSave({
      compound: form.compound, rda_display: form.rda_display || null, ul_display: form.ul_display || null,
      ul_mg: form.ul_mg ? parseFloat(form.ul_mg) : null,
      absorption_window_mg: form.absorption_window_mg ? parseFloat(form.absorption_window_mg) : null,
      form_recommendation: form.form_recommendation || null, cms_notes: form.cms_notes || null,
      dosing_guidelines: patch.dosing_guidelines ?? guidelines,
      forms: patch.forms ?? forms,
      use_cases: patch.use_cases ?? useCases,
      intake_guidance: patch.intake_guidance ?? intakeGuidance,
      synergies: patch.synergies ?? synergies,
      antagonists: patch.antagonists ?? antagonists,
      contraindications: patch.contraindications ?? contraindications,
    });
  }

  function updateGuidelines(next: DoseGuideline[]) { setGuidelines(next); saveArrays({ dosing_guidelines: next }); }
  function updateForms(next: FormVariant[]) { setForms(next); saveArrays({ forms: next }); }
  function updateUseCases(next: UseCase[]) { setUseCases(next); saveArrays({ use_cases: next }); }
  function updateIntake(next: IntakeRule[]) { setIntakeGuidance(next); saveArrays({ intake_guidance: next }); }
  function updateSynergies(next: NutrientRelation[]) { setSynergies(next); saveArrays({ synergies: next }); }
  function updateAntagonists(next: NutrientRelation[]) { setAntagonists(next); saveArrays({ antagonists: next }); }
  function updateContraindications(next: ContraEntry[]) { setContraindications(next); saveArrays({ contraindications: next }); }

  async function enrich() {
    setEnrichBusy(true);
    setEnrichNote("Enriching from NIH ODS, EFSA, and other authoritative sources…");
    const r = await fetch(`/api/supplement-library/${entry.id}/enrich`, { method: "POST" });
    const j = await r.json();
    setEnrichNote(j.ok ? "Enriched — data loaded. Review and approve." : `Error: ${j.reason ?? "unknown"}`);
    setEnrichBusy(false);
    onChanged();
  }

  async function approve() {
    setApproveBusy(true);
    setGeminiAuthError(false);
    const r = await fetch(`/api/supplement-library/${entry.id}/review`, { method: "POST" });
    const j = await r.json();
    if (j.geminiAuthError) {
      setGeminiAuthError(true);
      setClaudeAvailable(j.claudeAvailable ?? false);
    }
    setApproveBusy(false);
    onChanged();
  }

  async function reauth() {
    setReauthing(true);
    await fetch("/api/auth/gemini-reauth", { method: "POST" });
    setReauthing(false);
    setGeminiAuthError(false);
  }

  async function del() {
    if (!confirm(`Delete "${entry.compound}" from the Nutrition Library? This cannot be undone.`)) return;
    await fetch(`/api/supplement-library/${entry.id}`, { method: "DELETE" });
    onDeleted();
  }

  async function addBrandAlertForm(alert: BrandAlert) {
    await fetch(`/api/supplement-library/${entry.id}/brand-alerts`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(alert),
    });
    onChanged();
    const res = await fetch(`/api/supplement-library/${entry.id}`);
    const j = await res.json();
    if (j.entry) {
      const raw = j.entry.brand_alerts;
      const parsed = Array.isArray(raw) ? raw : JSON.parse((raw as string) || "[]");
      setBrandAlerts(Array.isArray(parsed) ? parsed : []);
    }
  }

  async function removeBrandAlertAt(idx: number) {
    await fetch(`/api/supplement-library/${entry.id}/brand-alerts?idx=${idx}`, { method: "DELETE" });
    const next = [...brandAlerts];
    next.splice(idx, 1);
    setBrandAlerts(next);
  }

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const isPending = entry.enrichment_reviewed === 0 && !!entry.enrichment_source;

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
      <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", position: "relative" }}>
        {/* Sticky header */}
        <div ref={headerRef} style={{ position: "sticky", top: 0, zIndex: 5, background: "var(--bg)", paddingBottom: 16 }}>
          <div className="cms-card" style={{ padding: "20px 24px 14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                {isPending && (
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--c-borderline)", background: "var(--c-borderline-soft)", padding: "2px 10px", borderRadius: 999, display: "inline-block", marginBottom: 6 }}>⚠ Needs Review</span>
                )}
                <h2 style={{ fontSize: 30, fontFamily: "var(--font-serif, 'Instrument Serif', serif)", margin: "0 0 2px", color: "var(--c-optimal)" }}>{form.compound || "Untitled"}</h2>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-3)" }}>Supplement Library</div>
              </div>
              <div style={{ display: "flex", gap: 8, flexDirection: "column", alignItems: "flex-end" }}>
                <div style={{ display: "flex", gap: 8 }}>
                  <button onClick={enrich} disabled={enrichBusy} style={{ ...ghostBtn, fontSize: 12 }}>
                    {enrichBusy ? "Enriching…" : "Enrich"}
                  </button>
                  {isPending && (
                    <button onClick={approve} disabled={approveBusy} style={{ ...pillBtn, fontSize: 12 }}>
                      {approveBusy ? "Approving…" : "Approve"}
                    </button>
                  )}
                  <button onClick={del} style={{ ...ghostBtn, color: "var(--c-atrisk)", fontSize: 12 }}>Delete</button>
                </div>
                {enrichNote && <div style={{ fontSize: 11, color: "var(--ink-3)", textAlign: "right" }}>{enrichNote}</div>}
                {geminiAuthError && (
                  <div style={{ marginTop: 6, padding: "8px 12px", background: "var(--surface-2, #f8f8f8)", borderRadius: 8, borderLeft: "3px solid var(--c-borderline)", fontSize: 11, display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontWeight: 600 }}>🔑 Gemini credentials expired</span>
                    <span style={{ color: "var(--ink-3)" }}>
                      Condition patterns were generated using {claudeAvailable ? "Claude as fallback" : "keyword matching"}.{" "}
                      Re-authenticate to use Gemini for future approvals.
                    </span>
                    <button onClick={reauth} disabled={reauthing} style={{ ...ghostBtn, fontSize: 11, alignSelf: "flex-start", marginTop: 2 }}>
                      {reauthing ? "Opening browser…" : "Re-authenticate Gemini"}
                    </button>
                  </div>
                )}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
              {SECTIONS.map(s => (
                <button key={s.id} onClick={() => scrollTo(s.id)} className={`cms-tab ${activeId === s.id ? "active" : ""}`}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Details */}
        <section id="nsec-details" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Details</div>
          <div className="cms-2col" style={{ marginBottom: 20 }}>
            <Field label="Compound name"><input style={inputStyle} value={form.compound} onChange={e => setField("compound", e.target.value)} /></Field>
            <div />
            <Field label="Upper Limit (display)"><input style={inputStyle} placeholder="e.g. 2,500 mg/day (NIH FNB)" value={form.ul_display} onChange={e => setField("ul_display", e.target.value)} /></Field>
            <Field label="UL numeric (mg, for comparison)"><input style={inputStyle} type="number" placeholder="e.g. 2500" value={form.ul_mg} onChange={e => setField("ul_mg", e.target.value)} /></Field>
            <Field label="Absorption window per dose (mg)"><input style={inputStyle} type="number" placeholder="e.g. 500 for calcium" value={form.absorption_window_mg} onChange={e => setField("absorption_window_mg", e.target.value)} /></Field>
          </div>
          <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase" as const, letterSpacing: "0.07em", color: "var(--ink-3)", marginBottom: 10 }}>Dosing Guidelines</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>Each guideline is a dose that applies only when its conditions match the user. Leave conditions empty for an always-on baseline. Situational doses (biomarker / condition / treatment) surface only at strong/moderate evidence. Used by the dosage insight engine.</p>
          <DosingGuidelinesTable guidelines={guidelines} onChange={updateGuidelines} />
          <Field label="Dose display note (optional — shown in drawer if no guidelines)">
            <input style={{ ...inputStyle, marginTop: 12 }} placeholder="e.g. 1,000–1,200 mg/day (adult females)" value={form.rda_display} onChange={e => setField("rda_display", e.target.value)} />
          </Field>
        </section>

        {/* Forms */}
        <section id="nsec-forms" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Forms</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>Common forms, elemental %, and absorption quality.</p>
          <FormsTable forms={forms} onChange={updateForms} />
          <Field label="Form recommendation (prose)">
            <textarea style={{ ...inputStyle, resize: "vertical" }} rows={3} value={form.form_recommendation} onChange={e => setField("form_recommendation", e.target.value)} placeholder="e.g. Glycinate or malate preferred — better absorbed than oxide with fewer GI effects." />
          </Field>
        </section>

        {/* Use Cases */}
        <section id="nsec-usecases" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Use Cases</div>
          <UseCasesTable useCases={useCases} onChange={updateUseCases} />
        </section>

        {/* Intake Guidance */}
        <section id="nsec-intake" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Intake Guidance</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>Timing, food co-administration, temperature, beverage interactions.</p>
          <IntakeTable rules={intakeGuidance} onChange={updateIntake} />
        </section>

        {/* Synergies & Antagonists */}
        <section id="nsec-synergies" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Synergies & Antagonists</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--c-optimal)", marginBottom: 10 }}>Synergies (helps)</div>
              <RelationTable relations={synergies} kind="synergy" onChange={updateSynergies} />
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--c-atrisk)", marginBottom: 10 }}>Antagonists (competes)</div>
              <RelationTable relations={antagonists} kind="antagonist" onChange={updateAntagonists} />
            </div>
          </div>
        </section>

        {/* Contraindications */}
        <section id="nsec-contra" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Contraindications</div>
          <ContraTable contraindications={contraindications} onChange={updateContraindications} />
        </section>

        {/* Brand Alerts */}
        <section id="nsec-alerts" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Brand Alerts</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>
            Manually curated — FDA recalls, ConsumerLab contamination findings, adverse event clusters. LLM does not populate this section.
          </p>
          <BrandAlertsTable alerts={brandAlerts} onAdd={addBrandAlertForm} onRemove={removeBrandAlertAt} />
        </section>

        {/* CMS Notes */}
        <section id="nsec-notes" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset, minHeight: 220 }}>
          <div className="cms-sectitle">CMS Notes</div>
          <Field label="Internal notes">
            <textarea style={{ ...inputStyle, resize: "vertical", minHeight: 120 }} rows={5} value={form.cms_notes} onChange={e => setField("cms_notes", e.target.value)} placeholder="Admin notes, source links, curation decisions…" />
          </Field>
        </section>

        {/* Save bar */}
        <div className="cms-savebar">
          <div>
            <span style={{ fontSize: 12, color: status === "saved" ? "var(--c-optimal)" : "var(--ink-3)" }}>
              {status === "saving" ? "Saving…" : status === "saved" ? "Saved ✓" : "Auto-saves as you type"}
            </span>
            <button onClick={() => { if (timer.current) clearTimeout(timer.current); persist({ compound: form.compound, rda_display: form.rda_display || null, ul_display: form.ul_display || null, ul_mg: form.ul_mg ? parseFloat(form.ul_mg) : null, absorption_window_mg: form.absorption_window_mg ? parseFloat(form.absorption_window_mg) : null, form_recommendation: form.form_recommendation || null, cms_notes: form.cms_notes || null, forms, use_cases: useCases, intake_guidance: intakeGuidance, synergies, antagonists, contraindications }); }} className="cms-pill">Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Sub-tables ────────────────────────────────────────────────────────────────

function FormsTable({ forms, onChange }: { forms: FormVariant[]; onChange: (f: FormVariant[]) => void }) {
  const [newForm, setNewForm] = useState({ form: "", elemental_pct: "", recommended: false, absorption_note: "" });

  function update(idx: number, patch: Partial<FormVariant>) {
    const next = forms.map((f, i) => i === idx ? { ...f, ...patch } : f);
    onChange(next);
  }
  function remove(idx: number) { onChange(forms.filter((_, i) => i !== idx)); }
  function add() {
    if (!newForm.form.trim()) return;
    onChange([...forms, { form: newForm.form.trim(), elemental_pct: newForm.elemental_pct ? parseFloat(newForm.elemental_pct) : null, recommended: newForm.recommended, absorption_note: newForm.absorption_note.trim() }]);
    setNewForm({ form: "", elemental_pct: "", recommended: false, absorption_note: "" });
  }

  return (
    <div style={{ marginBottom: 16 }}>
      {forms.length > 0 && (
        <div style={{ borderRadius: 6, border: "1px solid var(--hair)", overflow: "hidden", marginBottom: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 0.8fr 0.7fr 2fr 0.4fr", gap: 6, padding: "7px 10px", background: "var(--surface)", fontSize: 10, textTransform: "uppercase" as const, color: "var(--ink-3)", fontWeight: 500, borderBottom: "1px solid var(--hair)" }}>
            {["Form", "Elemental %", "Recommended", "Absorption note", ""].map((h, i) => <div key={i}>{h}</div>)}
          </div>
          {forms.map((f, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "2fr 0.8fr 0.7fr 2fr 0.4fr", gap: 6, padding: "8px 10px", alignItems: "center", borderBottom: "1px solid var(--hair)" }}>
              <input value={f.form} onChange={e => update(i, { form: e.target.value })} style={smallInput} />
              <input value={f.elemental_pct != null ? String(f.elemental_pct) : ""} type="number" onChange={e => update(i, { elemental_pct: e.target.value ? parseFloat(e.target.value) : null })} style={smallInput} placeholder="%" />
              <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                <input type="checkbox" checked={f.recommended} onChange={e => update(i, { recommended: e.target.checked })} />
                <span>{f.recommended ? "Yes" : "No"}</span>
              </label>
              <input value={f.absorption_note} onChange={e => update(i, { absorption_note: e.target.value })} style={smallInput} />
              <button onClick={() => remove(i)} style={chipRemoveBtn}>×</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "2fr 0.8fr 0.7fr 2fr 0.4fr", gap: 6, alignItems: "center" }}>
        <input placeholder="Form name…" value={newForm.form} onChange={e => setNewForm(p => ({ ...p, form: e.target.value }))} style={smallInput} />
        <input placeholder="%" type="number" value={newForm.elemental_pct} onChange={e => setNewForm(p => ({ ...p, elemental_pct: e.target.value }))} style={smallInput} />
        <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
          <input type="checkbox" checked={newForm.recommended} onChange={e => setNewForm(p => ({ ...p, recommended: e.target.checked }))} />
          <span>Best</span>
        </label>
        <input placeholder="Absorption note…" value={newForm.absorption_note} onChange={e => setNewForm(p => ({ ...p, absorption_note: e.target.value }))} style={smallInput} />
        <button onClick={add} style={{ ...pillBtn, padding: "7px 10px", fontSize: 12 }}>+</button>
      </div>
    </div>
  );
}

function UseCasesTable({ useCases, onChange }: { useCases: UseCase[]; onChange: (u: UseCase[]) => void }) {
  const [newLabel, setNewLabel] = useState("");
  const [newEvidence, setNewEvidence] = useState<UseCase["evidence"]>("moderate");
  const evidences: UseCase["evidence"][] = ["strong", "moderate", "weak", "emerging"];
  const evidenceColors: Record<UseCase["evidence"], string> = { strong: "var(--c-optimal)", moderate: "var(--c-borderline)", weak: "var(--ink-3)", emerging: "var(--c-atrisk)" };

  function remove(idx: number) { onChange(useCases.filter((_, i) => i !== idx)); }
  function add() {
    if (!newLabel.trim()) return;
    onChange([...useCases, { label: newLabel.trim(), evidence: newEvidence }]);
    setNewLabel("");
  }
  function updateEvidence(idx: number, evidence: UseCase["evidence"]) {
    onChange(useCases.map((u, i) => i === idx ? { ...u, evidence } : u));
  }

  return (
    <div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        {useCases.map((u, i) => (
          <span key={i} style={{ ...chipStyle, gap: 4, flexDirection: "column", alignItems: "flex-start", padding: "6px 12px" }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span style={{ fontWeight: 500 }}>{u.label}</span>
              <button onClick={() => remove(i)} style={chipRemoveBtn}>×</button>
            </div>
            <select value={u.evidence} onChange={e => updateEvidence(i, e.target.value as UseCase["evidence"])}
              style={{ fontSize: 10, border: "none", background: "transparent", color: evidenceColors[u.evidence], fontWeight: 600, cursor: "pointer", padding: 0 }}>
              {evidences.map(ev => <option key={ev} value={ev}>{ev}</option>)}
            </select>
          </span>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <input placeholder="Use case label…" value={newLabel} onChange={e => setNewLabel(e.target.value)} onKeyDown={e => e.key === "Enter" && add()} style={{ ...smallInput, flex: 2 }} />
        <select value={newEvidence} onChange={e => setNewEvidence(e.target.value as UseCase["evidence"])} style={{ ...smallInput, flex: 1 }}>
          {evidences.map(ev => <option key={ev} value={ev}>{ev}</option>)}
        </select>
        <button onClick={add} style={pillBtn}>Add</button>
      </div>
    </div>
  );
}

function IntakeTable({ rules, onChange }: { rules: IntakeRule[]; onChange: (r: IntakeRule[]) => void }) {
  const [newRule, setNewRule] = useState({ rule: "", reason: "" });
  function remove(idx: number) { onChange(rules.filter((_, i) => i !== idx)); }
  function update(idx: number, patch: Partial<IntakeRule>) { onChange(rules.map((r, i) => i === idx ? { ...r, ...patch } : r)); }
  function add() {
    if (!newRule.rule.trim()) return;
    onChange([...rules, { rule: newRule.rule.trim(), reason: newRule.reason.trim() }]);
    setNewRule({ rule: "", reason: "" });
  }

  return (
    <div>
      {rules.length > 0 && (
        <div style={{ borderRadius: 6, border: "1px solid var(--hair)", overflow: "hidden", marginBottom: 10 }}>
          {rules.map((r, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 0.3fr", gap: 8, padding: "8px 10px", borderBottom: "1px solid var(--hair)", alignItems: "center" }}>
              <input value={r.rule} onChange={e => update(i, { rule: e.target.value })} style={smallInput} placeholder="Rule…" />
              <input value={r.reason} onChange={e => update(i, { reason: e.target.value })} style={smallInput} placeholder="Reason…" />
              <button onClick={() => remove(i)} style={chipRemoveBtn}>×</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 0.3fr", gap: 8, alignItems: "center" }}>
        <input placeholder="Rule (e.g. Take with fatty meal)" value={newRule.rule} onChange={e => setNewRule(p => ({ ...p, rule: e.target.value }))} style={smallInput} />
        <input placeholder="Reason…" value={newRule.reason} onChange={e => setNewRule(p => ({ ...p, reason: e.target.value }))} style={smallInput} />
        <button onClick={add} style={{ ...pillBtn, padding: "7px 10px", fontSize: 12 }}>+</button>
      </div>
    </div>
  );
}

function RelationTable({ relations, kind, onChange }: { relations: NutrientRelation[]; kind: "synergy" | "antagonist"; onChange: (r: NutrientRelation[]) => void }) {
  const [newCompound, setNewCompound] = useState("");
  const [newNote, setNewNote] = useState("");
  function remove(idx: number) { onChange(relations.filter((_, i) => i !== idx)); }
  function add() {
    if (!newCompound.trim()) return;
    const item: NutrientRelation = kind === "synergy"
      ? { compound: newCompound.trim(), benefit: newNote.trim() || undefined }
      : { compound: newCompound.trim(), effect: newNote.trim() || undefined };
    onChange([...relations, item]);
    setNewCompound(""); setNewNote("");
  }
  const noteField = kind === "synergy" ? "benefit" : "effect";

  return (
    <div>
      {relations.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 6, padding: "6px 0", borderBottom: "1px solid var(--hair)", alignItems: "flex-start" }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 500 }}>{r.compound}</div>
            {(r.benefit ?? r.effect) && <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>{r.benefit ?? r.effect}</div>}
          </div>
          <button onClick={() => remove(i)} style={{ ...chipRemoveBtn, color: "var(--ink-3)" }}>×</button>
        </div>
      ))}
      <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
        <input placeholder="Compound…" value={newCompound} onChange={e => setNewCompound(e.target.value)} style={{ ...smallInput, flex: 1 }} />
        <input placeholder={`${noteField}…`} value={newNote} onChange={e => setNewNote(e.target.value)} style={{ ...smallInput, flex: 1.5 }} />
        <button onClick={add} style={{ ...pillBtn, padding: "7px 10px", fontSize: 12 }}>+</button>
      </div>
    </div>
  );
}

function ContraTable({ contraindications, onChange }: { contraindications: ContraEntry[]; onChange: (c: ContraEntry[]) => void }) {
  const [newRow, setNewRow] = useState({ condition: "", note: "", severity: "caution" as ContraEntry["severity"] });
  function remove(idx: number) { onChange(contraindications.filter((_, i) => i !== idx)); }
  function add() {
    if (!newRow.condition.trim()) return;
    onChange([...contraindications, { condition: newRow.condition.trim(), note: newRow.note.trim(), severity: newRow.severity }]);
    setNewRow({ condition: "", note: "", severity: "caution" });
  }
  const sevColor: Record<ContraEntry["severity"], string> = { contra: "var(--c-atrisk)", warning: "var(--c-atrisk)", caution: "var(--c-borderline)", info: "var(--ink-3)" };

  return (
    <div>
      {contraindications.length > 0 && (
        <div style={{ borderRadius: 6, border: "1px solid var(--hair)", overflow: "hidden", marginBottom: 10 }}>
          {contraindications.map((c, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1.5fr 2fr 0.8fr 0.3fr", gap: 8, padding: "8px 10px", borderBottom: "1px solid var(--hair)", alignItems: "center" }}>
              <span style={{ fontSize: 13, fontWeight: 500 }}>{c.condition}</span>
              <span style={{ fontSize: 12, color: "var(--ink-3)" }}>{c.note}</span>
              <span style={{ fontSize: 11, fontWeight: 600, color: sevColor[c.severity] }}>{c.severity}</span>
              <button onClick={() => remove(i)} style={chipRemoveBtn}>×</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1.5fr 2fr 0.8fr 0.3fr", gap: 8, alignItems: "center" }}>
        <input placeholder="Condition…" value={newRow.condition} onChange={e => setNewRow(p => ({ ...p, condition: e.target.value }))} style={smallInput} />
        <input placeholder="Note (advisory language)…" value={newRow.note} onChange={e => setNewRow(p => ({ ...p, note: e.target.value }))} style={smallInput} />
        <select value={newRow.severity} onChange={e => setNewRow(p => ({ ...p, severity: e.target.value as ContraEntry["severity"] }))} style={smallInput}>
          <option value="contra">contra</option>
          <option value="warning">warning</option>
          <option value="caution">caution</option>
          <option value="info">info</option>
        </select>
        <button onClick={add} style={{ ...pillBtn, padding: "7px 10px", fontSize: 12 }}>+</button>
      </div>
    </div>
  );
}

function BrandAlertsTable({ alerts, onAdd, onRemove }: { alerts: BrandAlert[]; onAdd: (a: BrandAlert) => Promise<void>; onRemove: (idx: number) => void }) {
  const [adding, setAdding] = useState(false);
  const [newAlert, setNewAlert] = useState({ brand: "", date: "", type: "recall" as BrandAlert["type"], note: "", source: "" });
  const [saving, setSaving] = useState(false);
  const typeColors: Record<BrandAlert["type"], string> = { recall: "var(--c-atrisk)", contamination: "var(--c-atrisk)", complaint: "var(--c-borderline)", advisory: "var(--ink-3)" };

  async function add() {
    if (!newAlert.brand.trim() || !newAlert.note.trim()) return;
    setSaving(true);
    await onAdd({ ...newAlert, brand: newAlert.brand.trim(), note: newAlert.note.trim(), date: newAlert.date || new Date().toISOString().slice(0, 10), source: newAlert.source.trim() });
    setSaving(false);
    setAdding(false);
    setNewAlert({ brand: "", date: "", type: "recall", note: "", source: "" });
  }

  return (
    <div>
      {alerts.length === 0 && !adding && (
        <div style={{ fontSize: 12, color: "var(--ink-3)", marginBottom: 12, padding: "10px 12px", background: "var(--surface)", borderRadius: 6 }}>No brand alerts recorded.</div>
      )}
      {alerts.map((a, i) => (
        <div key={i} style={{ padding: "10px 14px", border: "1px solid var(--hair)", borderRadius: 8, marginBottom: 8, background: "var(--surface)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
            <div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{a.brand}</span>
                <span style={{ fontSize: 10, padding: "2px 7px", borderRadius: 999, background: "var(--surface-2)", color: typeColors[a.type], fontWeight: 600 }}>{a.type}</span>
                <span style={{ fontSize: 11, color: "var(--ink-3)" }}>{a.date}</span>
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-2)" }}>{a.note}</div>
              {a.source && <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>Source: {a.source}</div>}
            </div>
            <button onClick={() => onRemove(i)} style={{ ...ghostBtn, padding: "4px 10px", fontSize: 12, color: "var(--c-atrisk)" }}>Remove</button>
          </div>
        </div>
      ))}
      {adding ? (
        <div style={{ padding: "14px 16px", border: "1px dashed var(--hair)", borderRadius: 8, display: "flex", flexDirection: "column" as const, gap: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
            <Field label="Brand"><input placeholder="e.g. Caltrate" value={newAlert.brand} onChange={e => setNewAlert(p => ({ ...p, brand: e.target.value }))} style={smallInput} /></Field>
            <Field label="Date"><input type="date" value={newAlert.date} onChange={e => setNewAlert(p => ({ ...p, date: e.target.value }))} style={smallInput} /></Field>
            <Field label="Type">
              <select value={newAlert.type} onChange={e => setNewAlert(p => ({ ...p, type: e.target.value as BrandAlert["type"] }))} style={smallInput}>
                <option value="recall">recall</option>
                <option value="contamination">contamination</option>
                <option value="complaint">complaint</option>
                <option value="advisory">advisory</option>
              </select>
            </Field>
          </div>
          <Field label="Note"><textarea rows={3} placeholder="Details…" value={newAlert.note} onChange={e => setNewAlert(p => ({ ...p, note: e.target.value }))} style={{ ...smallInput, width: "100%", resize: "vertical" }} /></Field>
          <Field label="Source URL (optional)"><input placeholder="https://…" value={newAlert.source} onChange={e => setNewAlert(p => ({ ...p, source: e.target.value }))} style={smallInput} /></Field>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={add} disabled={saving || !newAlert.brand || !newAlert.note} style={{ ...pillBtn, opacity: (!newAlert.brand || !newAlert.note || saving) ? 0.5 : 1 }}>{saving ? "Saving…" : "Add Alert"}</button>
            <button onClick={() => setAdding(false)} style={ghostBtn}>Cancel</button>
          </div>
        </div>
      ) : (
        <button onClick={() => setAdding(true)} style={ghostBtn}>+ Add brand alert</button>
      )}
    </div>
  );
}

// ── Shared components + styles ────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 18 }}>
      <label style={{ display: "block", fontSize: 11, textTransform: "uppercase" as const, letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 8 }}>{label}</label>
      {children}
    </div>
  );
}

const sectionStyle: React.CSSProperties = { padding: "28px 24px 24px", marginBottom: 16 };
// ── Dosing Guidelines Table (predicate editor) ────────────────────────────────

const DOSE_KINDS: DoseGuideline["kind"][] = ["rda", "ai", "general", "repletion", "maintenance", "therapeutic", "performance"];
const DOSE_UNITS: DoseGuideline["unit"][] = ["mg", "mcg", "IU", "g"];
const EVIDENCE_LEVELS: DoseGuideline["evidence"][] = ["strong", "moderate", "weak", "emerging"];
const PROTOCOL_PHASES: Array<{ value: string; label: string }> = [
  { value: "", label: "—" }, { value: "loading", label: "Loading" }, { value: "maintenance", label: "Maintenance" },
];
const DOSE_FACTORS: DoseFactor[] = ["age", "sex", "life_stage", "weight_kg", "biomarker", "active_condition", "active_treatment", "goal", "active_symptom", "reported_side_effect"];
const DOSE_OPS: DoseOp[] = ["eq", "lt", "lte", "gt", "gte", "between", "matches", "present"];

const cellStyle: React.CSSProperties = { padding: "5px 6px", border: "1px solid var(--hair)", borderRadius: 4, background: "var(--surface)", color: "var(--ink)", fontSize: 12, outline: "none", width: "100%" };
const numCell: React.CSSProperties = { ...cellStyle, fontFamily: "'JetBrains Mono', monospace" };

function emptyGuideline(): DoseGuideline {
  return { label: null, kind: "general", evidence: "moderate", conditions: [], dose_min: null, dose_max: null, dose_per_kg: null, unit: "mg", ul: null, protocol_phase: null, protocol_note: null, rationale: null };
}

function num(s: string): number | null { return s === "" ? null : parseFloat(s); }
function numStr(v: number | null): string { return v != null ? String(v) : ""; }

function PredicateEditor({ predicate, onChange, onRemove }: { predicate: DosePredicate; onChange: (p: DosePredicate) => void; onRemove: () => void }) {
  const p = predicate;
  const needsKey = p.factor === "biomarker" || p.factor === "active_treatment" || p.factor === "goal";
  const isNumeric = p.factor === "age" || p.factor === "weight_kg" || p.factor === "biomarker";
  const between = p.op === "between";
  const rangeVal = Array.isArray(p.value) ? p.value : [null, null];

  return (
    <div style={{ display: "flex", gap: 5, alignItems: "center", marginBottom: 5 }}>
      <select value={p.factor} onChange={e => onChange({ ...p, factor: e.target.value as DoseFactor })} style={{ ...cellStyle, flex: 1.3 }}>
        {DOSE_FACTORS.map(f => <option key={f} value={f}>{f}</option>)}
      </select>
      {needsKey && (
        <input value={p.key ?? ""} onChange={e => onChange({ ...p, key: e.target.value || null })} placeholder="key" style={{ ...cellStyle, flex: 1 }} />
      )}
      <select value={p.op} onChange={e => onChange({ ...p, op: e.target.value as DoseOp })} style={{ ...cellStyle, flex: 0.9 }}>
        {DOSE_OPS.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
      {p.op === "present" ? (
        <div style={{ flex: 1.2 }} />
      ) : between ? (
        <div style={{ display: "flex", gap: 4, flex: 1.2 }}>
          <input type="number" value={rangeVal[0] ?? ""} onChange={e => onChange({ ...p, value: [num(e.target.value) ?? 0, rangeVal[1] ?? 0] })} style={numCell} placeholder="min" />
          <input type="number" value={rangeVal[1] ?? ""} onChange={e => onChange({ ...p, value: [rangeVal[0] ?? 0, num(e.target.value) ?? 0] })} style={numCell} placeholder="max" />
        </div>
      ) : (
        <input
          type={isNumeric ? "number" : "text"}
          value={typeof p.value === "number" || typeof p.value === "string" ? String(p.value) : ""}
          onChange={e => onChange({ ...p, value: isNumeric ? num(e.target.value) : e.target.value })}
          placeholder={isNumeric ? "value" : "text / regex"}
          style={{ ...(isNumeric ? numCell : cellStyle), flex: 1.2 }}
        />
      )}
      <button onClick={onRemove} style={{ background: "transparent", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: 14, padding: "0 4px" }}>×</button>
    </div>
  );
}

function DosingGuidelinesTable({ guidelines, onChange }: { guidelines: DoseGuideline[]; onChange: (g: DoseGuideline[]) => void }) {
  function update(idx: number, patch: Partial<DoseGuideline>) {
    onChange(guidelines.map((g, i) => i === idx ? { ...g, ...patch } : g));
  }
  function updatePredicate(gi: number, pi: number, next: DosePredicate) {
    update(gi, { conditions: guidelines[gi].conditions.map((p, i) => i === pi ? next : p) });
  }

  return (
    <div style={{ marginBottom: 8, display: "flex", flexDirection: "column", gap: 10 }}>
      {guidelines.map((g, gi) => (
        <div key={gi} style={{ border: "1px solid var(--hair)", borderRadius: 8, padding: "10px 12px", background: "var(--surface)" }}>
          {/* Line 1: kind / evidence / doses / unit / ul */}
          <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
            <select value={g.kind} onChange={e => update(gi, { kind: e.target.value as DoseGuideline["kind"] })} style={{ ...cellStyle, flex: 1.2 }}>
              {DOSE_KINDS.map(k => <option key={k} value={k}>{k}</option>)}
            </select>
            <select value={g.evidence} onChange={e => update(gi, { evidence: e.target.value as DoseGuideline["evidence"] })} style={{ ...cellStyle, flex: 1 }}>
              {EVIDENCE_LEVELS.map(ev => <option key={ev} value={ev}>{ev}</option>)}
            </select>
            <input type="number" value={numStr(g.dose_min)} onChange={e => update(gi, { dose_min: num(e.target.value) })} placeholder="min" style={{ ...numCell, flex: 0.8 }} />
            <input type="number" value={numStr(g.dose_max)} onChange={e => update(gi, { dose_max: num(e.target.value) })} placeholder="max" style={{ ...numCell, flex: 0.8 }} />
            <select value={g.unit} onChange={e => update(gi, { unit: e.target.value as DoseGuideline["unit"] })} style={{ ...cellStyle, flex: 0.7 }}>
              {DOSE_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
            <input type="number" value={numStr(g.dose_per_kg)} onChange={e => update(gi, { dose_per_kg: num(e.target.value) })} placeholder="/kg" style={{ ...numCell, flex: 0.7 }} />
            <input type="number" value={numStr(g.ul)} onChange={e => update(gi, { ul: num(e.target.value) })} placeholder="UL" style={{ ...numCell, flex: 0.7 }} />
            <button onClick={() => onChange(guidelines.filter((_, i) => i !== gi))} style={{ background: "transparent", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: 15, padding: "0 2px" }}>🗑</button>
          </div>
          {/* Line 2: protocol + rationale */}
          <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
            <select value={g.protocol_phase ?? ""} onChange={e => update(gi, { protocol_phase: (e.target.value || null) as DoseGuideline["protocol_phase"] })} style={{ ...cellStyle, flex: 1 }}>
              {PROTOCOL_PHASES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
            <input value={g.protocol_note ?? ""} onChange={e => update(gi, { protocol_note: e.target.value || null })} placeholder="protocol note" style={{ ...cellStyle, flex: 1.5 }} />
            <input value={g.rationale ?? ""} onChange={e => update(gi, { rationale: e.target.value || null })} placeholder="rationale (why this dose applies)" style={{ ...cellStyle, flex: 2 }} />
          </div>
          {/* Line 3: conditions */}
          <div style={{ paddingLeft: 8, borderLeft: "2px solid var(--hair)" }}>
            <div style={{ fontSize: 10, textTransform: "uppercase" as const, letterSpacing: "0.06em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 6 }}>
              Conditions {g.conditions.length === 0 && <span style={{ textTransform: "none", fontWeight: 400 }}>— none (always-on baseline)</span>}
            </div>
            {g.conditions.map((p, pi) => (
              <PredicateEditor
                key={pi}
                predicate={p}
                onChange={next => updatePredicate(gi, pi, next)}
                onRemove={() => update(gi, { conditions: g.conditions.filter((_, i) => i !== pi) })}
              />
            ))}
            <button
              onClick={() => update(gi, { conditions: [...g.conditions, { factor: "active_condition", op: "matches", value: "" }] })}
              style={{ ...ghostBtn, fontSize: 11, padding: "4px 10px", marginTop: 2 }}
            >+ Add condition</button>
          </div>
        </div>
      ))}
      <button onClick={() => onChange([...guidelines, emptyGuideline()])} style={ghostBtn}>+ Add guideline</button>
    </div>
  );
}

const inputStyle: React.CSSProperties = { width: "100%", padding: "10px 12px", border: "1px solid var(--hair)", borderRadius: 10, background: "var(--surface-2)", color: "var(--ink)", fontSize: 14, outline: "none" };
const smallInput: React.CSSProperties = { width: "100%", padding: "7px 10px", border: "1px solid var(--hair)", borderRadius: 8, background: "var(--surface-2)", color: "var(--ink)", fontSize: 12, outline: "none" };
const pillBtn: React.CSSProperties = { padding: "8px 16px", borderRadius: 999, background: "var(--c-optimal)", color: "var(--surface)", fontSize: 13, border: "none", cursor: "pointer", fontWeight: 500 };
const ghostBtn: React.CSSProperties = { padding: "8px 14px", borderRadius: 999, background: "var(--surface)", border: "1px solid var(--hair)", color: "var(--ink-2)", fontSize: 13, cursor: "pointer" };
const chipStyle: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 12px", borderRadius: 999, background: "var(--c-optimal-soft)", color: "var(--c-optimal)", fontSize: 12 };
const chipRemoveBtn: React.CSSProperties = { background: "transparent", color: "var(--c-optimal)", border: "none", fontSize: 16, cursor: "pointer", padding: "0 2px", lineHeight: 1 };
const rowStyle: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", padding: "8px 10px", borderRadius: 8, border: "none", background: "transparent", cursor: "pointer", marginBottom: 2 };
