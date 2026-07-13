"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useScrollSpy } from "./useScrollSpy";
import {
  inputStyle, pillBtn, ghostBtn, rowStyle, sectionStyle,
  Field, RowsEditor, StringListEditor, type Col,
} from "./libraryCms/shared";
import type { DrugLibraryEntry } from "@/lib/drugLibraryEnrich";

/**
 * Drug Library CMS — Settings → Library → "Meds / Injections".
 * Master/detail editorial CMS over the shared drug_library (medication + injection),
 * mirroring the NutritionLibraryCMS lifecycle: enrich → review (reviewed=0 gate) →
 * approve. Nothing an unreviewed entry emits reaches a user or the interaction engine.
 */

const API = "/api/drug-library";

const SECTIONS = [
  { id: "dsec-details", label: "Details" },
  { id: "dsec-indications", label: "Indications" },
  { id: "dsec-dosing", label: "Dosing" },
  { id: "dsec-intake", label: "Intake" },
  { id: "dsec-forms", label: "Forms & Routes" },
  { id: "dsec-interactions", label: "Interactions" },
  { id: "dsec-sideeffects", label: "Side effects" },
  { id: "dsec-monitoring", label: "Monitoring" },
  { id: "dsec-contra", label: "Contraindications" },
  { id: "dsec-alternatives", label: "Alternatives" },
  { id: "dsec-alerts", label: "Brand Alerts" },
  { id: "dsec-notes", label: "Notes" },
];

const EVIDENCE = ["strong", "moderate", "weak", "emerging"];
const SEVERITY = ["info", "caution", "warning", "contra"];
const ALT_TYPES = ["medication", "injection", "supplement", "procedure", "therapy", "lifestyle"];

const COLS = {
  indications: [{ key: "label", label: "Indication", flex: 3 }, { key: "evidence", label: "Evidence", kind: "select", options: EVIDENCE, flex: 1 }] as Col[],
  dosing: [
    { key: "indication", label: "Indication", flex: 2 }, { key: "route", label: "Route", flex: 0.9 },
    { key: "dose_min", label: "Min", kind: "num", flex: 0.7 }, { key: "dose_max", label: "Max", kind: "num", flex: 0.7 },
    { key: "unit", label: "Unit", flex: 0.6 }, { key: "frequency", label: "Frequency", flex: 1.2 },
    { key: "titration_note", label: "Titration / note", flex: 2 }, { key: "evidence", label: "Evidence", kind: "select", options: EVIDENCE, flex: 1 },
  ] as Col[],
  intake: [{ key: "rule", label: "Rule", flex: 2 }, { key: "reason", label: "Reason", flex: 3 }] as Col[],
  forms: [{ key: "route", label: "Route / form", flex: 2 }, { key: "strength", label: "Strength", flex: 1.5 }, { key: "note", label: "Note", flex: 2 }] as Col[],
  interactions: [{ key: "drug_or_class", label: "Drug / class", flex: 2 }, { key: "severity", label: "Severity", kind: "select", options: SEVERITY, flex: 1 }, { key: "effect", label: "Effect", flex: 3 }] as Col[],
  sideEffects: [{ key: "effect", label: "Effect", flex: 2 }, { key: "frequency", label: "Frequency", flex: 1 }, { key: "serious", label: "Serious", kind: "bool", flex: 0.7 }] as Col[],
  monitoring: [{ key: "parameter", label: "Parameter", flex: 2 }, { key: "timing", label: "Timing", flex: 1.5 }, { key: "reason", label: "Reason", flex: 2 }] as Col[],
  contra: [{ key: "condition", label: "Condition", flex: 2 }, { key: "severity", label: "Severity", kind: "select", options: SEVERITY, flex: 1 }, { key: "note", label: "Note", flex: 3 }] as Col[],
  alternatives: [
    { key: "name", label: "Alternative", flex: 1.5 }, { key: "type", label: "Type", kind: "select", options: ALT_TYPES, flex: 1 },
    { key: "for_condition", label: "For condition", flex: 1.5 }, { key: "evidence", label: "Evidence", kind: "select", options: EVIDENCE, flex: 1 }, { key: "note", label: "Note", flex: 2 },
  ] as Col[],
  alerts: [
    { key: "brand", label: "Brand", flex: 1.5 }, { key: "type", label: "Type", kind: "select", options: ["recall", "shortage", "contamination", "complaint", "advisory"], flex: 1 },
    { key: "date", label: "Date", flex: 1 }, { key: "note", label: "Note", flex: 2.5 }, { key: "source", label: "Source", flex: 1.5 },
  ] as Col[],
};

