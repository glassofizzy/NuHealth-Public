"use client";
import Link from "next/link";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import type { LifeEvent } from "@/lib/db";
import BiomarkerLibraryCMS from "./BiomarkerLibraryCMS";
import AISettingsTab from "./AISettingsTab";
import HealthContextTab from "./HealthContextTab";
import TracesTab from "./TracesTab";
import { SETTINGS_TABS, type SettingsTabId } from "./settingsTabs";

const CYCLE_PHASES = [
  "Menstruation", "Follicular", "Mid-cycle", "Luteal", "IVF stim",
  "Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester",
];
const EVENT_KINDS  = ["fertility", "surgery", "medication", "supplement", "condition"];

interface Props {
  lifeEvents: (LifeEvent & { children: LifeEvent[] })[];
  activeTab: SettingsTabId;
}

export default function SettingsClient({ lifeEvents: initialEvents, activeTab }: Props) {
  const router = useRouter();
  const [aiDirty, setAiDirty] = useState(false);

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Settings</h1>
          <p className="page-sub">Manage your profile, health context, life events, data, library, and AI settings.</p>
        </div>
      </div>

      <div className="trend-tabs" style={{ marginBottom: 28 }}>
        {SETTINGS_TABS.map(item => (
          <Link key={item.id} className={`trend-tab ${activeTab === item.id ? "active" : ""}`} href={item.href}>
            {item.label}
            {item.id === "ai" && aiDirty && <span style={{ color: "var(--c-borderline, #b8860b)", marginLeft: 4 }}>●</span>}
          </Link>
        ))}
      </div>

      {activeTab === "profile" && <ProfileTab />}
      {activeTab === "health-context" && <HealthContextTab />}
      {activeTab === "life-events" && (
        <LifeEventsManager initialEvents={initialEvents} onChanged={() => router.refresh()} />
      )}
      {activeTab === "data-recovery" && <DataTab />}
      {activeTab === "library" && <BiomarkerLibraryCMS />}
      {activeTab === "ai" && <AISettingsTab onDirtyChange={setAiDirty} />}
      {activeTab === "traces" && <TracesTab />}
    </div>
  );
}

