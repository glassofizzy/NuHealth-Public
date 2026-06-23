"use client";

/**
 * RetrievalOutcomeModal — Entry/edit form for egg retrieval outcome data.
 */

import React, { useState, useEffect } from "react";
import type { RetrievalOutcome, RetrievalOutcomeInput, BlastocystEntry, IvfCycle } from "@/lib/db";
import { validateRetrievalOutcome } from "@/lib/ivfRetrievalUtils";
import IvfIcon from "./IvfIcon";

interface RetrievalOutcomeModalProps {
  cycle: IvfCycle;
  existing: RetrievalOutcome | null;
  onSave: (outcome: RetrievalOutcome) => void;
  onClose: () => void;
}

function emptyBlastocyst(): BlastocystEntry {
  return { day: 5, grade: "", count: 1 };
}

export default function RetrievalOutcomeModal({
  cycle,
  existing,
  onSave,
  onClose,
}: RetrievalOutcomeModalProps) {
  const [status, setStatus] = useState<"completed" | "cancelled">(existing?.status ?? "completed");
  const [retrievalDate, setRetrievalDate] = useState(
    existing?.retrieval_date ?? cycle.retrieval_date ?? ""
  );
  const [eggsRetrieved, setEggsRetrieved] = useState<string>(
    existing?.eggs_retrieved != null ? String(existing.eggs_retrieved) : ""
  );
  const [eggsMature, setEggsMature] = useState<string>(
    existing?.eggs_mature != null ? String(existing.eggs_mature) : ""
  );
  const [eggsFertilized, setEggsFertilized] = useState<string>(
    existing?.eggs_fertilized != null ? String(existing.eggs_fertilized) : ""
  );
  const [outcomeNotes, setOutcomeNotes] = useState(existing?.outcome_notes ?? "");
  const [pgtaDone, setPgtaDone] = useState(existing?.pgt_a_done === 1);
  const [euploidCount, setEuploidCount] = useState<string>(
    existing?.euploid_count != null ? String(existing.euploid_count) : ""
  );
  const [blastocysts, setBlastocysts] = useState<BlastocystEntry[]>(
    existing?.blastocysts.length ? [...existing.blastocysts] : []
  );
  const [discussionPoints, setDiscussionPoints] = useState<string[]>(
    existing?.discussion_points.length ? [...existing.discussion_points] : [""]
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Derived validation warnings.
  const numOrNull = (s: string) => s.trim() === "" ? null : Number(s);
  const validation = validateRetrievalOutcome({
    eggs_retrieved: numOrNull(eggsRetrieved),
    eggs_mature: numOrNull(eggsMature),
    eggs_fertilized: numOrNull(eggsFertilized),
    blastocysts,
    status,
  });

  function addBlastocyst() {
    setBlastocysts(prev => [...prev, emptyBlastocyst()]);
  }

  function updateBlastocyst(i: number, field: keyof BlastocystEntry, value: string | number) {
    setBlastocysts(prev => prev.map((b, idx) => idx === i ? { ...b, [field]: value } : b));
  }

  function removeBlastocyst(i: number) {
    setBlastocysts(prev => prev.filter((_, idx) => idx !== i));
  }

  function addDiscussionPoint() {
    setDiscussionPoints(prev => [...prev, ""]);
  }

  function updateDiscussionPoint(i: number, val: string) {
    setDiscussionPoints(prev => prev.map((p, idx) => idx === i ? val : p));
  }

  function removeDiscussionPoint(i: number) {
    setDiscussionPoints(prev => prev.filter((_, idx) => idx !== i));
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const payload: RetrievalOutcomeInput = {
        cycle_id: cycle.id,
        status,
        retrieval_date: retrievalDate || null,
        eggs_retrieved: numOrNull(eggsRetrieved),
        eggs_mature: numOrNull(eggsMature),
        eggs_fertilized: numOrNull(eggsFertilized),
        outcome_notes: outcomeNotes.trim() || null,
        pgt_a_done: pgtaDone ? 1 : 0,
        euploid_count: pgtaDone ? numOrNull(euploidCount) : null,
        blastocysts,
        discussion_points: discussionPoints.filter(p => p.trim()),
      };

      const res = await fetch(`/api/ivf/cycles/${cycle.id}/retrieval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Failed to save");
      }

      const { outcome } = await res.json();
      onSave(outcome);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setSaving(false);
    }
  }

  const labelStyle: React.CSSProperties = { fontSize: "12px", color: "var(--ink-3)", fontWeight: "500", marginBottom: "4px", display: "block" };
  const inputStyle: React.CSSProperties = { width: "100%", padding: "8px 10px", borderRadius: "8px", border: "1.5px solid var(--hair)", background: "var(--surface)", fontSize: "14px", color: "var(--ink)", boxSizing: "border-box" };

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 200 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="modal"
        style={{ maxHeight: "90vh", overflowY: "auto", padding: "28px" }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "24px" }}>
          <h2 style={{ fontFamily: "var(--font-serif)", fontSize: "20px", margin: 0 }}>
            {existing ? "Edit Retrieval Results" : "Add Retrieval Results"}
          </h2>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", padding: "4px", color: "var(--ink-3)" }}>
            <IvfIcon name="x" size={18} />
          </button>
        </div>

        {/* Status */}
        <div style={{ marginBottom: "20px" }}>
          <label style={labelStyle}>Status</label>
          <div style={{ display: "flex", gap: "8px" }}>
            {(["completed", "cancelled"] as const).map(s => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                style={{
                  padding: "6px 14px",
                  borderRadius: "8px",
                  border: `1.5px solid ${status === s ? "var(--c-optimal)" : "var(--hair)"}`,
                  background: status === s ? "var(--c-optimal-soft)" : "var(--surface-2)",
                  color: status === s ? "var(--c-optimal)" : "var(--ink-2)",
                  fontSize: "13px",
                  fontWeight: status === s ? "600" : "400",
                  cursor: "pointer",
                  textTransform: "capitalize",
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        {/* Retrieval date */}
        <div style={{ marginBottom: "16px" }}>
          <label style={labelStyle}>Retrieval date (optional)</label>
          <input
            type="date"
            value={retrievalDate}
            onChange={e => setRetrievalDate(e.target.value)}
            style={inputStyle}
          />
        </div>

        {status === "completed" && (
          <>
            {/* Egg counts */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "12px", marginBottom: "16px" }}>
              <div>
                <label style={labelStyle}>Eggs retrieved</label>
                <input type="number" min="0" value={eggsRetrieved} onChange={e => setEggsRetrieved(e.target.value)} style={inputStyle} placeholder="—" />
              </div>
              <div>
                <label style={labelStyle}>Mature (MII)</label>
                <input type="number" min="0" value={eggsMature} onChange={e => setEggsMature(e.target.value)} style={inputStyle} placeholder="—" />
              </div>
              <div>
                <label style={labelStyle}>Fertilized (2PN)</label>
                <input type="number" min="0" value={eggsFertilized} onChange={e => setEggsFertilized(e.target.value)} style={inputStyle} placeholder="—" />
              </div>
            </div>

            {/* Validation warnings */}
            {validation.warnings.map((w, i) => (
              <div key={i} style={{
                background: "var(--c-borderline-soft)",
                borderLeft: "3px solid var(--c-borderline)",
                borderRadius: "6px",
                padding: "8px 12px",
                fontSize: "12px",
                color: "var(--ink-2)",
                marginBottom: "8px",
              }}>
                ⚠ {w.message}
              </div>
            ))}

            {/* Outcome notes */}
            <div style={{ marginBottom: "16px" }}>
              <label style={labelStyle}>Notes (optional)</label>
              <textarea
                value={outcomeNotes}
                onChange={e => setOutcomeNotes(e.target.value)}
                rows={2}
                style={{ ...inputStyle, resize: "vertical" }}
                placeholder="e.g. Excellent response to protocol"
              />
            </div>

            {/* Blastocysts */}
            <div style={{ marginBottom: "16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                <IvfIcon name="dna" size={14} />
                <label style={{ ...labelStyle, margin: 0 }}>Blastocysts</label>
              </div>
              {blastocysts.map((b, i) => (
                <div key={i} style={{ display: "flex", gap: "8px", marginBottom: "8px", alignItems: "center" }}>
                  <select
                    value={b.day}
                    onChange={e => updateBlastocyst(i, "day", Number(e.target.value))}
                    style={{ ...inputStyle, width: "80px" }}
                  >
                    <option value={5}>Day 5</option>
                    <option value={6}>Day 6</option>
                    <option value={7}>Day 7</option>
                  </select>
                  <input
                    type="text"
                    value={b.grade}
                    onChange={e => updateBlastocyst(i, "grade", e.target.value)}
                    placeholder="Grade (e.g. 6AA)"
                    style={{ ...inputStyle, flex: 1 }}
                  />
                  <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <button onClick={() => updateBlastocyst(i, "count", Math.max(1, b.count - 1))} style={{ width: "28px", height: "28px", borderRadius: "6px", border: "1.5px solid var(--hair)", background: "var(--surface-2)", cursor: "pointer", fontSize: "16px" }}>−</button>
                    <span style={{ width: "24px", textAlign: "center", fontSize: "14px" }}>{b.count}</span>
                    <button onClick={() => updateBlastocyst(i, "count", b.count + 1)} style={{ width: "28px", height: "28px", borderRadius: "6px", border: "1.5px solid var(--hair)", background: "var(--surface-2)", cursor: "pointer", fontSize: "16px" }}>+</button>
                  </div>
                  <button onClick={() => removeBlastocyst(i)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-4)", padding: "4px" }}>
                    <IvfIcon name="x" size={14} />
                  </button>
                </div>
              ))}
              <button
                onClick={addBlastocyst}
                style={{ fontSize: "12px", color: "var(--c-optimal)", background: "none", border: "none", cursor: "pointer", padding: "4px 0" }}
              >
                + Add blastocyst
              </button>
            </div>

            {/* PGT-A */}
            <div style={{ marginBottom: "16px" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
                <input type="checkbox" checked={pgtaDone} onChange={e => setPgtaDone(e.target.checked)} />
                <span style={{ fontSize: "13px", color: "var(--ink-2)" }}>PGT-A performed</span>
              </label>
              {pgtaDone && (
                <div style={{ marginTop: "8px" }}>
                  <label style={labelStyle}>Euploid count</label>
                  <input type="number" min="0" value={euploidCount} onChange={e => setEuploidCount(e.target.value)} style={{ ...inputStyle, width: "120px" }} placeholder="—" />
                </div>
              )}
            </div>

            {/* Discussion points */}
            <div style={{ marginBottom: "16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                <IvfIcon name="clipboard" size={14} />
                <label style={{ ...labelStyle, margin: 0 }}>Next Steps / Discussion Points</label>
              </div>
              {discussionPoints.map((p, i) => (
                <div key={i} style={{ display: "flex", gap: "8px", marginBottom: "6px" }}>
                  <input
                    type="text"
                    value={p}
                    onChange={e => updateDiscussionPoint(i, e.target.value)}
                    style={{ ...inputStyle, flex: 1 }}
                    placeholder="e.g. Schedule FET consultation"
                  />
                  <button onClick={() => removeDiscussionPoint(i)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-4)", padding: "4px" }}>
                    <IvfIcon name="x" size={14} />
                  </button>
                </div>
              ))}
              <button
                onClick={addDiscussionPoint}
                style={{ fontSize: "12px", color: "var(--c-optimal)", background: "none", border: "none", cursor: "pointer", padding: "4px 0" }}
              >
                + Add point
              </button>
            </div>
          </>
        )}

        {/* Error */}
        {error && (
          <div style={{ background: "var(--c-borderline-soft)", borderRadius: "8px", padding: "10px 14px", fontSize: "13px", color: "var(--c-borderline)", marginBottom: "16px" }}>
            {error}
          </div>
        )}

        {/* Actions */}
        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button onClick={onClose} className="pill-btn" style={{ background: "var(--surface-2)", color: "var(--ink-2)" }}>
            Cancel
          </button>
          <button onClick={handleSave} className="pill-btn" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
