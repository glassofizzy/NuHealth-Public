"use client";

import { useEffect, useState } from "react";
import { SYMPTOMS, SYMPTOM_GROUPS } from "@/lib/symptoms";

interface SymptomRow { symptom: string; severity: string | null; active: number }

const SEVERITIES = ["mild", "moderate", "severe"];

export default function SymptomChecklist() {
  const [rows, setRows] = useState<Record<string, SymptomRow>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/symptoms")
      .then(r => r.json())
      .then(({ symptoms }: { symptoms: SymptomRow[] }) => {
        const map: Record<string, SymptomRow> = {};
        for (const s of symptoms) map[s.symptom] = { symptom: s.symptom, severity: s.severity, active: s.active };
        setRows(map);
        setLoading(false);
      });
  }, []);

  async function update(key: string, patch: Partial<SymptomRow>) {
    const current = rows[key] ?? { symptom: key, severity: null, active: 0 };
    const next = { ...current, ...patch };
    setRows(r => ({ ...r, [key]: next }));
    await fetch("/api/symptoms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symptom: key, active: !!next.active, severity: next.severity }),
    });
  }

  if (loading) {
    return <div style={{ fontSize: 13, color: "var(--ink-3)" }}>Loading symptoms…</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {SYMPTOM_GROUPS.map(group => (
        <div key={group}>
          <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", color: "var(--ink-3)", marginBottom: 8 }}>
            {group}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {SYMPTOMS.filter(s => s.group === group).map(s => {
              const row = rows[s.key];
              const active = !!row?.active;
              return (
                <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, cursor: "pointer", fontSize: 14 }}>
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={e => update(s.key, { active: e.target.checked ? 1 : 0, severity: e.target.checked ? (row?.severity ?? "moderate") : null })}
                    />
                    {s.label}
                  </label>
                  {active && (
                    <select
                      className="form-select"
                      style={{ width: 130, padding: "4px 8px", fontSize: 12 }}
                      value={row?.severity ?? "moderate"}
                      onChange={e => update(s.key, { severity: e.target.value })}
                    >
                      {SEVERITIES.map(sev => <option key={sev} value={sev}>{sev}</option>)}
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
