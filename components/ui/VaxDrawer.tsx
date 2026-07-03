"use client";
import { useState } from "react";
import type { Vaccine, VaccineSchedule, VaccineDose, VaccineBiomarkerLink } from "@/lib/vaccineTypes";
import { vaxGuidance, type VaxStatusResult, type ContraFlag } from "@/lib/vaccineEngine";

const STATUS_CLASS: Record<string, string> = {
  complete: "status-optimal", due: "status-borderline", overdue: "status-atrisk", na: "status-na",
};

export function statusPill(res: VaxStatusResult) {
  if (res.antibodyDetected) {
    return (
      <span className="status-pill status-optimal vax-immune-pill" title="Confirmed by antibody test">
        {res.label}
        <span className="vax-serology-dot" aria-hidden="true">Ab</span>
      </span>
    );
  }
  return (
    <span className={`status-pill ${STATUS_CLASS[res.state] ?? ""}`}>
      {res.label}
    </span>
  );
}

export function formatDate(d: string | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}

// ── Dose track dots ───────────────────────────────────────────────────────────

export function DoseTrack({ given, required }: { given: number; required: number | null }) {
  if (!required) return null;
  return (
    <span className="vax-dosetrack">
      {Array.from({ length: required }, (_, i) => (
        <span key={i} className={`vax-dot${i < given ? " filled" : ""}`} />
      ))}
    </span>
  );
}

// ── VaxDrawer ─────────────────────────────────────────────────────────────────

