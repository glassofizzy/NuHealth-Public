"use client";
import { useState } from "react";
import {
  OBSERVATION_KINDS, OBSERVATION_SEVERITIES, OBSERVATION_KIND_LABEL, severityTone,
  type ObservationKind, type ObservationLog,
} from "@/lib/observationTypes";

function fmtDate(d: string): string {
  return new Date(d).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}
function today(): string { return new Date().toISOString().slice(0, 10); }

/** Per-entity symptom / side-effect / note log — used in the treatment + chapter drawers. */
export function ObservationLogEditor({ subjectType, subjectId, logs, label, addLabel, defaultKind, onChanged }: {
  subjectType: "treatment_record" | "health_chapter";
  subjectId: string;
  logs: ObservationLog[];
  label: string;
  addLabel: string;
  defaultKind: ObservationKind;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<ObservationKind>(defaultKind);
  const [text, setText] = useState("");
  const [severity, setSeverity] = useState("");
  const [loggedAt, setLoggedAt] = useState(today);
  const [duration, setDuration] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = () => { setText(""); setSeverity(""); setDuration(""); setKind(defaultKind); setLoggedAt(today()); setAdding(false); };

  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    await fetch("/api/observations", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject_type: subjectType, subject_id: subjectId, kind, text: text.trim(),
        severity: severity || null, logged_at: loggedAt, duration: duration.trim() || null,
      }),
    });
    setBusy(false); reset(); onChanged();
  };
  const remove = async (id: string) => {
    await fetch(`/api/observations/${id}`, { method: "DELETE" }); onChanged();
  };

  return (
    <div style={{ marginTop: 22 }}>
      <div className="label" style={{ marginBottom: 8 }}>{label}</div>
      {logs.length === 0 && !adding && <div className="vax-row-detail" style={{ marginBottom: 8 }}>Nothing logged yet</div>}
      {logs.length > 0 && (
        <div className="obs-list">
          {logs.map(l => (
            <div key={l.id} className="obs-item">
              <span className="obs-kind">{OBSERVATION_KIND_LABEL[l.kind]}</span>
              <span className="obs-text">{l.text}</span>
              {l.severity && <span className={`status-pill ${severityTone(l.severity)}`}>{l.severity}</span>}
              <span className="obs-meta">{fmtDate(l.logged_at)}{l.duration ? ` · ${l.duration}` : ""}</span>
              <button className="tx-link-x" onClick={() => remove(l.id)} aria-label="Delete log">×</button>
            </div>
          ))}
        </div>
      )}
      {adding ? (
        <div className="obs-form">
          <div className="obs-form-row">
            <select className="vax-input" value={kind} onChange={e => setKind(e.target.value as ObservationKind)}>
              {OBSERVATION_KINDS.map(k => <option key={k} value={k}>{OBSERVATION_KIND_LABEL[k]}</option>)}
            </select>
            <input className="vax-input" placeholder="What happened?" autoFocus value={text} onChange={e => setText(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") add(); if (e.key === "Escape") reset(); }} />
          </div>
          <div className="obs-form-row">
            <select className="vax-input" value={severity} onChange={e => setSeverity(e.target.value)}>
              <option value="">No severity</option>
              {OBSERVATION_SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <input type="date" className="vax-input" value={loggedAt} onChange={e => setLoggedAt(e.target.value)} />
            <input className="vax-input" placeholder="Duration (e.g. 3 days)" value={duration} onChange={e => setDuration(e.target.value)} />
          </div>
          <div className="obs-form-foot">
            <button className="pill-btn ghost" onClick={reset}>Cancel</button>
            <button className="pill-btn" disabled={busy || !text.trim()} onClick={add}>{busy ? "Adding…" : "Add log"}</button>
          </div>
        </div>
      ) : (
        <button className="pill-btn ghost" onClick={() => setAdding(true)}>{addLabel}</button>
      )}
    </div>
  );
}
