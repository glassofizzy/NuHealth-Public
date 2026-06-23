"use client";
import { useState } from "react";
import type { StimDayRow, Medication, TriggerData, StimDayInput } from "@/lib/db";
import type { StimExtractResult } from "@/lib/ivfExtract";

interface Props {
  cycleId: string;
  extractedData: StimExtractResult;
  existingDay: StimDayRow | null;
  onSaved: () => void;
  onCancel: () => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sectionHead(label: string) {
  return (
    <div style={{
      fontSize: "var(--text-xs)",
      textTransform: "uppercase" as const,
      letterSpacing: "0.07em",
      fontWeight: 600,
      color: "var(--ink-3)",
      marginBottom: "var(--space-3)",
      paddingBottom: "var(--space-1)",
      borderBottom: "1px solid var(--hair)",
    }}>
      {label}
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function StimExtractReview({
  cycleId, extractedData, existingDay, onSaved, onCancel,
}: Props) {
  // ── Pre-populate: extracted wins, fall back to existing day ──────────────
  const [date, setDate] = useState(
    extractedData.date ?? existingDay?.date ?? ""
  );

  const [meds, setMeds] = useState<Medication[]>(
    extractedData.medications.length > 0
      ? extractedData.medications
      : (existingDay?.medications ?? [])
  );

  // Labs — extracted value wins; fall back to existing day's labs
  const e2Ext  = extractedData.labs.e2;
  const lhExt  = extractedData.labs.lh;
  const p4Ext  = extractedData.labs.prog;
  const fshExt = extractedData.labs.fsh;
  const e2Ex   = existingDay?.labs?.e2;
  const lhEx   = existingDay?.labs?.lh;
  const p4Ex   = existingDay?.labs?.prog;
  const fshEx  = existingDay?.labs?.fsh;

  const [labE2,   setLabE2]   = useState(String(e2Ext?.value  ?? e2Ex?.value  ?? ""));
  const [labE2U,  setLabE2U]  = useState(e2Ext?.unit  ?? e2Ex?.unit  ?? "pmol/L");
  const [labLH,   setLabLH]   = useState(String(lhExt?.value  ?? lhEx?.value  ?? ""));
  const [labP4,   setLabP4]   = useState(String(p4Ext?.value  ?? p4Ex?.value  ?? ""));
  const [labP4U,  setLabP4U]  = useState(p4Ext?.unit  ?? p4Ex?.unit  ?? "nmol/L");
  const [labFSH,  setLabFSH]  = useState(String(fshExt?.value ?? fshEx?.value ?? ""));

  const [follicleText, setFollicleText] = useState(
    (extractedData.follicles.length > 0
      ? extractedData.follicles
      : (existingDay?.follicles ?? [])
    ).join(", ")
  );

  const [endoVal, setEndoVal] = useState(
    String(extractedData.endo_thickness ?? existingDay?.endo_thickness ?? "")
  );

  const rawTrigger = extractedData.trigger ?? existingDay?.trigger_data ?? null;
  const [hasTrigger, setHasTrigger] = useState(rawTrigger !== null);
  const [triggerTime, setTriggerTime] = useState(rawTrigger?.time ?? "");
  const [triggerMeds, setTriggerMeds] = useState<{ name: string; dose: number; unit: string }[]>(
    rawTrigger?.meds ?? []
  );
  const [isDual, setIsDual] = useState(rawTrigger?.isDual ?? false);
  const [triggerNotes, setTriggerNotes] = useState(rawTrigger?.notes ?? "");

  const [notes, setNotes] = useState(extractedData.clinical_notes ?? "");

  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const hasExisting = existingDay !== null && existingDay.source !== "none";

  // ── Medication helpers ────────────────────────────────────────────────────
  function updateMed(i: number, field: keyof Medication, value: string | number) {
    setMeds(prev => prev.map((m, idx) => idx === i ? { ...m, [field]: value } : m));
  }
  function removeMed(i: number) {
    setMeds(prev => prev.filter((_, idx) => idx !== i));
  }
  function addMed() {
    setMeds(prev => [...prev, { name: "", dose: 0, unit: "IU" }]);
  }

  // ── Trigger med helpers ───────────────────────────────────────────────────
  function updateTMed(i: number, field: string, value: string | number) {
    setTriggerMeds(prev => prev.map((m, idx) => idx === i ? { ...m, [field]: value } : m));
  }
  function removeTMed(i: number) {
    setTriggerMeds(prev => prev.filter((_, idx) => idx !== i));
  }
  function addTMed() {
    setTriggerMeds(prev => [...prev, { name: "", dose: 0, unit: "mcg" }]);
  }

  // ── Save ──────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    const errs: string[] = [];
    if (!date) errs.push("Date is required");
    if (errs.length) { setErrors(errs); return; }
    setErrors([]);
    setSaving(true);

    const follicles = follicleText
      .split(/[,\s]+/)
      .map(Number)
      .filter(n => !isNaN(n) && n > 0);

    const triggerData: TriggerData | null = hasTrigger
      ? {
          time: triggerTime || null,
          meds: triggerMeds.filter(m => m.name.trim()),
          isDual,
          retrievalDatetime: null,
          notes: triggerNotes || undefined,
        }
      : null;

    // Keep existing clinical_notes and append extracted note (if any)
    const existingNotes = existingDay?.clinical_notes ?? [];
    const clinicalNotes = notes.trim()
      ? [
          ...existingNotes,
          {
            text: notes.trim(),
            type: "other" as const,
            author: "extracted",
            visibility: "private" as const,
            created_at: new Date().toISOString(),
          },
        ]
      : existingNotes;

    const payload: StimDayInput = {
      cycle_id: cycleId,
      date,
      medications: meds.filter(m => m.name.trim()),
      follicles,
      endo_thickness: endoVal ? parseFloat(endoVal) : null,
      trigger_data: triggerData,
      clinical_notes: clinicalNotes,
      labs: {
        e2:   labE2  ? { value: parseFloat(labE2),  unit: labE2U  } : undefined,
        lh:   labLH  ? { value: parseFloat(labLH),  unit: "IU/L"  } : undefined,
        prog: labP4  ? { value: parseFloat(labP4),  unit: labP4U  } : undefined,
        fsh:  labFSH ? { value: parseFloat(labFSH), unit: "IU/L"  } : undefined,
      },
      source: "extracted",
    };

    const url    = existingDay?.id ? `/api/ivf/days/${existingDay.id}` : "/api/ivf/days";
    const method = existingDay?.id ? "PATCH" : "POST";

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        onSaved();
      } else {
        const d = await res.json();
        setErrors([d.error ?? "Save failed — please try again"]);
      }
    } catch {
      setErrors(["Network error — please try again"]);
    } finally {
      setSaving(false);
    }
  };