type RightView = { kind: "entry"; id: string } | { kind: "empty" };

export default function DrugLibraryCMS() {
  const [entries, setEntries] = useState<DrugLibraryEntry[]>([]);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<RightView>({ kind: "empty" });
  const [addMode, setAddMode] = useState(false);
  const [newName, setNewName] = useState("");
  const [addError, setAddError] = useState("");
  const [backfillNote, setBackfillNote] = useState("");
  const [backfillBusy, setBackfillBusy] = useState(false);

  const load = useCallback(() => {
    fetch(API).then(r => r.json()).then(d => setEntries((d.entries ?? []) as DrugLibraryEntry[])).catch(() => setEntries([]));
  }, []);
  useEffect(load, [load]);

  const sorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q ? entries.filter(e => e.generic_name.toLowerCase().includes(q) || e.brand_names.some(b => b.toLowerCase().includes(q))) : entries;
    return [...filtered].sort((a, b) => {
      if (a.enrichment_reviewed !== b.enrichment_reviewed) return a.enrichment_reviewed - b.enrichment_reviewed;
      return a.generic_name.localeCompare(b.generic_name);
    });
  }, [entries, search]);

  const selected = view.kind === "entry" ? entries.find(e => e.id === view.id) ?? null : null;

  async function addDrug() {
    const trimmed = newName.trim();
    if (!trimmed) { setAddMode(false); setNewName(""); return; }
    if (entries.some(e => e.generic_name.toLowerCase() === trimmed.toLowerCase())) { setAddError("Already exists"); return; }
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ generic_name: trimmed }) });
    if (!res.ok) { setAddError("Failed to create entry"); return; }
    setAddMode(false); setNewName(""); setAddError(""); load();
  }

  async function backfill(force = false) {
    setBackfillBusy(true);
    setBackfillNote(force ? "Re-enriching all drugs…" : "Enriching new medications/injections from RxNorm, DailyMed, OpenFDA…");
    const r = await fetch(`${API}/backfill`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force }) });
    const j = await r.json();
    setBackfillNote(j.error ? `Error: ${j.error}` : `Enriched ${j.enriched}/${j.total} drugs — review below.`);
    setBackfillBusy(false); load();
  }

  return (
    <div style={{ display: "flex", gap: 22, alignItems: "stretch", flex: 1, minHeight: 0 }}>
      <div className="cms-sidecard" style={{ width: 320, flexShrink: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ padding: "14px 16px 6px" }}>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "var(--ink-4)", fontWeight: 600, marginBottom: 10 }}>Meds / Injections</div>
          <input placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} style={{ ...inputStyle, width: "100%" }} />
          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <button onClick={() => backfill(false)} disabled={backfillBusy} style={{ ...ghostBtn, flex: 1, fontSize: 12 }}>{backfillBusy ? "Enriching…" : "Enrich unfilled"}</button>
            <button onClick={() => backfill(true)} disabled={backfillBusy} title="Re-enriches all drug entries from the latest sources" style={{ ...ghostBtn, fontSize: 12, flexShrink: 0 }}>Re-enrich all</button>
          </div>
          {backfillNote && <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 6 }}>{backfillNote}</div>}
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "4px 10px 8px" }}>
          {addMode ? (
            <div style={{ padding: "4px 2px 8px" }}>
              <div style={{ display: "flex", gap: 4 }}>
                <input autoFocus placeholder="e.g. Atorvastatin" value={newName}
                  onChange={e => { setNewName(e.target.value); setAddError(""); }}
                  onKeyDown={e => { if (e.key === "Enter") addDrug(); if (e.key === "Escape") { setAddMode(false); setNewName(""); } }}
                  onBlur={addDrug} style={{ ...inputStyle, flex: 1, fontSize: 12 }} />
                <button onMouseDown={e => { e.preventDefault(); setAddMode(false); setNewName(""); }} style={{ background: "transparent", border: "none", color: "var(--ink-3)", cursor: "pointer", fontSize: 14, padding: "4px 6px" }}>✕</button>
              </div>
              {addError && <div style={{ fontSize: 11, color: "var(--c-atrisk)", marginTop: 3 }}>{addError}</div>}
            </div>
          ) : (
            <button onClick={() => setAddMode(true)} style={{ ...rowStyle, color: "var(--c-optimal)", fontWeight: 500 }}>+ Add drug</button>
          )}
          {sorted.map(e => {
            const active = view.kind === "entry" && view.id === e.id;
            const pending = e.enrichment_reviewed === 0 && e.enrichment_source;
            const alerts = e.brand_alerts?.length ?? 0;
            return (
              <button key={e.id} onClick={() => setView({ kind: "entry", id: e.id })}
                style={{ ...rowStyle, padding: "9px 12px", borderRadius: 9, background: active ? "var(--c-optimal-soft)" : "transparent" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontWeight: active ? 600 : 500, color: active ? "var(--c-optimal)" : "var(--ink)", fontSize: 14, flex: 1 }}>{e.generic_name}</span>
                  {pending && <span style={{ fontSize: 10, padding: "2px 6px", borderRadius: 999, background: "var(--c-borderline-soft)", color: "var(--c-borderline)", fontWeight: 600 }}>⚠ review</span>}
                  {alerts > 0 && <span style={{ fontSize: 10, padding: "2px 6px", borderRadius: 999, background: "var(--c-atrisk-soft)", color: "var(--c-atrisk)", fontWeight: 600 }}>⚠ {alerts}</span>}
                </div>
                {e.drug_class && <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>{e.drug_class}</div>}
              </button>
            );
          })}
        </div>
      </div>

      {selected ? (
        <DrugDetail key={selected.id} entry={selected} onChanged={load} onDeleted={() => { setView({ kind: "empty" }); load(); }} />
      ) : (
        <div className="cms-card" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-4)", fontSize: 14 }}>
          Select a drug to edit
        </div>
      )}
    </div>
  );
}

