"use client";
import { useState } from "react";

/**
 * Shared scaffolding for the library CMS surfaces (Drug, Procedure/Therapy) —
 * extracted from the NutritionLibraryCMS pattern. Provides the common styles,
 * the labelled Field wrapper, a config-driven RowsEditor that renders every
 * object-array field (indications, dosing, interactions, contraindications,
 * side effects, monitoring, alternatives, risks…), and a StringListEditor for
 * plain string[] fields (preparation, precautions, brand names…).
 *
 * The master/detail shell, autosave lifecycle, and enrich→review gate stay in
 * each CMS component (they differ per schema) but reuse these primitives + styles.
 */

// ── Styles (ported from NutritionLibraryCMS) ──────────────────────────────────

export const inputStyle: React.CSSProperties = { width: "100%", padding: "10px 12px", border: "1px solid var(--hair)", borderRadius: 10, background: "var(--surface-2)", color: "var(--ink)", fontSize: 14, outline: "none" };
export const smallInput: React.CSSProperties = { width: "100%", padding: "7px 10px", border: "1px solid var(--hair)", borderRadius: 8, background: "var(--surface-2)", color: "var(--ink)", fontSize: 12, outline: "none" };
export const pillBtn: React.CSSProperties = { padding: "8px 16px", borderRadius: 999, background: "var(--c-optimal)", color: "var(--surface)", fontSize: 13, border: "none", cursor: "pointer", fontWeight: 500 };
export const ghostBtn: React.CSSProperties = { padding: "8px 14px", borderRadius: 999, background: "var(--surface)", border: "1px solid var(--hair)", color: "var(--ink-2)", fontSize: 13, cursor: "pointer" };
export const chipStyle: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 12px", borderRadius: 999, background: "var(--c-optimal-soft)", color: "var(--c-optimal)", fontSize: 12 };
export const chipRemoveBtn: React.CSSProperties = { background: "transparent", color: "var(--c-optimal)", border: "none", fontSize: 16, cursor: "pointer", padding: "0 2px", lineHeight: 1 };
export const rowStyle: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", padding: "8px 10px", borderRadius: 8, border: "none", background: "transparent", cursor: "pointer", marginBottom: 2 };
export const sectionStyle: React.CSSProperties = { padding: "28px 24px 24px", marginBottom: 16 };

export const SEVERITY_COLORS: Record<string, string> = { contra: "var(--c-atrisk)", warning: "var(--c-atrisk)", caution: "var(--c-borderline)", info: "var(--ink-3)" };
export const EVIDENCE_COLORS: Record<string, string> = { strong: "var(--c-optimal)", moderate: "var(--c-borderline)", weak: "var(--ink-3)", emerging: "var(--c-atrisk)" };

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 18 }}>
      <label style={{ display: "block", fontSize: 11, textTransform: "uppercase" as const, letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 8 }}>{label}</label>
      {children}
    </div>
  );
}

// ── Config-driven object-array editor ─────────────────────────────────────────

export type ColKind = "text" | "num" | "select" | "bool";
export interface Col {
  key: string;
  label: string;
  placeholder?: string;
  flex?: number;
  kind?: ColKind;             // default "text"
  options?: string[];        // for kind "select"
}

function emptyRow(cols: Col[]): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const c of cols) {
    if (c.kind === "num") o[c.key] = null;
    else if (c.kind === "bool") o[c.key] = false;
    else if (c.kind === "select") o[c.key] = c.options?.[0] ?? "";
    else o[c.key] = "";
  }
  return o;
}