  // ── Shared input style ────────────────────────────────────────────────────
  const numInput: React.CSSProperties = {
    fontFamily: "var(--font-mono)",
  };

  return (
    <div
      className="modal-backdrop"
      onClick={e => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div
        className="modal"
        style={{ width: "min(680px, 94vw)", maxHeight: "92vh", overflowY: "auto", padding: 0 }}
      >
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <div style={{
          padding: "var(--space-6) var(--space-6) var(--space-4)",
          borderBottom: "1px solid var(--hair)",
          display: "flex", alignItems: "flex-start", justifyContent: "space-between",
        }}>
          <div style={{ display: "grid", gap: "var(--space-2)", flex: 1, marginRight: "var(--space-4)" }}>
            <h2 style={{ fontFamily: "var(--font-serif)", fontSize: "var(--text-xl)", margin: 0 }}>
              Review extracted data
            </h2>
            <p style={{ color: "var(--ink-3)", fontSize: "var(--text-sm)", margin: 0 }}>
              Edit any fields before saving to the stim table.
            </p>
            {/* Date — editable in header */}
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginTop: "var(--space-1)" }}>
              <label className="form-label" style={{ margin: 0, whiteSpace: "nowrap" }}>Visit date</label>
              <input
                className="form-input"
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
                style={{ maxWidth: 160 }}
              />
            </div>
          </div>
          <button
            onClick={onCancel}
            style={{ background: "none", border: "none", cursor: "pointer",
                     fontSize: 20, color: "var(--ink-3)", lineHeight: 1, flexShrink: 0 }}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {/* ── Merge banner ───────────────────────────────────────────────── */}
        {hasExisting && (
          <div style={{
            margin: "var(--space-4) var(--space-6) 0",
            background: "oklch(0.96 0.04 85 / 0.5)",
            border: "1px solid var(--c-borderline)",
            borderRadius: "var(--rad-sm)",
            padding: "var(--space-2) var(--space-3)",
            fontSize: "var(--text-sm)",
            color: "var(--ink-2)",
          }}>
            ⚠ A day entry already exists for this date. Your changes will replace the existing record — review all fields carefully.
          </div>
        )}