function DrugDetail({ entry, onChanged, onDeleted }: { entry: DrugLibraryEntry; onChanged: () => void; onDeleted: () => void }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(150);
  useEffect(() => { if (headerRef.current) setOffset(headerRef.current.offsetHeight); }, [entry.id]);
  const { activeId, scrollTo } = useScrollSpy(scrollRef, SECTIONS.map(s => s.id), offset);

  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [enrichBusy, setEnrichBusy] = useState(false);
  const [enrichNote, setEnrichNote] = useState("");
  const [approveBusy, setApproveBusy] = useState(false);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [form, setForm] = useState({
    generic_name: entry.generic_name, drug_class: entry.drug_class ?? "",
    boxed_warning: entry.boxed_warning ?? "", pregnancy_lactation: entry.pregnancy_lactation ?? "", cms_notes: entry.cms_notes ?? "",
  });
  const [brandNames, setBrandNames] = useState<string[]>(entry.brand_names ?? []);
  const [indications, setIndications] = useState(entry.indications ?? []);
  const [dosing, setDosing] = useState(entry.dosing_guidelines ?? []);
  const [intake, setIntake] = useState(entry.intake_guidance ?? []);
  const [forms, setForms] = useState(entry.forms_routes ?? []);
  const [interactions, setInteractions] = useState(entry.interactions ?? []);
  const [sideEffects, setSideEffects] = useState(entry.side_effects ?? []);
  const [monitoring, setMonitoring] = useState(entry.monitoring ?? []);
  const [contra, setContra] = useState(entry.contraindications ?? []);
  const [alternatives, setAlternatives] = useState(entry.alternatives ?? []);
  const [alerts, setAlerts] = useState(entry.brand_alerts ?? []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setForm({ generic_name: entry.generic_name, drug_class: entry.drug_class ?? "", boxed_warning: entry.boxed_warning ?? "", pregnancy_lactation: entry.pregnancy_lactation ?? "", cms_notes: entry.cms_notes ?? "" });
    setBrandNames(entry.brand_names ?? []); setIndications(entry.indications ?? []); setDosing(entry.dosing_guidelines ?? []);
    setIntake(entry.intake_guidance ?? []); setForms(entry.forms_routes ?? []); setInteractions(entry.interactions ?? []);
    setSideEffects(entry.side_effects ?? []); setMonitoring(entry.monitoring ?? []); setContra(entry.contraindications ?? []);
    setAlternatives(entry.alternatives ?? []); setAlerts(entry.brand_alerts ?? []); setStatus("idle");
  }, [entry.id]);

  const buildPatch = useCallback((overrides: Record<string, unknown> = {}) => ({
    generic_name: form.generic_name, drug_class: form.drug_class || null,
    boxed_warning: form.boxed_warning || null, pregnancy_lactation: form.pregnancy_lactation || null, cms_notes: form.cms_notes || null,
    brand_names: brandNames, indications, dosing_guidelines: dosing, intake_guidance: intake, forms_routes: forms,
    interactions, side_effects: sideEffects, monitoring, contraindications: contra, alternatives, brand_alerts: alerts,
    ...overrides,
  }), [form, brandNames, indications, dosing, intake, forms, interactions, sideEffects, monitoring, contra, alternatives, alerts]);

  async function persist(patch: Record<string, unknown>) {
    setStatus("saving");
    await fetch(`${API}/${entry.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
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
    queueSave(buildPatch({ [k]: v || null, generic_name: k === "generic_name" ? v : next.generic_name }));
  }
  // Array setters: update local state + queue a save with that array overridden.
  function bind<T>(setter: (v: T) => void, key: string) {
    return (next: T) => { setter(next); queueSave(buildPatch({ [key]: next })); };
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function enrich() {
    setEnrichBusy(true);
    setEnrichNote("Enriching from RxNorm, DailyMed, OpenFDA…");
    const r = await fetch(`${API}/${entry.id}/enrich`, { method: "POST" });
    const j = await r.json();
    setEnrichNote(j.ok ? "Enriched — review and approve." : `Error: ${j.reason ?? "unknown"}`);
    setEnrichBusy(false); onChanged();
  }
  async function approve() {
    setApproveBusy(true); setGeminiAuthError(false);
    const r = await fetch(`${API}/${entry.id}/review`, { method: "POST" });
    const j = await r.json();
    if (j.geminiAuthError) { setGeminiAuthError(true); setClaudeAvailable(j.claudeAvailable ?? false); }
    setApproveBusy(false); onChanged();
  }
  async function reauth() { setReauthing(true); await fetch("/api/auth/gemini-reauth", { method: "POST" }); setReauthing(false); setGeminiAuthError(false); }
  async function del() {
    if (!confirm(`Delete "${entry.generic_name}" from the Drug Library? This cannot be undone.`)) return;
    await fetch(`${API}/${entry.id}`, { method: "DELETE" });
    onDeleted();
  }

  const isPending = entry.enrichment_reviewed === 0 && !!entry.enrichment_source;

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
      <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", position: "relative" }}>
        <div ref={headerRef} style={{ position: "sticky", top: 0, zIndex: 5, background: "var(--bg)", paddingBottom: 16 }}>
          <div className="cms-card" style={{ padding: "20px 24px 14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                {isPending && <span style={{ fontSize: 12, fontWeight: 600, color: "var(--c-borderline)", background: "var(--c-borderline-soft)", padding: "2px 10px", borderRadius: 999, display: "inline-block", marginBottom: 6 }}>⚠ Needs Review</span>}
                <h2 style={{ fontSize: 30, fontFamily: "var(--font-serif, 'Instrument Serif', serif)", margin: "0 0 2px", color: "var(--c-optimal)" }}>{form.generic_name || "Untitled"}</h2>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-3)" }}>Drug Library · Meds / Injections</div>
              </div>
              <div style={{ display: "flex", gap: 8, flexDirection: "column", alignItems: "flex-end" }}>
                <div style={{ display: "flex", gap: 8 }}>
                  <button onClick={enrich} disabled={enrichBusy} style={{ ...ghostBtn, fontSize: 12 }}>{enrichBusy ? "Enriching…" : "Enrich"}</button>
                  {isPending && <button onClick={approve} disabled={approveBusy} style={{ ...pillBtn, fontSize: 12 }}>{approveBusy ? "Approving…" : "Approve"}</button>}
                  <button onClick={del} style={{ ...ghostBtn, color: "var(--c-atrisk)", fontSize: 12 }}>Delete</button>
                </div>
                {enrichNote && <div style={{ fontSize: 11, color: "var(--ink-3)", textAlign: "right" }}>{enrichNote}</div>}
                {geminiAuthError && (
                  <div style={{ marginTop: 6, padding: "8px 12px", background: "var(--surface-2, #f8f8f8)", borderRadius: 8, borderLeft: "3px solid var(--c-borderline)", fontSize: 11, display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontWeight: 600 }}>🔑 Gemini credentials expired</span>
                    <span style={{ color: "var(--ink-3)" }}>Condition patterns used {claudeAvailable ? "Claude as fallback" : "keyword matching"}. Re-authenticate for future approvals.</span>
                    <button onClick={reauth} disabled={reauthing} style={{ ...ghostBtn, fontSize: 11, alignSelf: "flex-start", marginTop: 2 }}>{reauthing ? "Opening browser…" : "Re-authenticate Gemini"}</button>
                  </div>
                )}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
              {SECTIONS.map(s => <button key={s.id} onClick={() => scrollTo(s.id)} className={`cms-tab ${activeId === s.id ? "active" : ""}`}>{s.label}</button>)}
            </div>
          </div>
        </div>

        <section id="dsec-details" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Details</div>
          <div className="cms-2col" style={{ marginBottom: 20 }}>
            <Field label="Generic name"><input style={inputStyle} value={form.generic_name} onChange={e => setField("generic_name", e.target.value)} /></Field>
            <Field label="Drug class"><input style={inputStyle} placeholder="e.g. HMG-CoA reductase inhibitor (statin)" value={form.drug_class} onChange={e => setField("drug_class", e.target.value)} /></Field>
          </div>
          <Field label="Brand names"><StringListEditor items={brandNames} onChange={bind(setBrandNames, "brand_names")} placeholder="e.g. Lipitor" /></Field>
          <Field label="Boxed (black-box) warning"><textarea style={{ ...inputStyle, resize: "vertical" }} rows={2} value={form.boxed_warning} onChange={e => setField("boxed_warning", e.target.value)} placeholder="FDA boxed warning text, if any" /></Field>
          <Field label="Pregnancy / lactation"><textarea style={{ ...inputStyle, resize: "vertical" }} rows={2} value={form.pregnancy_lactation} onChange={e => setField("pregnancy_lactation", e.target.value)} /></Field>
        </section>

        <section id="dsec-indications" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Indications</div>
          <RowsEditor rows={indications} cols={COLS.indications} onChange={bind(setIndications, "indications")} />
        </section>

        <section id="dsec-dosing" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Dosing guidelines</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>Reference dosing from labeling — advisory only, never a personalized prescription.</p>
          <RowsEditor rows={dosing} cols={COLS.dosing} onChange={bind(setDosing, "dosing_guidelines")} requiredKey="indication" />
        </section>

        <section id="dsec-intake" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">How to take it</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>With/without food, drowsiness, timing, what to avoid.</p>
          <RowsEditor rows={intake} cols={COLS.intake} onChange={bind(setIntake, "intake_guidance")} />
        </section>

        <section id="dsec-forms" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Forms & routes</div>
          <RowsEditor rows={forms} cols={COLS.forms} onChange={bind(setForms, "forms_routes")} />
        </section>

        <section id="dsec-interactions" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Drug interactions</div>
          <RowsEditor rows={interactions} cols={COLS.interactions} onChange={bind(setInteractions, "interactions")} />
        </section>

        <section id="dsec-sideeffects" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Side effects</div>
          <RowsEditor rows={sideEffects} cols={COLS.sideEffects} onChange={bind(setSideEffects, "side_effects")} />
        </section>

        <section id="dsec-monitoring" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Monitoring</div>
          <RowsEditor rows={monitoring} cols={COLS.monitoring} onChange={bind(setMonitoring, "monitoring")} />
        </section>

        <section id="dsec-contra" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Contraindications</div>
          <RowsEditor rows={contra} cols={COLS.contra} onChange={bind(setContra, "contraindications")} requiredKey="condition" />
        </section>

        <section id="dsec-alternatives" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Well-evidenced alternatives</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>Alternatives a clinician might consider for the same condition — surfaced in the drawer &amp; explore report.</p>
          <RowsEditor rows={alternatives} cols={COLS.alternatives} onChange={bind(setAlternatives, "alternatives")} requiredKey="name" />
        </section>

        <section id="dsec-alerts" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Brand alerts</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>Manually curated — recalls, shortages, contamination findings. LLM does not populate this.</p>
          <RowsEditor rows={alerts} cols={COLS.alerts} onChange={bind(setAlerts, "brand_alerts")} requiredKey="brand" />
        </section>

        <section id="dsec-notes" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset, minHeight: 220 }}>
          <div className="cms-sectitle">CMS Notes</div>
          <Field label="Internal notes"><textarea style={{ ...inputStyle, resize: "vertical", minHeight: 120 }} rows={5} value={form.cms_notes} onChange={e => setField("cms_notes", e.target.value)} placeholder="Admin notes, source links, curation decisions…" /></Field>
        </section>

        <div className="cms-savebar">
          <div>
            <span style={{ fontSize: 12, color: status === "saved" ? "var(--c-optimal)" : "var(--ink-3)" }}>
              {status === "saving" ? "Saving…" : status === "saved" ? "Saved ✓" : "Auto-saves as you type"}
            </span>
            <button onClick={() => { if (timer.current) clearTimeout(timer.current); persist(buildPatch()); }} className="cms-pill">Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}