export function VaxDrawer({
  vaccine, schedule, status, myDoses, links, guidance, flags, onClose, onAddDose,
}: {
  vaccine: Vaccine;
  schedule: VaccineSchedule | null;
  status: VaxStatusResult;
  myDoses: VaccineDose[];
  links: VaccineBiomarkerLink[];
  guidance: ReturnType<typeof vaxGuidance>;
  flags: ContraFlag[];
  onClose: () => void;
  onAddDose: () => void;
}) {
  const [tab, setTab] = useState<"overview" | "history" | "biomarkers">("overview");
  const [openAcc, setOpenAcc] = useState<string | null>(null);
  const myFlags = flags.filter(f => f.vaccine.id === vaccine.id);

  const toneClass = {
    complete: "tone-optimal", due: "tone-borderline", overdue: "tone-atrisk", na: "tone-na",
  }[status.state] ?? "tone-na";

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer drawer-right" style={{ width: 480 }}>
        <div className="drawer-head">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span className="vax-type-tag">{vaccine.type}</span>
            {statusPill(status)}
          </div>
          <button className="drawer-close" onClick={onClose}>✕</button>
        </div>
        <div className="drawer-content" style={{ padding: "24px 28px" }}>
          <h2 className="drawer-title" style={{ fontSize: 28, margin: "0 0 4px" }}>{vaccine.name}</h2>
          {vaccine.abbr && <div className="label" style={{ marginBottom: 16 }}>{vaccine.abbr}</div>}

          {/* Contraindication banners */}
          {myFlags.map(f => (
            <div key={`${f.condition.id}-${f.severity}`} className={`vax-banner ${f.severity}`} style={{ marginBottom: 12 }}>
              <div className="vax-banner-mark">{f.severity === "block" ? "!" : "→"}</div>
              <div className="vax-banner-body">
                <div className="vax-banner-head">
                  <span className="vax-banner-title">{f.severity === "block" ? "Contraindicated" : "Recommended"}</span>
                  <span className="vax-banner-tag muted">{f.condition.label}</span>
                </div>
                <p className="vax-banner-msg">{f.message}</p>
              </div>
            </div>
          ))}

          {/* Decision card */}
          <div className={`vax-decision ${toneClass}`} style={{ marginTop: myFlags.length ? 0 : 0 }}>
            <div className="label">{status.state === "complete" ? "Status" : "Action needed"}</div>
            <p className="vax-split-lead">{status.label}</p>
            <p className="vax-split-body">{status.detail}</p>
          </div>

          {/* Tab bar */}
          <div className="vax-tabbar">
            {(["overview", "history", "biomarkers"] as const).map(t => (
              <button key={t} className={`vax-tab${tab === t ? " active" : ""}`} onClick={() => setTab(t)}>
                {t === "overview" ? "Overview" : t === "history" ? `Doses (${myDoses.length})` : "Lab links"}
              </button>
            ))}
          </div>

          {tab === "overview" && (
            <div className="vax-tabpanel">
              {vaccine.about && <p className="vax-about">{vaccine.about}</p>}

              {/* How often */}
              <div className="vax-howoften">
                <div className="vax-howoften-head">
                  <span className="vax-howoften-title">Schedule</span>
                  {schedule && <span className="vax-howoften-guide">{schedule.guideline_id.toUpperCase()}</span>}
                </div>
                <div className="vax-howoften-grid">
                  <div className="vax-ho-row"><span className="vax-ho-key">How often</span><span className="vax-ho-val">{guidance.cadence}</span></div>
                  <div className="vax-ho-row"><span className="vax-ho-key">Who</span><span className="vax-ho-val">{guidance.who}</span></div>
                  {guidance.sexNote && <div className="vax-ho-row"><span className="vax-ho-key">Note</span><span className="vax-ho-val">{guidance.sexNote}</span></div>}
                  {guidance.serology && <div className="vax-ho-row"><span className="vax-ho-key">Lab tests</span><span className="vax-ho-val">{guidance.serology}</span></div>}
                  {schedule?.note && <div className="vax-ho-row"><span className="vax-ho-key">Details</span><span className="vax-ho-val">{schedule.note}</span></div>}
                </div>
              </div>

              {/* Accordions: side effects, contraindications, interactions */}
              {(["side_effects", "contraindications", "interactions"] as const).map(key => {
                const items: string[] = vaccine[key] as string[];
                if (!items.length) return null;
                const label = key === "side_effects" ? "Side effects" : key === "contraindications" ? "Contraindications" : "Interactions";
                return (
                  <div key={key} className={`vax-acc${openAcc === key ? " open" : ""}`}>
                    <button className="vax-acc-head" onClick={() => setOpenAcc(openAcc === key ? null : key)}>
                      {label}
                      <span className="vax-acc-chevron">{openAcc === key ? "−" : "+"}</span>
                    </button>
                    {openAcc === key && (
                      <div className="vax-acc-body">
                        <ul className="vax-ul">{items.map((s, i) => <li key={i}>{s}</li>)}</ul>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {tab === "history" && (
            <div className="vax-tabpanel">
              <button className="pill-btn" style={{ marginBottom: 16 }} onClick={onAddDose}>+ Add dose</button>
              {myDoses.length === 0 ? (
                <p style={{ color: "var(--ink-3)", fontSize: 14 }}>No doses recorded yet.</p>
              ) : (
                <div className="vax-dose-list">
                  {myDoses.map(d => (
                    <div key={d.id} className="vax-dose-card">
                      <div className="vax-dose-meta">
                        {d.dose_num && <span className="vax-dose-num">Dose {d.dose_num}</span>}
                        <span className="vax-dose-date">{formatDate(d.date)}</span>
                        {d.brand && <span className="vax-dose-brand">{d.brand}</span>}
                        {d.location && <span className="vax-dose-site">{d.location}</span>}
                      </div>
                      {d.lot_number && <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 6 }}>Lot: {d.lot_number}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "biomarkers" && (
            <div className="vax-tabpanel">
              {links.length === 0 ? (
                <p style={{ color: "var(--ink-3)", fontSize: 14 }}>No linked biomarkers for this vaccine.</p>
              ) : (
                <>
                  <p className="vax-bio-intro">These lab tests are used to assess immunity or exposure status related to this vaccine.</p>
                  <div className="vax-bio-grid">
                    {links.map(l => (
                      <div key={l.id} className="vax-bio-item">
                        <div className="vax-bio-top">
                          <span className="vax-bio-name">{l.biomarker_id}</span>
                          <span className={`vax-bio-role role-${l.role}`}>{l.role}</span>
                        </div>
                        {l.note && <p className="vax-bio-note">{l.note}</p>}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}

// ── AddDoseModal ──────────────────────────────────────────────────────────────

export function AddDoseModal({ vaccine, onClose, onSaved }: { vaccine: Vaccine; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ date: "", dose_num: "", brand: "", location: "", lot_number: "", provider: "" });
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!form.date) return;
    setSaving(true);
    await fetch("/api/vaccinations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "dose",
        vaccine_id: vaccine.id,
        date: form.date,
        dose_num: form.dose_num ? Number(form.dose_num) : null,
        brand: form.brand || null,
        location: form.location || null,
        lot_number: form.lot_number || null,
        provider: form.provider || null,
      }),
    });
    setSaving(false);
    onSaved();
  };

  return (
    <>
      <div className="drawer-backdrop" style={{ zIndex: 60 }} onClick={onClose} />
      <div className="vax-modal">
        <div className="vax-modal-head">
          <h3 style={{ margin: 0 }}>Add dose — {vaccine.name}</h3>
          <button className="drawer-close" onClick={onClose}>✕</button>
        </div>
        <div className="vax-modal-body">
          <div className="vax-form-grid">
            {(["date", "dose_num", "brand", "location", "lot_number", "provider"] as const).map(k => (
              <div key={k} className="vax-field">
                <label className="label">{k.replace("_", " ").replace(/\b\w/g, c => c.toUpperCase())}</label>
                <input
                  className="vax-input"
                  type={k === "date" ? "date" : "text"}
                  value={form[k]}
                  onChange={e => setForm(prev => ({ ...prev, [k]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <div className="vax-modal-foot">
            <button className="pill-btn ghost" onClick={onClose}>Cancel</button>
            <button className="pill-btn" disabled={!form.date || saving} onClick={save}>
              {saving ? "Saving…" : "Save dose"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