function Cell({ col, value, onChange }: { col: Col; value: unknown; onChange: (v: unknown) => void }) {
  const grid: React.CSSProperties = { ...smallInput };
  if (col.kind === "num") {
    return <input type="number" value={value != null ? String(value) : ""} placeholder={col.placeholder ?? col.label}
      onChange={e => onChange(e.target.value === "" ? null : parseFloat(e.target.value))} style={grid} />;
  }
  if (col.kind === "bool") {
    return (
      <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
        <input type="checkbox" checked={Boolean(value)} onChange={e => onChange(e.target.checked)} />
        <span>{value ? "Yes" : "No"}</span>
      </label>
    );
  }
  if (col.kind === "select") {
    return (
      <select value={String(value ?? "")} onChange={e => onChange(e.target.value)} style={grid}>
        {(col.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  return <input value={String(value ?? "")} placeholder={col.placeholder ?? col.label} onChange={e => onChange(e.target.value)} style={grid} />;
}

/**
 * Renders an editable table for an array of homogeneous objects, driven by a
 * column config. `requiredKey` (defaults to the first column) must be non-empty
 * for a new row to be added.
 */
export function RowsEditor<T>({ rows, cols, onChange, requiredKey }: {
  rows: T[];
  cols: Col[];
  onChange: (rows: T[]) => void;
  requiredKey?: string;
}) {
  const data = rows as unknown as Record<string, unknown>[];
  const emit = (next: Record<string, unknown>[]) => onChange(next as unknown as T[]);
  const [draft, setDraft] = useState<Record<string, unknown>>(() => emptyRow(cols));
  const reqKey = requiredKey ?? cols[0].key;
  const template = `${cols.map(c => `${c.flex ?? 1}fr`).join(" ")} 0.3fr`;

  function update(idx: number, key: string, v: unknown) {
    emit(data.map((r, i) => i === idx ? { ...r, [key]: v } : r));
  }
  function remove(idx: number) { emit(data.filter((_, i) => i !== idx)); }
  function add() {
    const req = draft[reqKey];
    if (typeof req !== "string" || !req.trim()) return;
    emit([...data, draft]);
    setDraft(emptyRow(cols));
  }

  return (
    <div style={{ marginBottom: 12 }}>
      {data.length > 0 && (
        <div style={{ borderRadius: 6, border: "1px solid var(--hair)", overflow: "hidden", marginBottom: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: template, gap: 6, padding: "7px 10px", background: "var(--surface)", fontSize: 10, textTransform: "uppercase" as const, color: "var(--ink-3)", fontWeight: 500, borderBottom: "1px solid var(--hair)" }}>
            {cols.map(c => <div key={c.key}>{c.label}</div>)}
            <div />
          </div>
          {data.map((r, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: template, gap: 6, padding: "8px 10px", alignItems: "center", borderBottom: "1px solid var(--hair)" }}>
              {cols.map(c => <Cell key={c.key} col={c} value={r[c.key]} onChange={v => update(i, c.key, v)} />)}
              <button onClick={() => remove(i)} style={chipRemoveBtn}>×</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: template, gap: 6, alignItems: "center" }}>
        {cols.map(c => <Cell key={c.key} col={c} value={draft[c.key]} onChange={v => setDraft(p => ({ ...p, [c.key]: v }))} />)}
        <button onClick={add} style={{ ...pillBtn, padding: "7px 10px", fontSize: 12 }}>+</button>
      </div>
    </div>
  );
}

// ── Plain string[] editor (chips) ─────────────────────────────────────────────

export function StringListEditor({ items, onChange, placeholder }: { items: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [val, setVal] = useState("");
  function add() {
    const t = val.trim();
    if (!t) return;
    onChange([...items, t]);
    setVal("");
  }
  return (
    <div>
      {items.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
          {items.map((it, i) => (
            <span key={i} style={chipStyle}>
              <span>{it}</span>
              <button onClick={() => onChange(items.filter((_, j) => j !== i))} style={chipRemoveBtn}>×</button>
            </span>
          ))}
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <input value={val} placeholder={placeholder ?? "Add…"} onChange={e => setVal(e.target.value)} onKeyDown={e => e.key === "Enter" && add()} style={{ ...smallInput, flex: 1 }} />
        <button onClick={add} style={pillBtn}>Add</button>
      </div>
    </div>
  );
}
