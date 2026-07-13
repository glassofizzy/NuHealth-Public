"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useScrollSpy } from "./useScrollSpy";
import {
  inputStyle, pillBtn, ghostBtn, rowStyle, sectionStyle,
  Field, RowsEditor, StringListEditor, type Col,
} from "./libraryCms/shared";
import type { ProcedureLibraryEntry } from "@/lib/procedureLibraryEnrich";

/**
 * Procedure / Therapy Library CMS — Settings → Library → "Procedures / Therapy".
 * One CMS over the shared procedure_library (category = therapy | procedure).
 * Therapy spans aesthetic (laser), physical (physio), and complementary (acupuncture)
 * — the `modality` field tailors the content. Same enrich → review → approve gate.
 */

const API = "/api/procedure-library";

const SECTIONS = [
  { id: "psec-details", label: "Details" },
  { id: "psec-indications", label: "Indications" },
  { id: "psec-prep", label: "Preparation" },
  { id: "psec-what", label: "What happens" },
  { id: "psec-recovery", label: "Recovery" },
  { id: "psec-risks", label: "Risks" },
  { id: "psec-contra", label: "Contraindications" },
  { id: "psec-precautions", label: "Precautions" },
  { id: "psec-alternatives", label: "Alternatives" },
  { id: "psec-notes", label: "Notes" },
];

const EVIDENCE = ["strong", "moderate", "weak", "emerging"];
const SEVERITY = ["info", "caution", "warning", "contra"];
const ALT_TYPES = ["medication", "injection", "supplement", "procedure", "therapy", "lifestyle"];
const MODALITIES = ["", "aesthetic", "physical", "complementary", "clinical"];

const COLS = {
  indications: [{ key: "label", label: "Indication", flex: 3 }, { key: "evidence", label: "Evidence", kind: "select", options: EVIDENCE, flex: 1 }] as Col[],
  risks: [{ key: "risk", label: "Risk", flex: 2 }, { key: "severity", label: "Severity", kind: "select", options: SEVERITY, flex: 1 }, { key: "note", label: "Note", flex: 3 }] as Col[],
  contra: [{ key: "condition", label: "Condition", flex: 2 }, { key: "severity", label: "Severity", kind: "select", options: SEVERITY, flex: 1 }, { key: "note", label: "Note", flex: 3 }] as Col[],
  alternatives: [
    { key: "name", label: "Alternative", flex: 1.5 }, { key: "type", label: "Type", kind: "select", options: ALT_TYPES, flex: 1 },
    { key: "for_condition", label: "For condition", flex: 1.5 }, { key: "evidence", label: "Evidence", kind: "select", options: EVIDENCE, flex: 1 }, { key: "note", label: "Note", flex: 2 },
  ] as Col[],
};

type RightView = { kind: "entry"; id: string } | { kind: "empty" };