function fmt(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface BackupFile {
  name: string;
  sizeBytes: number;
  createdAt: string;
}

const ETHNICITIES = ["Asian", "White", "Black", "Hispanic", "Other"];
// country_code → label. The latitude band (used as a climate relevance filter for
// AI insights) is derived server-side from the country in lib/localeDefaults.ts.
const COUNTRIES: [string, string][] = [
  ["SG", "Singapore"], ["MY", "Malaysia"], ["ID", "Indonesia"], ["PH", "Philippines"],
  ["IN", "India"], ["TH", "Thailand"], ["VN", "Vietnam"],
  ["GB", "United Kingdom"], ["US", "United States"], ["CA", "Canada"], ["AU", "Australia"],
  ["NZ", "New Zealand"], ["JP", "Japan"], ["KR", "South Korea"], ["DE", "Germany"], ["FR", "France"],
];

function ProfileTab() {
  const [sex,        setSex]        = useState<string>("");
  const [birthYear,  setBirthYear]  = useState<string>("");
  const [ethnicity,  setEthnicity]  = useState<string>("");
  const [country,    setCountry]    = useState<string>("");
  const [saving,     setSaving]     = useState(false);
  const [saved,      setSaved]      = useState(false);

  useEffect(() => {
    fetch("/api/profile")
      .then(r => r.json())
      .then(({ profile }: { profile: { sex: string | null; birth_year: number | null; ethnicity: string | null; country_code: string | null } | null }) => {
        if (profile) {
          setSex(profile.sex ?? "");
          setBirthYear(profile.birth_year ? String(profile.birth_year) : "");
          setEthnicity(profile.ethnicity ?? "");
          setCountry(profile.country_code ?? "");
        }
      });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    await fetch("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sex: sex || null,
        birth_year: birthYear ? parseInt(birthYear) : null,
        ethnicity: ethnicity || null,
        country_code: country || null,
        latitude_band: null, // derived from country_code at read time
      }),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  const currentYear = new Date().getFullYear();
  const age = birthYear && !isNaN(parseInt(birthYear)) ? currentYear - parseInt(birthYear) : null;

  return (
    <form onSubmit={save} className="card" style={{ maxWidth: 680, display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Your profile</div>
        <div style={{ fontSize: 13, color: "var(--ink-3)", lineHeight: 1.5 }}>
          Used to apply sex-specific reference ranges, age-adjusted interpretations (e.g. AMH), and personalise AI insights. Never shared.
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <div className="form-field">
          <label className="form-label">Sex assigned at birth</label>
          <select className="form-select" value={sex} onChange={e => setSex(e.target.value)}>
            <option value="">Not specified</option>
            <option value="F">Female</option>
            <option value="M">Male</option>
            <option value="other">Other / prefer not to say</option>
          </select>
        </div>

        <div className="form-field">
          <label className="form-label">Birth year{age ? ` · age ${age}` : ""}</label>
          <input
            className="form-input"
            type="number"
            min={1920}
            max={currentYear - 10}
            placeholder="e.g. 1988"
            value={birthYear}
            onChange={e => setBirthYear(e.target.value)}
          />
        </div>

        <div className="form-field">
          <label className="form-label">Ethnicity <span style={{ color: "var(--ink-4)", fontWeight: 400 }}>(affects some ranges)</span></label>
          <select className="form-select" value={ethnicity} onChange={e => setEthnicity(e.target.value)}>
            <option value="">Not specified</option>
            {ETHNICITIES.map(e => <option key={e} value={e}>{e}</option>)}
          </select>
        </div>

        <div className="form-field">
          <label className="form-label">Country <span style={{ color: "var(--ink-4)", fontWeight: 400 }}>(climate context for insights)</span></label>
          <select className="form-select" value={country} onChange={e => setCountry(e.target.value)}>
            <option value="">Not specified</option>
            {COUNTRIES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button type="submit" className="pill-btn" disabled={saving}>
          {saved ? "Saved ✓" : saving ? "Saving…" : "Save profile"}
        </button>
        {saved && (
          <span style={{ fontSize: 13, color: "var(--ink-3)" }}>
            Reference ranges will update on your next upload.
          </span>
        )}
      </div>
    </form>
  );
}

function DataTab() {
  const [backups, setBackups]   = useState<BackupFile[]>([]);
  const [loading, setLoading]   = useState(true);
  const [backing, setBacking]   = useState(false);
  const [message, setMessage]   = useState("");

  function loadBackups() {
    setLoading(true);
    fetch("/api/backup")
      .then(r => r.json())
      .then((d: { backups: BackupFile[] }) => { setBackups(d.backups); })
      .catch(() => setBackups([]))
      .finally(() => setLoading(false));
  }

  useEffect(() => { loadBackups(); }, []);

  async function backupNow() {
    setBacking(true);
    setMessage("");
    try {
      const res  = await fetch("/api/backup", { method: "POST" });
      const data = await res.json() as { file: string; sizeBytes: number };
      setMessage(`✓ Backup saved: ${data.file} (${fmt(data.sizeBytes)})`);
      loadBackups();
    } catch {
      setMessage("Backup failed — check the console.");
    } finally {
      setBacking(false);
    }
  }

  const latest = backups[0];

  return (
    <div style={{ maxWidth: 680 }}>
      {/* Stats row */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 14, marginBottom: 28 }}>
        {[
          { label: "Last backup", value: latest ? new Date(latest.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Never" },
          { label: "Backups stored", value: loading ? "…" : String(backups.length) },
          { label: "Latest size", value: latest ? fmt(latest.sizeBytes) : "—" },
        ].map(s => (
          <div key={s.label} className="card" style={{ padding: "16px 20px" }}>
            <div className="label" style={{ marginBottom: 6 }}>{s.label}</div>
            <div className="num" style={{ fontSize: 22 }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* Actions */}
      <div style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap", alignItems: "center" }}>
        <button className="pill-btn" onClick={backupNow} disabled={backing}>
          {backing ? "Backing up…" : "Backup now"}
        </button>
        <a className="pill-btn ghost" href="/api/export" download>
          Export all data as JSON
        </a>
        <a className="pill-btn ghost" href="/admin/biomarkers">
          Review new biomarkers
        </a>
        {message && <span style={{ fontSize: 13, color: "var(--c-optimal)" }}>{message}</span>}
      </div>

      <p style={{ fontSize: 13, color: "var(--ink-3)", marginBottom: 24, lineHeight: 1.6 }}>
        Monthly backups are created automatically on startup and kept for 2 years (<code>data/backups/</code>).
        Manual backups are timestamped and stored in the same folder.
        The JSON export contains every table — use it to migrate to another system.
      </p>

      {/* Backup list */}
      {!loading && backups.length > 0 && (
        <div className="card flush">
          <table className="history-table">
            <thead>
              <tr>
                <th style={{ paddingLeft: 20 }}>File</th>
                <th>Created</th>
                <th style={{ textAlign: "right", paddingRight: 20 }}>Size</th>
              </tr>
            </thead>
            <tbody>
              {backups.map(b => (
                <tr key={b.name}>
                  <td style={{ paddingLeft: 20 }}>
                    <code style={{ fontSize: 12 }}>{b.name}</code>
                  </td>
                  <td style={{ color: "var(--ink-3)", fontSize: 13 }}>
                    {new Date(b.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </td>
                  <td className="num" style={{ textAlign: "right", paddingRight: 20, color: "var(--ink-3)" }}>
                    {fmt(b.sizeBytes)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!loading && backups.length === 0 && (
        <p style={{ color: "var(--ink-4)", fontSize: 14 }}>No backups yet. Click "Backup now" to create one, or restart the app to trigger the automatic monthly backup.</p>
      )}
    </div>
  );
}

function LifeEventsManager({ initialEvents, onChanged }: { initialEvents: (LifeEvent & { children: LifeEvent[] })[]; onChanged: () => void }) {
  const [events, setEvents] = useState(initialEvents);
  const [showForm, setShowForm] = useState(false);
  const [parentId, setParentId] = useState<string | null>(null);

  const [label, setLabel]         = useState("");
  const [start, setStart]         = useState(new Date().toISOString().slice(0, 10));
  const [end, setEnd]             = useState("");
  const [kind, setKind]           = useState("fertility");
  const [dose, setDose]           = useState("");
  const [cyclePhase, setCyclePhase] = useState("");
  const [saving, setSaving]       = useState(false);

  async function addEvent(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/life-events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label, startDate: start, endDate: end || null, kind, parentId, dose: dose || null,
          cyclePhase: kind === "fertility" && !parentId ? cyclePhase || null : null,
        }),
      });
      const { id } = await res.json() as { id: string };
      const newEvent = { id, parent_id: parentId, label, start_date: start, end_date: end || null, kind, dose: dose || null, notes: null, cycle_phase: kind === "fertility" && !parentId ? cyclePhase || null : null, children: [] };
      if (parentId) {
        setEvents(prev => prev.map(p => p.id === parentId ? { ...p, children: [...p.children, newEvent] } : p));
      } else {
        setEvents(prev => [...prev, newEvent]);
      }
      setLabel(""); setEnd(""); setDose(""); setCyclePhase(""); setShowForm(false); setParentId(null);
      onChanged();
    } finally {
      setSaving(false);
    }
  }

  async function deleteEvent(id: string) {
    await fetch("/api/life-events", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    setEvents(prev => prev.filter(e => e.id !== id).map(e => ({ ...e, children: e.children.filter(c => c.id !== id) })));
    onChanged();
  }

  return (
    <div style={{ maxWidth: 680 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
        <div className="label">Life events & interventions</div>
        <button className="pill-btn ghost" onClick={() => { setShowForm(true); setParentId(null); }}>+ Add event</button>
      </div>

      {events.length === 0 && !showForm && (
        <p style={{ color: "var(--ink-3)", fontSize: 14 }}>No life events yet. Add IVF rounds, surgeries, supplements, and other interventions to see them on your charts.</p>
      )}

      {events.map(ev => (
        <div key={ev.id} style={{ marginBottom: 12 }}>
          <div className="doc-row">
            <div style={{ width: 10, height: 10, borderRadius: "50%", background: `var(--c-event-${ev.kind})`, marginTop: 2, flexShrink: 0 }} />
            <div>
              <div className="doc-name">
                {ev.label}
                {ev.cycle_phase && <span className="phase-tag" style={{ marginLeft: 8 }}>{ev.cycle_phase}</span>}
              </div>
              <div className="doc-meta">
                {ev.start_date}{ev.end_date ? ` – ${ev.end_date}` : " (ongoing)"}
                {ev.dose ? ` · ${ev.dose}` : ""}
              </div>
            </div>
            <button className="pill-btn ghost" style={{ fontSize: 12, padding: "5px 10px" }}
              onClick={() => { setShowForm(true); setParentId(ev.id); }}>
              + child
            </button>
            <button onClick={() => deleteEvent(ev.id)} style={{ color: "var(--ink-4)", fontSize: 13 }}>Remove</button>
          </div>
          {ev.children.length > 0 && (
            <div style={{ paddingLeft: 24, marginTop: 4, display: "flex", flexDirection: "column", gap: 4 }}>
              {ev.children.map(c => (
                <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 13, color: "var(--ink-2)", padding: "6px 12px", background: "var(--bg-2)", borderRadius: "var(--rad-sm)" }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: `var(--c-event-${c.kind})`, flexShrink: 0 }} />
                  <span style={{ flex: 1 }}>{c.label}{c.dose ? ` · ${c.dose}` : ""}</span>
                  <span style={{ color: "var(--ink-4)" }}>{c.start_date}{c.end_date ? `–${c.end_date}` : ""}</span>
                  <button onClick={() => deleteEvent(c.id)} style={{ color: "var(--ink-4)", fontSize: 12 }}>✕</button>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      {showForm && (
        <form onSubmit={addEvent} className="card" style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="modal-title" style={{ fontSize: 18, margin: 0 }}>
            {parentId ? `Add item under "${events.find(e => e.id === parentId)?.label}"` : "New life event"}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div className="form-field" style={{ gridColumn: "1/-1" }}>
              <label className="form-label">Label *</label>
              <input className="form-input" value={label} onChange={e => setLabel(e.target.value)} placeholder="e.g. IVF Round 1, Gonal-F 150 IU" required />
            </div>
            <div className="form-field">
              <label className="form-label">Kind</label>
              <select className="form-select" value={kind} onChange={e => setKind(e.target.value)}>
                {EVENT_KINDS.map(k => <option key={k} value={k}>{k.charAt(0).toUpperCase() + k.slice(1)}</option>)}
              </select>
            </div>
            <div className="form-field">
              <label className="form-label">Dose (optional)</label>
              <input className="form-input" value={dose} onChange={e => setDose(e.target.value)} placeholder="e.g. 150 IU / 20mg" />
            </div>
            {kind === "fertility" && !parentId && (
              <div className="form-field" style={{ gridColumn: "1/-1" }}>
                <label className="form-label">Cycle phase (optional)</label>
                <select className="form-select" value={cyclePhase} onChange={e => setCyclePhase(e.target.value)}>
                  <option value="">Not specified</option>
                  {CYCLE_PHASES.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
                <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
                  When set, hormone readings within this event&apos;s date range will use this phase&apos;s reference ranges.
                </div>
              </div>
            )}
            <div className="form-field">
              <label className="form-label">Start date *</label>
              <input className="form-input" type="date" value={start} onChange={e => setStart(e.target.value)} required />
            </div>
            <div className="form-field">
              {/* End date is required for Menstruation/Follicular/Mid-cycle/Luteal so the chart can render a phase band */}
              {(() => {
                const phaseNeedsEnd = kind === "fertility" && ["Menstruation", "Follicular", "Mid-cycle", "Luteal"].includes(cyclePhase);
                return (
                  <>
                    <label className="form-label">
                      End date{phaseNeedsEnd && <span style={{ color: "var(--c-atrisk)" }}> *</span>}
                    </label>
                    <input
                      className="form-input"
                      type="date"
                      value={end}
                      onChange={e => setEnd(e.target.value)}
                      required={phaseNeedsEnd}
                      min={start || undefined}
                    />
                    {phaseNeedsEnd && (
                      <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
                        Required for {cyclePhase} phase — used to draw the phase range band on your trend chart.
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <button type="submit" className="pill-btn" disabled={saving}>{saving ? "Saving…" : "Add"}</button>
            <button type="button" className="pill-btn ghost" onClick={() => { setShowForm(false); setParentId(null); }}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