        {/* ── Body ───────────────────────────────────────────────────────── */}
        <div style={{ padding: "var(--space-6)", display: "grid", gap: "var(--space-6)" }}>

          {/* Errors */}
          {errors.length > 0 && (
            <div style={{
              background: "oklch(0.95 0.04 28 / 0.3)",
              border: "1px solid var(--c-atrisk)",
              borderRadius: "var(--rad-sm)",
              padding: "var(--space-2) var(--space-3)",
              fontSize: "var(--text-sm)",
              color: "var(--c-atrisk)",
            }}>
              {errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}

          {/* ── Medications ──────────────────────────────────────────────── */}
          <div>
            {sectionHead("Medications")}
            <div style={{ display: "grid", gap: "var(--space-2)" }}>
              {meds.map((med, i) => (
                <div key={i} style={{
                  display: "grid",
                  gridTemplateColumns: "2fr 70px 55px 80px 20px",
                  gap: "var(--space-2)",
                  alignItems: "end",
                }}>
                  <div className="form-field" style={{ gap: 4 }}>
                    {i === 0 && <label className="form-label">Medication</label>}
                    <input
                      className="form-input"
                      style={{ fontSize: 12, padding: "6px 8px" }}
                      type="text"
                      placeholder="Rekovelle"
                      value={med.name}
                      onChange={e => updateMed(i, "name", e.target.value)}
                    />
                  </div>
                  <div className="form-field" style={{ gap: 4 }}>
                    {i === 0 && <label className="form-label">Dose</label>}
                    <input
                      className="form-input"
                      style={{ fontSize: 12, padding: "6px 8px", ...numInput }}
                      type="number"
                      min={0}
                      step="any"
                      placeholder="75"
                      value={med.dose || ""}
                      onChange={e => updateMed(i, "dose", parseFloat(e.target.value) || 0)}
                    />
                  </div>
                  <div className="form-field" style={{ gap: 4 }}>
                    {i === 0 && <label className="form-label">Unit</label>}
                    <input
                      className="form-input"
                      style={{ fontSize: 12, padding: "6px 8px" }}
                      type="text"
                      placeholder="IU"
                      value={med.unit}
                      onChange={e => updateMed(i, "unit", e.target.value)}
                    />
                  </div>
                  <div className="form-field" style={{ gap: 4 }}>
                    {i === 0 && <label className="form-label">Time</label>}
                    <input
                      className="form-input"
                      style={{ fontSize: 12, padding: "6px 8px" }}
                      type="text"
                      placeholder="evening"
                      value={med.time ?? ""}
                      onChange={e => updateMed(i, "time", e.target.value)}
                    />
                  </div>
                  <button
                    onClick={() => removeMed(i)}
                    style={{ background: "none", border: "none", cursor: "pointer",
                             color: "var(--c-atrisk)", fontSize: 16, paddingBottom: 6 }}
                    title="Remove"
                  >×</button>
                </div>
              ))}
              <button
                type="button"
                className="pill-btn ghost"
                style={{ fontSize: "var(--text-sm)", width: "100%" }}
                onClick={addMed}
              >
                + Add medication
              </button>
            </div>
          </div>

          {/* ── Hormone Labs ─────────────────────────────────────────────── */}
          <div>
            {sectionHead("Hormone Labs")}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>

              {/* E2 */}
              <div className="form-field">
                <label className="form-label">E2 (Estradiol)</label>
                <div style={{ display: "flex", gap: "var(--space-2)" }}>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="—"
                    value={labE2}
                    onChange={e => setLabE2(e.target.value)}
                    style={{ flex: 1, ...numInput }}
                  />
                  <select
                    className="form-input"
                    value={labE2U}
                    onChange={e => setLabE2U(e.target.value)}
                    style={{ width: 90 }}
                  >
                    <option value="pmol/L">pmol/L</option>
                    <option value="pg/mL">pg/mL</option>
                  </select>
                </div>
              </div>

              {/* LH */}
              <div className="form-field">
                <label className="form-label">LH</label>
                <div style={{ display: "flex", gap: "var(--space-2)" }}>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="—"
                    value={labLH}
                    onChange={e => setLabLH(e.target.value)}
                    style={{ flex: 1, ...numInput }}
                  />
                  <span style={{ lineHeight: "36px", fontSize: "var(--text-sm)", color: "var(--ink-3)", whiteSpace: "nowrap" }}>IU/L</span>
                </div>
              </div>

              {/* P4 */}
              <div className="form-field">
                <label className="form-label">P4 (Progesterone)</label>
                <div style={{ display: "flex", gap: "var(--space-2)" }}>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="—"
                    value={labP4}
                    onChange={e => setLabP4(e.target.value)}
                    style={{ flex: 1, ...numInput }}
                  />
                  <select
                    className="form-input"
                    value={labP4U}
                    onChange={e => setLabP4U(e.target.value)}
                    style={{ width: 90 }}
                  >
                    <option value="nmol/L">nmol/L</option>
                    <option value="ng/mL">ng/mL</option>
                  </select>
                </div>
              </div>

              {/* FSH */}
              <div className="form-field">
                <label className="form-label">FSH</label>
                <div style={{ display: "flex", gap: "var(--space-2)" }}>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="—"
                    value={labFSH}
                    onChange={e => setLabFSH(e.target.value)}
                    style={{ flex: 1, ...numInput }}
                  />
                  <span style={{ lineHeight: "36px", fontSize: "var(--text-sm)", color: "var(--ink-3)", whiteSpace: "nowrap" }}>IU/L</span>
                </div>
              </div>
            </div>
          </div>

          {/* ── Ultrasound ───────────────────────────────────────────────── */}
          <div>
            {sectionHead("Ultrasound")}
            <div style={{ display: "grid", gap: "var(--space-3)" }}>
              <div className="form-field">
                <label className="form-label">
                  Follicle sizes (mm, comma-separated)
                </label>
                <input
                  className="form-input"
                  type="text"
                  placeholder="e.g. 14, 14, 13, 12, 11, 10"
                  value={follicleText}
                  onChange={e => setFollicleText(e.target.value)}
                  style={{ ...numInput }}
                />
                {follicleText.trim() && (() => {
                  const arr = follicleText.split(/[,\s]+/).map(Number).filter(n => !isNaN(n) && n > 0);
                  return arr.length > 0 ? (
                    <span style={{ fontSize: "var(--text-xs)", color: "var(--ink-3)" }}>
                      {arr.length} follicle{arr.length !== 1 ? "s" : ""} · largest {Math.max(...arr)}mm
                    </span>
                  ) : null;
                })()}
              </div>
              <div className="form-field" style={{ maxWidth: 160 }}>
                <label className="form-label">Endometrial thickness</label>
                <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    step="0.1"
                    placeholder="—"
                    value={endoVal}
                    onChange={e => setEndoVal(e.target.value)}
                    style={{ ...numInput }}
                  />
                  <span style={{ color: "var(--ink-3)", fontSize: "var(--text-sm)" }}>mm</span>
                </div>
              </div>
            </div>
          </div>

          {/* ── Trigger ──────────────────────────────────────────────────── */}
          <div>
            {sectionHead("Trigger")}
            <div style={{ display: "grid", gap: "var(--space-3)" }}>
              <label className="form-label" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={hasTrigger}
                  onChange={e => setHasTrigger(e.target.checked)}
                />
                Trigger recorded in this document
              </label>

              {hasTrigger && (
                <div style={{ display: "grid", gap: "var(--space-3)", paddingLeft: "var(--space-4)", borderLeft: "2px solid var(--hair)" }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
                    <div className="form-field">
                      <label className="form-label">Trigger time</label>
                      <input
                        className="form-input"
                        type="text"
                        placeholder="22:30"
                        value={triggerTime}
                        onChange={e => setTriggerTime(e.target.value)}
                      />
                    </div>
                    <label className="form-label" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", cursor: "pointer", alignSelf: "end", paddingBottom: 6 }}>
                      <input type="checkbox" checked={isDual} onChange={e => setIsDual(e.target.checked)} />
                      Dual trigger
                    </label>
                  </div>

                  {/* Trigger medications */}
                  <div>
                    <span className="form-label">Trigger medications</span>
                    <div style={{ display: "grid", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
                      {triggerMeds.map((tm, i) => (
                        <div key={i} style={{ display: "grid", gridTemplateColumns: "2fr 70px 55px 20px", gap: "var(--space-2)", alignItems: "center" }}>
                          <input className="form-input" style={{ fontSize: 12, padding: "6px 8px" }} type="text" placeholder="Ovitrelle" value={tm.name} onChange={e => updateTMed(i, "name", e.target.value)} />
                          <input className="form-input" style={{ fontSize: 12, padding: "6px 8px", ...numInput }} type="number" min={0} step="any" placeholder="250" value={tm.dose || ""} onChange={e => updateTMed(i, "dose", parseFloat(e.target.value) || 0)} />
                          <input className="form-input" style={{ fontSize: 12, padding: "6px 8px" }} type="text" placeholder="mcg" value={tm.unit} onChange={e => updateTMed(i, "unit", e.target.value)} />
                          <button onClick={() => removeTMed(i)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--c-atrisk)", fontSize: 16 }} title="Remove">×</button>
                        </div>
                      ))}
                      <button type="button" className="pill-btn ghost" style={{ fontSize: "var(--text-sm)" }} onClick={addTMed}>+ Add trigger med</button>
                    </div>
                  </div>

                  <div className="form-field">
                    <label className="form-label">Notes</label>
                    <input className="form-input" type="text" placeholder="e.g. 36 hours before retrieval" value={triggerNotes} onChange={e => setTriggerNotes(e.target.value)} />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ── Clinical Notes ───────────────────────────────────────────── */}
          <div>
            {sectionHead("Clinical Notes")}
            <div className="form-field">
              <textarea
                className="form-input"
                rows={3}
                placeholder="Any instructions, nurse notes, or comments from the document…"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                style={{ resize: "vertical" }}
              />
            </div>
          </div>
        </div>

        {/* ── Footer ─────────────────────────────────────────────────────── */}
        <div style={{
          display: "flex", gap: "var(--space-3)", justifyContent: "flex-end",
          padding: "var(--space-4) var(--space-6)",
          borderTop: "1px solid var(--hair)",
        }}>
          <button type="button" className="pill-btn ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="pill-btn" onClick={handleSave} disabled={saving}>
            {saving ? "Saving…" : hasExisting ? "Update day" : "Save day"}
          </button>
        </div>
      </div>
    </div>
  );
}