export default function ProcedureLibraryCMS() {
  const [entries, setEntries] = useState<ProcedureLibraryEntry[]>([]);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<RightView>({ kind: "empty" });
  const [addMode, setAddMode] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState<"procedure" | "therapy">("procedure");
  const [addError, setAddError] = useState("");
  const [backfillNote, setBackfillNote] = useState("");
  const [backfillBusy, setBackfillBusy] = useState(false);

  const load = useCallback(() => {
    fetch(API).then(r => r.json()).then(d => setEntries((d.entries ?? []) as ProcedureLibraryEntry[])).catch(() => setEntries([]));
  }, []);
  useEffect(load, [load]);

  const sorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q ? entries.filter(e => e.name.toLowerCase().includes(q)) : entries;
    return [...filtered].sort((a, b) => {
      if (a.enrichment_reviewed !== b.enrichment_reviewed) return a.enrichment_reviewed - b.enrichment_reviewed;
      return a.name.localeCompare(b.name);
    });
  }, [entries, search]);

  const selected = view.kind === "entry" ? entries.find(e => e.id === view.id) ?? null : null;

  async function addEntry() {
    const trimmed = newName.trim();
    if (!trimmed) { setAddMode(false); setNewName(""); return; }
    if (entries.some(e => e.name.toLowerCase() === trimmed.toLowerCase())) { setAddError("Already exists"); return; }
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: trimmed, category: newCategory }) });
    if (!res.ok) { setAddError("Failed to create entry"); return; }
    setAddMode(false); setNewName(""); setAddError(""); load();
  }

  async function backfill(force = false) {
    setBackfillBusy(true);
    setBackfillNote(force ? "Re-enriching all procedures & therapies…" : "Enriching new procedures/therapies from clinical guidelines…");
    const r = await fetch(`${API}/backfill`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force }) });
    const j = await r.json();
    setBackfillNote(j.error ? `Error: ${j.error}` : `Enriched ${j.enriched}/${j.total} — review below.`);
    setBackfillBusy(false); load();
  }

  return (
    <div style={{ display: "flex", gap: 22, alignItems: "stretch", flex: 1, minHeight: 0 }}>
      <div className="cms-sidecard" style={{ width: 320, flexShrink: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ padding: "14px 16px 6px" }}>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "var(--ink-4)", fontWeight: 600, marginBottom: 10 }}>Procedures / Therapy</div>
          <input placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} style={{ ...inputStyle, width: "100%" }} />
          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <button onClick={() => backfill(false)} disabled={backfillBusy} style={{ ...ghostBtn, flex: 1, fontSize: 12 }}>{backfillBusy ? "Enriching…" : "Enrich unfilled"}</button>
            <button onClick={() => backfill(true)} disabled={backfillBusy} style={{ ...ghostBtn, fontSize: 12, flexShrink: 0 }}>Re-enrich all</button>
          </div>
          {backfillNote && <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 6 }}>{backfillNote}</div>}
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "4px 10px 8px" }}>
          {addMode ? (
            <div style={{ padding: "4px 2px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 4 }}>
                <input autoFocus placeholder="e.g. Fractional CO2 laser" value={newName}
                  onChange={e => { setNewName(e.target.value); setAddError(""); }}
                  onKeyDown={e => { if (e.key === "Enter") addEntry(); if (e.key === "Escape") { setAddMode(false); setNewName(""); } }}
                  style={{ ...inputStyle, flex: 1, fontSize: 12 }} />
                <button onMouseDown={e => { e.preventDefault(); setAddMode(false); setNewName(""); }} style={{ background: "transparent", border: "none", color: "var(--ink-3)", cursor: "pointer", fontSize: 14, padding: "4px 6px" }}>✕</button>
              </div>
              <select value={newCategory} onChange={e => setNewCategory(e.target.value as "procedure" | "therapy")} style={{ ...inputStyle, fontSize: 12 }}>
                <option value="procedure">Procedure</option>
                <option value="therapy">Therapy</option>
              </select>
              <button onClick={addEntry} style={{ ...pillBtn, fontSize: 12 }}>Add</button>
              {addError && <div style={{ fontSize: 11, color: "var(--c-atrisk)" }}>{addError}</div>}
            </div>
          ) : (
            <button onClick={() => setAddMode(true)} style={{ ...rowStyle, color: "var(--c-optimal)", fontWeight: 500 }}>+ Add procedure / therapy</button>
          )}
          {sorted.map(e => {
            const active = view.kind === "entry" && view.id === e.id;
            const pending = e.enrichment_reviewed === 0 && e.enrichment_source;
            return (
              <button key={e.id} onClick={() => setView({ kind: "entry", id: e.id })}
                style={{ ...rowStyle, padding: "9px 12px", borderRadius: 9, background: active ? "var(--c-optimal-soft)" : "transparent" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontWeight: active ? 600 : 500, color: active ? "var(--c-optimal)" : "var(--ink)", fontSize: 14, flex: 1 }}>{e.name}</span>
                  {pending && <span style={{ fontSize: 10, padding: "2px 6px", borderRadius: 999, background: "var(--c-borderline-soft)", color: "var(--c-borderline)", fontWeight: 600 }}>⚠ review</span>}
                </div>
                <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2, textTransform: "capitalize" }}>{e.category}{e.modality ? ` · ${e.modality}` : ""}</div>
              </button>
            );
          })}
        </div>
      </div>

      {selected ? (
        <ProcedureDetail key={selected.id} entry={selected} onChanged={load} onDeleted={() => { setView({ kind: "empty" }); load(); }} />
      ) : (
        <div className="cms-card" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-4)", fontSize: 14 }}>
          Select a procedure or therapy to edit
        </div>
      )}
    </div>
  );
}

