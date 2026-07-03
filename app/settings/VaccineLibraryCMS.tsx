"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useScrollSpy } from "./useScrollSpy";

// ── Types ───────────────────────────────────────────────────────────────────────

interface Vaccine {
  id: string; name: string; abbr: string | null; type: string;
  diseases: string[]; about: string | null; formulation: string | null;
  side_effects: string[]; interactions: string[]; contraindications: string[];
  flags_contraindicated: string[]; sort_order: number;
}
interface Guideline { id: string; name: string; full_name: string | null; blurb: string | null; }
interface Schedule {
  id: string; vaccine_id: string; guideline_id: string;
  doses: number | null; booster_months: number | null;
  age_min: number | null; age_max: number | null; note: string | null;
}
interface BiomarkerLink {
  id: string; vaccine_id: string; biomarker_id: string;
  role: "immunity" | "active" | "exposure" | "screening"; note: string | null;
}
interface ConditionRule {
  id: string; life_event_kind: string | null; label_pattern: string | null;
  flags: string[]; description: string | null;
}
interface BiomarkerRef { id: string; name: string; }

const VACCINE_TYPES = ["live", "inactivated", "mrna", "subunit", "toxoid", "unknown"] as const;
const LINK_ROLES = ["immunity", "active", "exposure", "screening"] as const;

const arrayField = (arr: string[]) => arr.join("\n");
const parseArray = (s: string) => s.split("\n").map(l => l.trim()).filter(Boolean);

// ── Main ──────────────────────────────────────────────────────────────────────

type RightView = { kind: "vaccine"; id: string } | { kind: "rules" } | { kind: "empty" };

export default function VaccineLibraryCMS() {
  const [vaccines, setVaccines] = useState<Vaccine[]>([]);
  const [guidelines, setGuidelines] = useState<Guideline[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [links, setLinks] = useState<BiomarkerLink[]>([]);
  const [rules, setRules] = useState<ConditionRule[]>([]);
  const [allBiomarkers, setAllBiomarkers] = useState<BiomarkerRef[]>([]);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<RightView>({ kind: "empty" });

  function load() {
    fetch("/api/vaccinations").then(r => r.json()).then(d => {
      setVaccines((d.vaccines ?? []) as Vaccine[]);
      setGuidelines((d.guidelines ?? []) as Guideline[]);
      setSchedules((d.schedules ?? []) as Schedule[]);
      setLinks((d.biomarkerLinks ?? []) as BiomarkerLink[]);
      setRules((d.conditionRules ?? []) as ConditionRule[]);
    });
    fetch("/api/cms/biomarkers").then(r => r.json()).then((d: BiomarkerRef[]) =>
      setAllBiomarkers(d.map(b => ({ id: b.id, name: b.name }))));
  }
  useEffect(load, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return vaccines;
    return vaccines.filter(v =>
      v.name.toLowerCase().includes(q) ||
      (v.abbr ?? "").toLowerCase().includes(q) ||
      v.diseases.some(d => d.toLowerCase().includes(q)),
    );
  }, [vaccines, search]);

  const selected = view.kind === "vaccine" ? vaccines.find(v => v.id === view.id) ?? null : null;

  async function addVaccine() {
    const name = prompt("New vaccine name?");
    if (!name?.trim()) return;
    const res = await fetch("/api/vaccinations", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "vaccine", name: name.trim(), vaccine_type: "unknown", sort_order: 999 }),
    });
    const { id } = await res.json() as { id: string };
    await new Promise(r => setTimeout(r, 50));
    load();
    setView({ kind: "vaccine", id });
  }

  return (
    <div style={{ display: "flex", gap: 22, alignItems: "stretch", flex: 1, minHeight: 0 }}>
      {/* ── Sidebar ── */}
      <div className="cms-sidecard" style={{ width: 320, flexShrink: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ padding: "14px 16px 6px" }}>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.1em", color: "var(--ink-4)", fontWeight: 600, marginBottom: 10 }}>Vaccines</div>
          <input
            placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)}
            style={{ ...inputStyle, width: "100%" }}
          />
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "4px 10px 8px" }}>
          <button onClick={addVaccine} style={{ ...rowStyle, color: "var(--c-optimal)", fontWeight: 500 }}>+ Add vaccine</button>
          {filtered.map(v => {
            const active = view.kind === "vaccine" && view.id === v.id;
            return (
              <button key={v.id} onClick={() => setView({ kind: "vaccine", id: v.id })}
                style={{ ...rowStyle, padding: "9px 12px", borderRadius: 9, background: active ? "var(--c-optimal-soft)" : "transparent" }}>
                <div style={{ fontWeight: active ? 600 : 500, color: active ? "var(--c-optimal)" : "var(--ink)", fontSize: 14 }}>
                  {v.name}{v.abbr ? ` (${v.abbr})` : ""}
                </div>
                {v.diseases.length > 0 && (
                  <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>
                    {v.diseases.slice(0, 2).join(", ")}{v.diseases.length > 2 ? ` +${v.diseases.length - 2}` : ""}
                  </div>
                )}
              </button>
            );
          })}
        </div>
        {/* Pinned condition rules */}
        <button onClick={() => setView({ kind: "rules" })}
          style={{ ...rowStyle, marginBottom: 0, borderTop: "1px solid var(--hair)", borderRadius: 0, padding: "13px 16px",
            background: view.kind === "rules" ? "var(--c-optimal-soft)" : "var(--surface-2)",
            color: view.kind === "rules" ? "var(--c-optimal)" : "var(--ink-2)", fontWeight: 500 }}>
          ⚙ Condition rules ({rules.length})
        </button>
      </div>

      {/* ── Detail ── */}
      {view.kind === "rules" ? (
        <ConditionRulesPanel rules={rules} onChanged={load} />
      ) : selected ? (
        <VaccineDetail
          key={selected.id}
          vaccine={selected}
          guidelines={guidelines}
          schedules={schedules.filter(s => s.vaccine_id === selected.id)}
          links={links.filter(l => l.vaccine_id === selected.id)}
          allBiomarkers={allBiomarkers}
          onChanged={load}
          onDeleted={() => { setView({ kind: "empty" }); load(); }}
        />
      ) : (
        <div className="cms-card" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-4)", fontSize: 14 }}>
          Select a vaccine to edit
        </div>
      )}
    </div>
  );
}