function ProcedureDetail({ entry, onChanged, onDeleted }: { entry: ProcedureLibraryEntry; onChanged: () => void; onDeleted: () => void }) {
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
    name: entry.name, category: entry.category, modality: entry.modality ?? "",
    overview: entry.overview ?? "", typical_course: entry.typical_course ?? "", cms_notes: entry.cms_notes ?? "",
  });
  const [indications, setIndications] = useState(entry.indications ?? []);
  const [preparation, setPreparation] = useState<string[]>(entry.preparation ?? []);
  const [whatHappens, setWhatHappens] = useState<string[]>(entry.what_happens ?? []);
  const [recovery, setRecovery] = useState<string[]>(entry.recovery_aftercare ?? []);
  const [risks, setRisks] = useState(entry.risks_complications ?? []);
  const [contra, setContra] = useState(entry.contraindications ?? []);
  const [precautions, setPrecautions] = useState<string[]>(entry.precautions ?? []);
  const [alternatives, setAlternatives] = useState(entry.alternatives ?? []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setForm({ name: entry.name, category: entry.category, modality: entry.modality ?? "", overview: entry.overview ?? "", typical_course: entry.typical_course ?? "", cms_notes: entry.cms_notes ?? "" });
    setIndications(entry.indications ?? []); setPreparation(entry.preparation ?? []); setWhatHappens(entry.what_happens ?? []);
    setRecovery(entry.recovery_aftercare ?? []); setRisks(entry.risks_complications ?? []); setContra(entry.contraindications ?? []);
    setPrecautions(entry.precautions ?? []); setAlternatives(entry.alternatives ?? []); setStatus("idle");
  }, [entry.id]);

  const buildPatch = useCallback((overrides: Record<string, unknown> = {}) => ({
    name: form.name, category: form.category, modality: form.modality || null,
    overview: form.overview || null, typical_course: form.typical_course || null, cms_notes: form.cms_notes || null,
    indications, preparation, what_happens: whatHappens, recovery_aftercare: recovery,
    risks_complications: risks, contraindications: contra, precautions, alternatives,
    ...overrides,
  }), [form, indications, preparation, whatHappens, recovery, risks, contra, precautions, alternatives]);

  async function persist(patch: Record<string, unknown>) {
    setStatus("saving");
    await fetch(`${API}/${entry.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    setStatus("saved"); onChanged();
  }
  function queueSave(patch: Record<string, unknown>) {
    setStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => persist(patch), 700);
  }
  function setField<K extends keyof typeof form>(k: K, v: string) {
    const next = { ...form, [k]: v };
    setForm(next);
    queueSave(buildPatch({ [k]: k === "name" || k === "category" ? v : (v || null), name: next.name, category: next.category }));
  }
  function bind<T>(setter: (v: T) => void, key: string) {
    return (next: T) => { setter(next); queueSave(buildPatch({ [key]: next })); };
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function enrich() {
    setEnrichBusy(true);
    setEnrichNote("Enriching from clinical guidelines & MedlinePlus…");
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
    if (!confirm(`Delete "${entry.name}" from the Procedure/Therapy Library? This cannot be undone.`)) return;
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
                <h2 style={{ fontSize: 30, fontFamily: "var(--font-serif, 'Instrument Serif', serif)", margin: "0 0 2px", color: "var(--c-optimal)" }}>{form.name || "Untitled"}</h2>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-3)" }}>Procedure / Therapy Library</div>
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

        <section id="psec-details" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Details</div>
          <div className="cms-2col" style={{ marginBottom: 12 }}>
            <Field label="Name"><input style={inputStyle} value={form.name} onChange={e => setField("name", e.target.value)} /></Field>
            <Field label="Category">
              <select style={inputStyle} value={form.category} onChange={e => setField("category", e.target.value)}>
                <option value="procedure">Procedure</option>
                <option value="therapy">Therapy</option>
              </select>
            </Field>
            <Field label="Modality">
              <select style={inputStyle} value={form.modality} onChange={e => setField("modality", e.target.value)}>
                {MODALITIES.map(m => <option key={m} value={m}>{m || "—"}</option>)}
              </select>
            </Field>
            <Field label="Typical course"><input style={inputStyle} placeholder='e.g. "3 sessions, 4–6 wks apart"' value={form.typical_course} onChange={e => setField("typical_course", e.target.value)} /></Field>
          </div>
          <Field label="Overview"><textarea style={{ ...inputStyle, resize: "vertical" }} rows={3} value={form.overview} onChange={e => setField("overview", e.target.value)} placeholder="Plain-language description…" /></Field>
        </section>

        <section id="psec-indications" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Indications</div>
          <RowsEditor rows={indications} cols={COLS.indications} onChange={bind(setIndications, "indications")} />
        </section>

        <section id="psec-prep" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Preparation</div>
          <StringListEditor items={preparation} onChange={bind(setPreparation, "preparation")} placeholder="e.g. Avoid sun for 4 weeks" />
        </section>

        <section id="psec-what" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">What happens</div>
          <StringListEditor items={whatHappens} onChange={bind(setWhatHappens, "what_happens")} placeholder="A step in the procedure / session" />
        </section>

        <section id="psec-recovery" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Recovery & aftercare</div>
          <StringListEditor items={recovery} onChange={bind(setRecovery, "recovery_aftercare")} placeholder="e.g. Daily sunscreen for 2 weeks" />
        </section>

        <section id="psec-risks" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Risks & complications</div>
          <RowsEditor rows={risks} cols={COLS.risks} onChange={bind(setRisks, "risks_complications")} requiredKey="risk" />
        </section>

        <section id="psec-contra" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Contraindications</div>
          <RowsEditor rows={contra} cols={COLS.contra} onChange={bind(setContra, "contraindications")} requiredKey="condition" />
        </section>

        <section id="psec-precautions" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Precautions</div>
          <StringListEditor items={precautions} onChange={bind(setPrecautions, "precautions")} placeholder="Something to watch for" />
        </section>

        <section id="psec-alternatives" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Well-evidenced alternatives</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>Alternatives a clinician might consider for the same condition — surfaced in the drawer &amp; explore report.</p>
          <RowsEditor rows={alternatives} cols={COLS.alternatives} onChange={bind(setAlternatives, "alternatives")} requiredKey="name" />
        </section>

        <section id="psec-notes" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset, minHeight: 220 }}>
          <div className="cms-sectitle">CMS Notes</div>
          <Field label="Internal notes"><textarea style={{ ...inputStyle, resize: "vertical", minHeight: 120 }} rows={5} value={form.cms_notes} onChange={e => setField("cms_notes", e.target.value)} placeholder="Admin notes, source links…" /></Field>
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