// ── Vaccine detail (scroll-synced sections + sticky save) ────────────────────────

const SECTIONS = [
  { id: "vsec-details", label: "Details" },
  { id: "vsec-schedules", label: "Schedules" },
  { id: "vsec-biomarkers", label: "Biomarkers" },
];

function VaccineDetail({ vaccine, guidelines, schedules, links, allBiomarkers, onChanged, onDeleted }: {
  vaccine: Vaccine; guidelines: Guideline[]; schedules: Schedule[]; links: BiomarkerLink[];
  allBiomarkers: BiomarkerRef[]; onChanged: () => void; onDeleted: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(150);
  useEffect(() => {
    if (headerRef.current) setOffset(headerRef.current.offsetHeight);
  }, []);
  const { activeId, scrollTo } = useScrollSpy(scrollRef, SECTIONS.map(s => s.id), offset);

  // Details form + debounced auto-save
  const [form, setForm] = useState({
    name: vaccine.name, abbr: vaccine.abbr ?? "", type: vaccine.type,
    about: vaccine.about ?? "", formulation: vaccine.formulation ?? "",
    sort_order: String(vaccine.sort_order),
    side_effects: arrayField(vaccine.side_effects),
    interactions: arrayField(vaccine.interactions),
    contraindications: arrayField(vaccine.contraindications),
    flags_contraindicated: arrayField(vaccine.flags_contraindicated),
  });
  const [diseases, setDiseases] = useState<string[]>(vaccine.diseases);
  const [newDisease, setNewDisease] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function buildBody(f: typeof form, dz: string[]) {
    return {
      type: "vaccine",
      name: f.name, abbr: f.abbr || null, vaccine_type: f.type,
      diseases: JSON.stringify(dz),
      about: f.about || null, formulation: f.formulation || null,
      sort_order: Number(f.sort_order) || 0,
      side_effects: JSON.stringify(parseArray(f.side_effects)),
      interactions: JSON.stringify(parseArray(f.interactions)),
      contraindications: JSON.stringify(parseArray(f.contraindications)),
      flags_contraindicated: JSON.stringify(parseArray(f.flags_contraindicated)),
    };
  }

  async function persist(f: typeof form, dz: string[]) {
    setStatus("saving");
    await fetch(`/api/vaccinations/${vaccine.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildBody(f, dz)),
    });
    setStatus("saved");
    onChanged();
  }

  function queueSave(nextForm: typeof form, nextDiseases: string[]) {
    setStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => persist(nextForm, nextDiseases), 700);
  }

  function setField<K extends keyof typeof form>(k: K, v: string) {
    const next = { ...form, [k]: v };
    setForm(next);
    queueSave(next, diseases);
  }
  function commitDiseases(next: string[]) {
    setDiseases(next);
    queueSave(form, next);
  }
  function saveNow() {
    if (timer.current) clearTimeout(timer.current);
    persist(form, diseases);
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function deleteVaccine() {
    if (!confirm(`Delete "${vaccine.name}" and all its schedules, links, and doses? This cannot be undone.`)) return;
    await fetch(`/api/vaccinations/${vaccine.id}?type=vaccine`, { method: "DELETE" });
    onDeleted();
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
      <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", position: "relative" }}>
        {/* Sticky header card + pill tabs */}
        <div ref={headerRef} style={{ position: "sticky", top: 0, zIndex: 5, background: "var(--bg)", paddingBottom: 16 }}>
          <div className="cms-card" style={{ padding: "20px 24px 14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <h2 style={{ fontSize: 30, fontFamily: "var(--font-serif, 'Instrument Serif', serif)", margin: "0 0 2px", color: "var(--c-optimal)" }}>{form.name || "Untitled"}</h2>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-3)" }}>
                  {form.type}{diseases.length ? ` · ${diseases.join(", ")}` : ""}
                </div>
              </div>
              <button onClick={deleteVaccine} style={{ ...ghostBtn, color: "var(--c-atrisk)", borderColor: "var(--hair)" }}>Delete</button>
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
        <section id="vsec-details" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Details</div>
          <div className="cms-2col">
            <Field label="Name"><input style={inputStyle} value={form.name} onChange={e => setField("name", e.target.value)} /></Field>
            <Field label="Abbreviation"><input style={inputStyle} value={form.abbr} onChange={e => setField("abbr", e.target.value)} /></Field>
            <Field label="Type">
              <select style={inputStyle} value={form.type} onChange={e => setField("type", e.target.value)}>
                {VACCINE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
            <Field label="Sort order"><input style={inputStyle} type="number" value={form.sort_order} onChange={e => setField("sort_order", e.target.value)} /></Field>
          </div>
          <Field label="Diseases">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
              {diseases.map((d, i) => (
                <span key={`${d}-${i}`} style={chipStyle}>
                  {d}
                  <button onClick={() => commitDiseases(diseases.filter((_, j) => j !== i))} style={chipRemoveBtn}>×</button>
                </span>
              ))}
              {diseases.length === 0 && <span style={{ fontSize: 12, color: "var(--ink-3)" }}>None</span>}
            </div>
            <input style={{ ...inputStyle, maxWidth: 280 }} placeholder="Add disease + Enter" value={newDisease}
              onChange={e => setNewDisease(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && newDisease.trim()) { commitDiseases([...diseases, newDisease.trim()]); setNewDisease(""); } }} />
          </Field>
          <Field label="About (shown in drawer)"><textarea style={{ ...inputStyle, resize: "vertical" }} rows={3} value={form.about} onChange={e => setField("about", e.target.value)} /></Field>
          <Field label="Formulation"><input style={inputStyle} value={form.formulation} onChange={e => setField("formulation", e.target.value)} /></Field>
          {(["side_effects", "interactions", "contraindications", "flags_contraindicated"] as const).map(k => (
            <Field key={k} label={`${k.replace(/_/g, " ")} (one per line)`}>
              <textarea style={{ ...inputStyle, resize: "vertical" }} rows={3} value={form[k]} onChange={e => setField(k, e.target.value)} />
            </Field>
          ))}
        </section>

        {/* Schedules */}
        <section id="vsec-schedules" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset }}>
          <div className="cms-sectitle">Schedules</div>
          <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>
            Per-guideline dosing. Leave doses blank for booster-only (set an interval in months).
          </p>
          {guidelines.map(g => (
            <ScheduleRow key={g.id} vaccineId={vaccine.id} guideline={g}
              schedule={schedules.find(s => s.guideline_id === g.id) ?? null} onChanged={onChanged} />
          ))}
        </section>

        {/* Biomarkers */}
        <section id="vsec-biomarkers" className="cms-card" style={{ ...sectionStyle, scrollMarginTop: offset, minHeight: 280 }}>
          <div className="cms-sectitle">Biomarkers</div>
          <BiomarkerLinks vaccineId={vaccine.id} links={links} allBiomarkers={allBiomarkers} onChanged={onChanged} />
        </section>

        {/* Floating save bar */}
        <div className="cms-savebar">
          <div>
            <span style={{ fontSize: 12, color: status === "saved" ? "var(--c-optimal)" : "var(--ink-3)" }}>
              {status === "saving" ? "Saving…" : status === "saved" ? "Saved ✓" : "Auto-saves as you type"}
            </span>
            <button onClick={saveNow} className="cms-pill">Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Schedule row ────────────────────────────────────────────────────────────────

function ScheduleRow({ vaccineId, guideline, schedule, onChanged }: {
  vaccineId: string; guideline: Guideline; schedule: Schedule | null; onChanged: () => void;
}) {
  const [draft, setDraft] = useState({
    doses: schedule?.doses?.toString() ?? "",
    booster_months: schedule?.booster_months?.toString() ?? "",
    age_min: schedule?.age_min?.toString() ?? "",
    age_max: schedule?.age_max?.toString() ?? "",
    note: schedule?.note ?? "",
  });
  useEffect(() => {
    setDraft({
      doses: schedule?.doses?.toString() ?? "",
      booster_months: schedule?.booster_months?.toString() ?? "",
      age_min: schedule?.age_min?.toString() ?? "",
      age_max: schedule?.age_max?.toString() ?? "",
      note: schedule?.note ?? "",
    });
  }, [schedule?.id, schedule?.doses, schedule?.booster_months, schedule?.age_min, schedule?.age_max, schedule?.note]);

  async function save() {
    await fetch("/api/vaccinations/schedules", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vaccine_id: vaccineId, guideline_id: guideline.id, ...draft }),
    });
    onChanged();
  }
  async function remove() {
    if (!schedule) return;
    await fetch("/api/vaccinations/schedules", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: schedule.id }),
    });
    onChanged();
  }

  const cell = (k: keyof typeof draft, label: string, ph = "") => (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label style={miniLabel}>{label}</label>
      <input style={smallInput} type={k === "note" ? "text" : "number"} placeholder={ph}
        value={draft[k]} onChange={e => setDraft(p => ({ ...p, [k]: e.target.value }))} onBlur={save} />
    </div>
  );

  return (
    <div style={{ border: "1px solid var(--hair)", borderRadius: 8, padding: "12px 14px", marginBottom: 10, background: "var(--surface)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{guideline.name}</span>
        {schedule && <button onClick={remove} style={{ ...ghostBtn, padding: "4px 10px", fontSize: 12, color: "var(--c-atrisk)" }}>Remove</button>}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginBottom: 10 }}>
        {cell("doses", "Doses", "e.g. 2")}
        {cell("booster_months", "Booster (mo)", "e.g. 12")}
        {cell("age_min", "Age min")}
        {cell("age_max", "Age max")}
      </div>
      {cell("note", "Note")}
    </div>
  );
}

// ── Biomarker links ─────────────────────────────────────────────────────────────

function BiomarkerLinks({ vaccineId, links, allBiomarkers, onChanged }: {
  vaccineId: string; links: BiomarkerLink[]; allBiomarkers: BiomarkerRef[]; onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [newBio, setNewBio] = useState("");
  const [newRole, setNewRole] = useState<typeof LINK_ROLES[number]>("immunity");
  const nameOf = (id: string) => allBiomarkers.find(b => b.id === id)?.name ?? id;
  const linked = new Set(links.map(l => l.biomarker_id));
  const unlinked = allBiomarkers.filter(b => !linked.has(b.id));

  async function add() {
    if (!newBio) return;
    await fetch("/api/vaccinations/biomarker-links", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vaccine_id: vaccineId, biomarker_id: newBio, role: newRole, note: null }),
    });
    setAdding(false); setNewBio(""); setNewRole("immunity"); onChanged();
  }
  async function patch(id: string, body: { role?: string; note?: string }) {
    await fetch("/api/vaccinations/biomarker-links", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }),
    });
    onChanged();
  }
  async function remove(id: string) {
    await fetch("/api/vaccinations/biomarker-links", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }),
    });
    onChanged();
  }

  return (
    <div>
      <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: -4, marginBottom: 14 }}>
        Lab markers that prove immunity, active infection, exposure, or screening for this vaccine.
      </p>
      {links.length === 0 && !adding && (
        <div style={{ fontSize: 12, color: "var(--ink-3)", padding: "10px 12px", background: "var(--surface)", borderRadius: 6, marginBottom: 12 }}>No linked biomarkers yet.</div>
      )}
      {links.map(l => (
        <div key={l.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "10px 12px", border: "1px solid var(--hair)", borderRadius: 8, marginBottom: 8, background: "var(--surface)" }}>
          <span style={{ flex: 1.4, fontSize: 13, fontWeight: 500 }}>{nameOf(l.biomarker_id)}</span>
          <select value={l.role} onChange={e => patch(l.id, { role: e.target.value })} style={{ ...smallInput, flex: 0.9 }}>
            {LINK_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          <input defaultValue={l.note ?? ""} placeholder="Note…" onBlur={e => { if (e.target.value !== (l.note ?? "")) patch(l.id, { note: e.target.value }); }} style={{ ...smallInput, flex: 1.6 }} />
          <button onClick={() => remove(l.id)} style={chipRemoveBtn}>×</button>
        </div>
      ))}
      {adding ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
          <select value={newBio} onChange={e => setNewBio(e.target.value)} style={{ ...smallInput, flex: 2 }}>
            <option value="">Select biomarker…</option>
            {unlinked.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <select value={newRole} onChange={e => setNewRole(e.target.value as typeof newRole)} style={{ ...smallInput, flex: 1 }}>
            {LINK_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          <button onClick={add} disabled={!newBio} style={{ ...pillBtn, opacity: newBio ? 1 : 0.5 }}>Add</button>
          <button onClick={() => setAdding(false)} style={ghostBtn}>Cancel</button>
        </div>
      ) : (
        <button onClick={() => setAdding(true)} style={ghostBtn}>+ Add biomarker link</button>
      )}
    </div>
  );
}

// ── Condition rules panel ───────────────────────────────────────────────────────

function ConditionRulesPanel({ rules, onChanged }: { rules: ConditionRule[]; onChanged: () => void }) {
  const [form, setForm] = useState({ life_event_kind: "", label_pattern: "", flags: "", description: "" });
  const [saving, setSaving] = useState(false);

  async function add() {
    const flags = form.flags.split(",").map(s => s.trim()).filter(Boolean);
    if (!flags.length) return;
    setSaving(true);
    await fetch("/api/vaccinations/condition-rules", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        life_event_kind: form.life_event_kind || null, label_pattern: form.label_pattern || null,
        flags: JSON.stringify(flags), description: form.description || null,
      }),
    });
    setSaving(false); setForm({ life_event_kind: "", label_pattern: "", flags: "", description: "" }); onChanged();
  }
  async function remove(id: string) {
    await fetch(`/api/vaccinations/condition-rules/${id}`, { method: "DELETE" });
    onChanged();
  }

  return (
    <div className="cms-card" style={{ flex: 1, overflowY: "auto", padding: "24px 28px" }}>
      <h2 style={{ fontSize: 26, fontFamily: "var(--font-serif, 'Instrument Serif', serif)", margin: "0 0 4px", color: "var(--c-optimal)" }}>Condition rules</h2>
      <p style={{ fontSize: 13, color: "var(--ink-3)", marginTop: 0, marginBottom: 18, maxWidth: 640 }}>
        Each rule maps a life event (by kind and/or label pattern) to one or more flag codes. Vaccines whose <code>flags_contraindicated</code> intersect these flags show a contraindication.
      </p>
      <table className="history-table" style={{ width: "100%" }}>
        <thead>
          <tr><th>Event kind</th><th>Label pattern (LIKE)</th><th>Flags</th><th>Description</th><th></th></tr>
        </thead>
        <tbody>
          {rules.map(r => (
            <tr key={r.id}>
              <td style={{ fontSize: 13 }}>{r.life_event_kind ?? "any"}</td>
              <td style={{ fontSize: 13 }}>{r.label_pattern ?? "—"}</td>
              <td style={{ fontSize: 12 }}><code>{r.flags.join(", ")}</code></td>
              <td style={{ fontSize: 12, color: "var(--ink-3)" }}>{r.description ?? "—"}</td>
              <td><button onClick={() => remove(r.id)} style={{ ...ghostBtn, padding: "4px 10px", fontSize: 12, color: "var(--c-atrisk)" }}>Delete</button></td>
            </tr>
          ))}
          <tr style={{ background: "var(--surface)" }}>
            <td><input style={smallInput} placeholder="e.g. fertility" value={form.life_event_kind} onChange={e => setForm(p => ({ ...p, life_event_kind: e.target.value }))} /></td>
            <td><input style={smallInput} placeholder="e.g. %preg%" value={form.label_pattern} onChange={e => setForm(p => ({ ...p, label_pattern: e.target.value }))} /></td>
            <td><input style={smallInput} placeholder="no-live, egg" value={form.flags} onChange={e => setForm(p => ({ ...p, flags: e.target.value }))} /></td>
            <td><input style={smallInput} placeholder="Description" value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} /></td>
            <td><button onClick={add} disabled={saving || !form.flags} style={{ ...pillBtn, opacity: form.flags ? 1 : 0.5 }}>{saving ? "…" : "Add"}</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ── Shared bits ─────────────────────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 18 }}>
      <label style={{ display: "block", ...miniLabel, marginBottom: 8 }}>{label}</label>
      {children}
    </div>
  );
}

const miniLabel: React.CSSProperties = { fontSize: 11, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500 };
const sectionStyle: React.CSSProperties = { padding: "28px 24px 24px", marginBottom: 16 };
const inputStyle: React.CSSProperties = { width: "100%", padding: "10px 12px", border: "1px solid var(--hair)", borderRadius: 10, background: "var(--surface-2)", color: "var(--ink)", fontSize: 14, outline: "none" };
const smallInput: React.CSSProperties = { width: "100%", padding: "7px 10px", border: "1px solid var(--hair)", borderRadius: 8, background: "var(--surface-2)", color: "var(--ink)", fontSize: 12, outline: "none" };
const pillBtn: React.CSSProperties = { padding: "8px 16px", borderRadius: 999, background: "var(--c-optimal)", color: "var(--surface)", fontSize: 13, border: "none", cursor: "pointer", fontWeight: 500 };
const ghostBtn: React.CSSProperties = { padding: "8px 14px", borderRadius: 999, background: "var(--surface)", border: "1px solid var(--hair)", color: "var(--ink-2)", fontSize: 13, cursor: "pointer" };
const chipStyle: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 12px", borderRadius: 999, background: "var(--c-optimal-soft)", color: "var(--c-optimal)", fontSize: 12 };
const chipRemoveBtn: React.CSSProperties = { background: "transparent", color: "var(--c-optimal)", border: "none", fontSize: 16, cursor: "pointer", padding: "0 2px", lineHeight: 1 };
const rowStyle: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", padding: "8px 10px", borderRadius: 8, border: "none", background: "transparent", cursor: "pointer", marginBottom: 2 };
