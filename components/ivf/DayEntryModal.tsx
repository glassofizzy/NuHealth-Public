"use client";

import { useState, useEffect } from "react";
import type { IvfCycle, StimDayRow, Medication, ClinicalNote } from "@/lib/db";

// ── Local UI-only type — fromDate/toDate are stripped before DB writes ─────────
interface MedWithRange extends Medication {
  fromDate: string;  // ISO YYYY-MM-DD; defaults to current day
  toDate: string;    // ISO YYYY-MM-DD; defaults to current day
}

/** Compute 1-based cycle day number from cycle start and a calendar date. */
function computeCycleDay(cycleStart: string, isoDate: string): number {
  return (
    Math.floor(
      (new Date(isoDate + "T00:00:00Z").getTime() -
       new Date(cycleStart + "T00:00:00Z").getTime()) / 86400000
    ) + 1
  );
}

// ── Follicle helpers ──────────────────────────────────────────────────────────

/** Expand grouped [{size, count}] input to individual mm array. */
export function normalizeFolliclesGrouped(groups: { size: number; count: number }[]): number[] {
  const result: number[] = [];
  for (const g of groups) {
    for (let i = 0; i < Math.max(0, g.count); i++) result.push(g.size);
  }
  return result;
}

/** Parse a comma-separated or one-per-line mm value string. */
function parseIndividualFollicles(input: string): { values: number[]; warnings: string[] } {
  const values: number[] = [];
  const warnings: string[] = [];
  const parts = input.split(/[,\n\s]+/).map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    const n = parseFloat(part);
    if (isNaN(n)) { warnings.push(`"${part}" is not a valid number`); continue; }
    if (n < 1 || n > 40) warnings.push(`Unusual follicle size ${n}mm — confirm mm units`);
    values.push(n);
  }
  return { values, warnings };
}

type FollicleMode = "grouped" | "individual";

// ── Tab definitions ───────────────────────────────────────────────────────────

const TABS = ["Date & Type", "Medications", "Labs", "Ultrasound", "Trigger", "Notes"] as const;
type TabName = (typeof TABS)[number];

const DAY_TYPES = ["baseline", "monitoring", "trigger", "retrieval", "followup"] as const;
const NOTE_TYPES = ["baseline", "medication_change", "monitoring", "trigger", "retrieval",
                    "patient_symptom", "clinic_message", "other"] as const;

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  cycle: IvfCycle;
  date: string;
  existingDay: StimDayRow | null;
  onClose: () => void;
  onSaved: () => void;
}

export default function DayEntryModal({ cycle, date, existingDay, onClose, onSaved }: Props) {
  const hasExisting = existingDay && existingDay.source !== "none";

  // ── Tab & shared state ────────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<TabName>("Date & Type");

  // ── Tab 1: Date & Type ───────────────────────────────────────────────────
  const [dayType, setDayType] = useState<string>(existingDay?.day_type ?? "monitoring");

  // ── Tab 2: Medications ───────────────────────────────────────────────────
  const [medications, setMedications] = useState<MedWithRange[]>(() => {
    if (!hasExisting) return [];
    return existingDay.medications.map(m => ({ ...m, fromDate: date, toDate: date }));
  });

  const addMedication = () =>
    setMedications(prev => [...prev, { name: "", dose: 0, unit: "IU", time: "", fromDate: date, toDate: date }]);

  const removeMedication = (i: number) =>
    setMedications(prev => prev.filter((_, idx) => idx !== i));

  const updateMed = (i: number, field: keyof MedWithRange, value: string | number) =>
    setMedications(prev => prev.map((m, idx) => idx === i ? { ...m, [field]: value } : m));

  const copyYesterdayMeds = async () => {
    // Find the previous day
    const prev = new Date(date + "T00:00:00Z");
    prev.setUTCDate(prev.getUTCDate() - 1);
    const prevDate = prev.toISOString().slice(0, 10);

    const res = await fetch(`/api/ivf/cycles/${cycle.id}/days`);
    if (!res.ok) return;
    const { days } = await res.json() as { days: StimDayRow[] };
    const prevDay = days.find(d => d.date === prevDate);
    if (prevDay && prevDay.source !== "none" && prevDay.medications.length > 0) {
      setMedications(prevDay.medications.map(m => ({ ...m, fromDate: date, toDate: date })));
    }
  };

  // ── Tab 3: Labs ──────────────────────────────────────────────────────────
  const [labE2, setLabE2] = useState(hasExisting && existingDay.labs.e2 ? String(existingDay.labs.e2.value) : "");
  const [labLH, setLabLH] = useState(hasExisting && existingDay.labs.lh ? String(existingDay.labs.lh.value) : "");
  const [labP4, setLabP4] = useState(hasExisting && existingDay.labs.prog ? String(existingDay.labs.prog.value) : "");
  const [labFSH, setLabFSH] = useState(hasExisting && existingDay.labs.fsh ? String(existingDay.labs.fsh.value) : "");
  const [labE2Unit, setLabE2Unit] = useState(hasExisting && existingDay.labs.e2?.unit ? existingDay.labs.e2.unit : "pmol/L");
  const [labLHUnit, setLabLHUnit] = useState(hasExisting && existingDay.labs.lh?.unit ? existingDay.labs.lh.unit : "IU/L");
  const [labP4Unit, setLabP4Unit] = useState(hasExisting && existingDay.labs.prog?.unit ? existingDay.labs.prog.unit : "nmol/L");
  const [labFSHUnit, setLabFSHUnit] = useState(hasExisting && existingDay.labs.fsh?.unit ? existingDay.labs.fsh.unit : "IU/L");
  const [labWarnings, setLabWarnings] = useState<string[]>([]);

  useEffect(() => {
    const w: string[] = [];
    const e2n = parseFloat(labE2);
    if (!isNaN(e2n) && e2n > 10000) w.push(`E2 (${e2n} ${labE2Unit}) is unusually high — confirm entry`);
    setLabWarnings(w);
  }, [labE2, labE2Unit]);

  // ── Tab 4: Ultrasound ────────────────────────────────────────────────────
  const [follicleMode, setFollicleMode] = useState<FollicleMode>("grouped");
  const [follicleGroups, setFollicleGroups] = useState<{ size: number; count: number }[]>(
    () => {
      if (!hasExisting || existingDay.follicles.length === 0) return [{ size: 0, count: 0 }];
      // Convert individual → grouped for display
      const counts = new Map<number, number>();
      for (const mm of existingDay.follicles) counts.set(mm, (counts.get(mm) ?? 0) + 1);
      return Array.from(counts.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([size, count]) => ({ size, count }));
    }
  );
  const [follicleIndividualText, setFollicleIndividualText] = useState(
    hasExisting ? existingDay.follicles.join(", ") : ""
  );
  const [follicleWarnings, setFollicleWarnings] = useState<string[]>([]);
  const [endoThickness, setEndoThickness] = useState(
    hasExisting && existingDay.endo_thickness != null ? String(existingDay.endo_thickness) : ""
  );
  const [endoWarning, setEndoWarning] = useState<string | null>(null);

  const handleEndoChange = (val: string) => {
    setEndoThickness(val);
    const n = parseFloat(val);
    if (!isNaN(n)) {
      if (n > 15) setEndoWarning("Did you mean cm? Suggest converting — e.g. 1.5 cm = 15 mm");
      else if (n > 0 && n < 2) setEndoWarning(`Possible cm entry — ${n} cm = ${(n * 10).toFixed(1)} mm?`);
      else setEndoWarning(null);
    } else {
      setEndoWarning(null);
    }
  };

  const addFollicleGroup = () =>
    setFollicleGroups(prev => [...prev, { size: 0, count: 1 }]);

  const removeFollicleGroup = (i: number) =>
    setFollicleGroups(prev => prev.filter((_, idx) => idx !== i));

  const updateFollicleGroup = (i: number, field: "size" | "count", val: number) =>
    setFollicleGroups(prev =>
      prev.map((g, idx) => idx === i ? { ...g, [field]: val } : g)
    );

  // ── Tab 5: Trigger ───────────────────────────────────────────────────────
  const existingTrigger = hasExisting ? existingDay.trigger_data : null;
  const [triggerTime, setTriggerTime] = useState(existingTrigger?.time ?? "");
  const [triggerIsDual, setTriggerIsDual] = useState(existingTrigger?.isDual ?? false);
  const [triggerMeds, setTriggerMeds] = useState<{ name: string; dose: number; unit: string }[]>(
    existingTrigger?.meds ?? [{ name: "", dose: 0, unit: "mcg" }]
  );
  const [triggerRetrievalDatetime, setTriggerRetrievalDatetime] = useState(
    existingTrigger?.retrievalDatetime ?? ""
  );
  const [triggerNotes, setTriggerNotes] = useState(existingTrigger?.notes ?? "");

  // ── Tab 6: Notes ─────────────────────────────────────────────────────────
  const [notes, setNotes] = useState<ClinicalNote[]>(
    hasExisting ? existingDay.clinical_notes : []
  );
  const [newNoteText, setNewNoteText] = useState("");
  const [newNoteType, setNewNoteType] = useState<string>("monitoring");

  const addNote = () => {
    if (!newNoteText.trim()) return;
    setNotes(prev => [
      ...prev,
      {
        text: newNoteText.trim(),
        type: newNoteType,
        author: "patient",
        visibility: "private",
        created_at: new Date().toISOString(),
      },
    ]);
    setNewNoteText("");
  };

  const removeNote = (i: number) => setNotes(prev => prev.filter((_, idx) => idx !== i));

  // ── Validation ────────────────────────────────────────────────────────────
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const validate = (): boolean => {
    const errs: string[] = [];
    // Medication doses must be numeric non-negative; date ranges must be valid
    for (const med of medications) {
      if (med.name && (isNaN(med.dose) || med.dose < 0)) {
        errs.push(`"${med.name}" dose must be a non-negative number`);
      }
      if (med.name && med.fromDate > med.toDate) {
        errs.push(`"${med.name}" start date must be on or before the end date`);
      }
    }
    setErrors(errs);
    return errs.length === 0;
  };

  // ── Collect follicles ─────────────────────────────────────────────────────
  const collectFollicles = (): { values: number[]; warnings: string[] } => {
    if (follicleMode === "grouped") {
      const values = normalizeFolliclesGrouped(follicleGroups.filter(g => g.size > 0 && g.count > 0));
      const warnings: string[] = [];
      for (const v of values) {
        if (v < 1 || v > 40) warnings.push(`Unusual follicle size ${v}mm — confirm mm units`);
      }
      return { values, warnings };
    } else {
      return parseIndividualFollicles(follicleIndividualText);
    }
  };

  // ── Save ──────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    if (!validate()) return;

    const { values: follicles, warnings: fw } = collectFollicles();
    setFollicleWarnings(fw);

    const namedMeds = medications.filter(m => m.name.trim());
    // Save trigger data whenever any trigger content is present —
    // do NOT gate on dayType === "trigger" or a non-empty time.
    const hasTriggerContent = triggerMeds.some(m => m.name.trim()) || !!triggerTime;

    // Auto-flush any pending note text the user typed but didn't click "+ Add note" for.
    const finalNotes: typeof notes = newNoteText.trim()
      ? [
          ...notes,
          {
            text: newNoteText.trim(),
            type: newNoteType,
            author: "patient",
            visibility: "private",
            created_at: new Date().toISOString(),
          },
        ]
      : notes;

    setSaving(true);
    try {
      // ── Step 1: Apply medication date ranges across the cycle ──────────────
      // Runs first so all affected days reflect the new protocol before
      // today's full record is written in Step 2.
      if (namedMeds.length > 0) {
        const rangeRes = await fetch(`/api/ivf/cycles/${cycle.id}/medications/range`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            medications: namedMeds.map(({ fromDate, toDate, ...med }) => ({
              ...med, fromDate, toDate,
            })),
          }),
        });
        if (!rangeRes.ok) {
          const data = await rangeRes.json();
          throw new Error(data.error ?? "Failed to apply medication ranges");
        }
      }

      // ── Step 2: Save the full current-day record ───────────────────────────
      // Strip fromDate/toDate — DB expects plain Medication objects.
      const payload = {
        id: hasExisting ? existingDay.id ?? undefined : undefined,
        cycle_id: cycle.id,
        date,
        day_type: dayType,
        medications: namedMeds.map(({ fromDate: _f, toDate: _t, ...med }) => med),
        follicles,
        endo_thickness: endoThickness ? parseFloat(endoThickness) : null,
        trigger_data: hasTriggerContent ? {
          time: triggerTime || null,
          meds: triggerMeds.filter(m => m.name.trim()),
          isDual: triggerIsDual,
          retrievalDatetime: triggerRetrievalDatetime || null,
          notes: triggerNotes || undefined,
        } : null,
        clinical_notes: finalNotes,
        labs: {
          e2:   labE2   ? { value: parseFloat(labE2),   unit: labE2Unit   } : undefined,
          lh:   labLH   ? { value: parseFloat(labLH),   unit: labLHUnit   } : undefined,
          prog: labP4   ? { value: parseFloat(labP4),   unit: labP4Unit   } : undefined,
          fsh:  labFSH  ? { value: parseFloat(labFSH),  unit: labFSHUnit  } : undefined,
        },
      };

      let res: Response;
      if (hasExisting && existingDay.id) {
        res = await fetch(`/api/ivf/days/${existingDay.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } else {
        res = await fetch("/api/ivf/days", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      }
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Save failed");
      }
      onSaved();
    } catch (err) {
      setErrors([err instanceof Error ? err.message : "Save failed"]);
    } finally {
      setSaving(false);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  const cycleDay = Math.floor(
    (new Date(date + "T00:00:00Z").getTime() -
     new Date(cycle.start_date + "T00:00:00Z").getTime()) / 86400000
  ) + 1;

  return (
    <div
      className="modal-backdrop"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="modal"
        style={{ width: "min(720px, 94vw)", maxHeight: "92vh", overflowY: "auto", padding: 0 }}
      >
        {/* Header */}
        <div style={{
          padding: "var(--space-6) var(--space-6) var(--space-4)",
          borderBottom: "1px solid var(--hair)",
          display: "flex", alignItems: "center", justifyContent: "space-between",
        }}>
          <div>
            <h2 style={{ fontFamily: "var(--font-serif)", fontSize: "var(--text-xl)", margin: 0 }}>
              Day {cycleDay} — {date}
            </h2>
            <p style={{ color: "var(--ink-3)", fontSize: "var(--text-sm)", margin: "var(--space-1) 0 0" }}>
              {cycle.name}
            </p>
          </div>
          <button
            onClick={onClose}
            style={{ background: "none", border: "none", cursor: "pointer",
                     fontSize: 20, color: "var(--ink-3)", lineHeight: 1 }}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {/* Tabs */}
        <div style={{
          display: "flex", gap: 0, borderBottom: "1px solid var(--hair)",
          overflowX: "auto",
        }}>
          {TABS.map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              style={{
                padding: "var(--space-3) var(--space-4)",
                background: "none", border: "none",
                borderBottom: activeTab === tab ? "2px solid var(--ink)" : "2px solid transparent",
                cursor: "pointer", fontSize: "var(--text-sm)", color: "var(--ink-2)",
                fontWeight: activeTab === tab ? 600 : 400,
                whiteSpace: "nowrap", flexShrink: 0,
                marginBottom: -1,
              }}
            >
              {tab}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div style={{ padding: "var(--space-6)" }}>

          {/* ── Tab 1: Date & Type ──────────────────────────────────────────── */}
          {activeTab === "Date & Type" && (
            <div style={{ display: "grid", gap: "var(--space-4)" }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
                <div className="form-field">
                  <label className="form-label">Date</label>
                  <input className="form-input" type="date" value={date} readOnly />
                </div>
                <div className="form-field">
                  <label className="form-label">Cycle day</label>
                  <input className="form-input" type="number" value={cycleDay} readOnly />
                </div>
              </div>
              <div className="form-field">
                <label className="form-label">Day type</label>
                <select
                  className="form-select"
                  value={dayType}
                  onChange={e => setDayType(e.target.value)}
                >
                  {DAY_TYPES.map(t => (
                    <option key={t} value={t}>
                      {t.charAt(0).toUpperCase() + t.slice(1)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* ── Tab 2: Medications ──────────────────────────────────────────── */}
          {activeTab === "Medications" && (
            <div style={{ display: "grid", gap: "var(--space-3)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="form-label">Medications</span>
                <button
                  type="button"
                  className="pill-btn ghost"
                  style={{ fontSize: "var(--text-xs)", padding: "4px 10px" }}
                  onClick={copyYesterdayMeds}
                >
                  Copy yesterday&#39;s meds
                </button>
              </div>

              {medications.map((med, i) => (
                <div key={i}>
                  {/* Main row — Medication | Dose | Unit | Time | From | To | × */}
                  <div style={{ display: "grid", gridTemplateColumns: "2fr 75px 50px 70px 105px 105px 20px", gap: "var(--space-2)", alignItems: "end" }}>
                    <div className="form-field" style={{ gap: 4 }}>
                      {i === 0 && <label className="form-label">Medication</label>}
                      <input
                        className="form-input"
                        style={{ fontSize: "12px", padding: "6px 8px" }}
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
                        style={{ fontSize: "12px", padding: "6px 8px" }}
                        type="number"
                        min={0}
                        step="any"
                        placeholder="75"
                        value={med.dose === 0 && med.name === "" ? "" : med.dose}
                        onChange={e => updateMed(i, "dose", parseFloat(e.target.value) || 0)}
                      />
                    </div>
                    <div className="form-field" style={{ gap: 4 }}>
                      {i === 0 && <label className="form-label">Unit</label>}
                      <input
                        className="form-input"
                        style={{ fontSize: "12px", padding: "6px 8px" }}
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
                        style={{ fontSize: "12px", padding: "6px 8px" }}
                        type="text"
                        placeholder="evening"
                        value={med.time ?? ""}
                        onChange={e => updateMed(i, "time", e.target.value)}
                      />
                    </div>
                    <div className="form-field" style={{ gap: 4 }}>
                      {i === 0 && <label className="form-label" title="First day this medication applies">From</label>}
                      <input
                        className="form-input"
                        style={{ fontSize: "11px", padding: "6px 4px" }}
                        type="date"
                        value={med.fromDate}
                        onChange={e => updateMed(i, "fromDate", e.target.value)}
                      />
                    </div>
                    <div className="form-field" style={{ gap: 4 }}>
                      {i === 0 && <label className="form-label" title="Last day this medication applies">To</label>}
                      <input
                        className="form-input"
                        style={{ fontSize: "11px", padding: "6px 4px" }}
                        type="date"
                        value={med.toDate}
                        onChange={e => updateMed(i, "toDate", e.target.value)}
                      />
                    </div>
                    <button
                      onClick={() => removeMedication(i)}
                      style={{ background: "none", border: "none", cursor: "pointer",
                               color: "var(--c-atrisk)", fontSize: 16, alignSelf: "end",
                               paddingBottom: "6px" }}
                      title="Remove"
                    >
                      ×
                    </button>
                  </div>
                  {/* Cycle-day badge — only shown when range spans multiple days */}
                  {med.fromDate && med.toDate && med.fromDate !== med.toDate && (
                    <div style={{ fontSize: "11px", color: "var(--ink-3)", marginTop: "3px", paddingLeft: "2px" }}>
                      D{computeCycleDay(cycle.start_date, med.fromDate)} – D{computeCycleDay(cycle.start_date, med.toDate)}
                    </div>
                  )}
                </div>
              ))}

              <button
                type="button"
                className="pill-btn ghost"
                style={{ width: "100%", fontSize: "var(--text-sm)" }}
                onClick={addMedication}
              >
                + Add medication
              </button>
            </div>
          )}

          {/* ── Tab 3: Labs ─────────────────────────────────────────────────── */}
          {activeTab === "Labs" && (
            <div style={{ display: "grid", gap: "var(--space-4)" }}>
              <p style={{ color: "var(--ink-3)", fontSize: "var(--text-xs)", margin: 0 }}>
                Labs entered here are synced to your biomarker trend views with cycle phase "IVF stim".
              </p>
              {[
                { id: "e2",   label: "E2 (Estradiol)",  val: labE2,   setVal: setLabE2,   unit: labE2Unit,  setUnit: setLabE2Unit,  units: ["pmol/L", "pg/mL"] },
                { id: "lh",   label: "LH",              val: labLH,   setVal: setLabLH,   unit: labLHUnit,  setUnit: setLabLHUnit,  units: ["IU/L"] },
                { id: "prog", label: "P4 (Progesterone)", val: labP4, setVal: setLabP4,   unit: labP4Unit,  setUnit: setLabP4Unit,  units: ["nmol/L", "ng/mL"] },
                { id: "fsh",  label: "FSH",             val: labFSH,  setVal: setLabFSH,  unit: labFSHUnit, setUnit: setLabFSHUnit, units: ["IU/L"] },
              ].map(lab => (
                <div key={lab.id} style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: "var(--space-2)" }}>
                  <div className="form-field">
                    <label className="form-label">{lab.label}</label>
                    <input
                      className="form-input"
                      type="number"
                      step="any"
                      min={0}
                      placeholder="—"
                      value={lab.val}
                      onChange={e => lab.setVal(e.target.value)}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Unit</label>
                    <select
                      className="form-select"
                      value={lab.unit}
                      onChange={e => lab.setUnit(e.target.value)}
                    >
                      {lab.units.map(u => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
              ))}
              {labWarnings.map((w, i) => (
                <div key={i} style={{
                  background: "oklch(0.96 0.04 85 / 0.5)",
                  border: "1px solid var(--c-borderline)",
                  borderRadius: "var(--rad-sm)",
                  padding: "var(--space-2) var(--space-3)",
                  fontSize: "var(--text-sm)",
                  color: "var(--c-borderline)",
                }}>
                  ⚠ {w}
                </div>
              ))}
            </div>
          )}

          {/* ── Tab 4: Ultrasound ────────────────────────────────────────────── */}
          {activeTab === "Ultrasound" && (
            <div style={{ display: "grid", gap: "var(--space-5)" }}>
              {/* Mode toggle */}
              <div style={{ display: "flex", gap: "var(--space-2)" }}>
                {(["grouped", "individual"] as FollicleMode[]).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFollicleMode(mode)}
                    className={follicleMode === mode ? "pill-btn" : "pill-btn ghost"}
                    style={{ fontSize: "var(--text-sm)", padding: "4px 12px" }}
                  >
                    {mode === "grouped" ? "By size group" : "Individual values"}
                  </button>
                ))}
              </div>

              {/* Grouped input */}
              {follicleMode === "grouped" && (
                <div style={{ display: "grid", gap: "var(--space-2)" }}>
                  <label className="form-label">Follicles (by size group)</label>
                  {follicleGroups.map((g, i) => (
                    <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 24px", gap: "var(--space-2)", alignItems: "center" }}>
                      <div className="form-field" style={{ gap: 2 }}>
                        {i === 0 && <span className="form-label" style={{ fontSize: "var(--text-xs)" }}>Size (mm)</span>}
                        <input
                          className="form-input"
                          type="number"
                          min={1} max={40}
                          placeholder="12"
                          value={g.size || ""}
                          onChange={e => updateFollicleGroup(i, "size", parseFloat(e.target.value) || 0)}
                        />
                      </div>
                      <div className="form-field" style={{ gap: 2 }}>
                        {i === 0 && <span className="form-label" style={{ fontSize: "var(--text-xs)" }}>Count</span>}
                        <input
                          className="form-input"
                          type="number"
                          min={1}
                          placeholder="3"
                          value={g.count || ""}
                          onChange={e => updateFollicleGroup(i, "count", parseInt(e.target.value) || 0)}
                        />
                      </div>
                      <button
                        onClick={() => removeFollicleGroup(i)}
                        style={{ background: "none", border: "none", cursor: "pointer",
                                 color: "var(--c-atrisk)", fontSize: 18,
                                 marginTop: i === 0 ? "var(--space-4)" : 0 }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="pill-btn ghost"
                    style={{ alignSelf: "flex-start", fontSize: "var(--text-sm)" }}
                    onClick={addFollicleGroup}
                  >
                    + Add size
                  </button>
                </div>
              )}

              {/* Individual input */}
              {follicleMode === "individual" && (
                <div className="form-field">
                  <label className="form-label">Follicle sizes (mm) — comma or newline separated</label>
                  <textarea
                    className="form-input"
                    rows={4}
                    placeholder="21, 17, 17, 16, 16, 15, 15, 12, 12, 12"
                    value={follicleIndividualText}
                    onChange={e => setFollicleIndividualText(e.target.value)}
                    style={{ resize: "vertical", fontFamily: "var(--font-mono)", fontSize: "var(--text-sm)" }}
                  />
                </div>
              )}

              {/* Follicle warnings */}
              {follicleWarnings.map((w, i) => (
                <div key={i} style={{
                  background: "oklch(0.96 0.04 85 / 0.5)", border: "1px solid var(--c-borderline)",
                  borderRadius: "var(--rad-sm)", padding: "var(--space-2) var(--space-3)",
                  fontSize: "var(--text-sm)", color: "var(--c-borderline)",
                }}>
                  ⚠ {w}
                </div>
              ))}

              {/* Endo thickness */}
              <div className="form-field">
                <label className="form-label">Endometrial thickness (mm)</label>
                <input
                  className="form-input"
                  type="number"
                  step="0.1"
                  min={0}
                  placeholder="9.1"
                  value={endoThickness}
                  onChange={e => handleEndoChange(e.target.value)}
                  style={{ maxWidth: 160 }}
                />
                {endoWarning && (
                  <p style={{ color: "var(--c-borderline)", fontSize: "var(--text-xs)",
                               margin: "var(--space-1) 0 0" }}>
                    ⚠ {endoWarning}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* ── Tab 5: Trigger ───────────────────────────────────────────────── */}
          {activeTab === "Trigger" && (
            <div style={{ display: "grid", gap: "var(--space-4)" }}>
              <p style={{ color: "var(--ink-3)", fontSize: "var(--text-xs)", margin: 0 }}>
                Complete this section only on the trigger night. Set Day Type to "Trigger" on the Date &amp; Type tab.
              </p>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
                <div className="form-field">
                  <label className="form-label">Trigger time</label>
                  <input
                    className="form-input"
                    type="time"
                    value={triggerTime}
                    onChange={e => setTriggerTime(e.target.value)}
                  />
                </div>
                <div className="form-field" style={{ justifyContent: "flex-end" }}>
                  <label className="form-label" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={triggerIsDual}
                      onChange={e => setTriggerIsDual(e.target.checked)}
                    />
                    Dual trigger
                  </label>
                </div>
              </div>

              {/* Trigger medications */}
              <div style={{ display: "grid", gap: "var(--space-2)" }}>
                <label className="form-label">Trigger medication(s)</label>
                {triggerMeds.map((m, i) => (
                  <div key={i} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 80px 24px", gap: "var(--space-2)", alignItems: "center" }}>
                    <input
                      className="form-input"
                      type="text"
                      placeholder="Ovidrel"
                      value={m.name}
                      onChange={e => setTriggerMeds(prev => prev.map((tm, ti) => ti === i ? { ...tm, name: e.target.value } : tm))}
                    />
                    <input
                      className="form-input"
                      type="number"
                      min={0}
                      step="any"
                      placeholder="250"
                      value={m.dose || ""}
                      onChange={e => setTriggerMeds(prev => prev.map((tm, ti) => ti === i ? { ...tm, dose: parseFloat(e.target.value) || 0 } : tm))}
                    />
                    <input
                      className="form-input"
                      type="text"
                      placeholder="mcg"
                      value={m.unit}
                      onChange={e => setTriggerMeds(prev => prev.map((tm, ti) => ti === i ? { ...tm, unit: e.target.value } : tm))}
                    />
                    <button
                      onClick={() => setTriggerMeds(prev => prev.filter((_, ti) => ti !== i))}
                      style={{ background: "none", border: "none", cursor: "pointer",
                               color: "var(--c-atrisk)", fontSize: 18 }}
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="pill-btn ghost"
                  style={{ alignSelf: "flex-start", fontSize: "var(--text-sm)" }}
                  onClick={() => setTriggerMeds(prev => [...prev, { name: "", dose: 0, unit: "mcg" }])}
                >
                  + Add trigger med
                </button>
              </div>

              <div className="form-field">
                <label className="form-label">Expected retrieval date/time</label>
                <input
                  className="form-input"
                  type="datetime-local"
                  value={triggerRetrievalDatetime}
                  onChange={e => setTriggerRetrievalDatetime(e.target.value)}
                />
              </div>

              <div className="form-field">
                <label className="form-label">Trigger notes</label>
                <textarea
                  className="form-input"
                  rows={2}
                  placeholder="Dual trigger per clinic instruction…"
                  value={triggerNotes}
                  onChange={e => setTriggerNotes(e.target.value)}
                  style={{ resize: "vertical" }}
                />
              </div>
            </div>
          )}

          {/* ── Tab 6: Notes ─────────────────────────────────────────────────── */}
          {activeTab === "Notes" && (
            <div style={{ display: "grid", gap: "var(--space-4)" }}>
              {/* Existing notes */}
              {notes.length > 0 && (
                <div style={{ display: "grid", gap: "var(--space-2)" }}>
                  {notes.map((n, i) => (
                    <div
                      key={i}
                      style={{
                        display: "flex", justifyContent: "space-between", alignItems: "flex-start",
                        background: "var(--surface)", borderRadius: "var(--rad-sm)",
                        padding: "var(--space-3)", gap: "var(--space-2)",
                      }}
                    >
                      <div>
                        <span style={{
                          fontSize: "var(--text-xs)", color: "var(--ink-3)",
                          textTransform: "uppercase", letterSpacing: "0.08em", marginRight: 8,
                        }}>
                          {n.type}
                        </span>
                        <span style={{ fontSize: "var(--text-sm)", color: "var(--ink)" }}>
                          {n.text}
                        </span>
                      </div>
                      <button
                        onClick={() => removeNote(i)}
                        style={{ background: "none", border: "none", cursor: "pointer",
                                 color: "var(--ink-4)", fontSize: 16, flexShrink: 0 }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Add new note */}
              <div style={{ display: "grid", gap: "var(--space-2)" }}>
                <label className="form-label">Add note</label>
                <select
                  className="form-select"
                  value={newNoteType}
                  onChange={e => setNewNoteType(e.target.value)}
                  style={{ marginBottom: "var(--space-1)" }}
                >
                  {NOTE_TYPES.map(t => (
                    <option key={t} value={t}>{t.replace(/_/g, " ").replace(/\b\w/g, l => l.toUpperCase())}</option>
                  ))}
                </select>
                <textarea
                  className="form-input"
                  rows={3}
                  placeholder="Add a note for this day…"
                  value={newNoteText}
                  onChange={e => setNewNoteText(e.target.value)}
                  style={{ resize: "vertical" }}
                />
                <button
                  type="button"
                  className="pill-btn ghost"
                  style={{ alignSelf: "flex-start", fontSize: "var(--text-sm)" }}
                  onClick={addNote}
                  disabled={!newNoteText.trim()}
                >
                  + Add note
                </button>
              </div>
            </div>
          )}

          {/* ── Error display ─────────────────────────────────────────────────── */}
          {errors.length > 0 && (
            <div style={{ marginTop: "var(--space-4)" }}>
              {errors.map((e, i) => (
                <p key={i} style={{ color: "var(--c-atrisk)", fontSize: "var(--text-sm)", margin: 0 }}>
                  {e}
                </p>
              ))}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div style={{
          display: "flex", gap: "var(--space-3)", justifyContent: "flex-end",
          padding: "var(--space-4) var(--space-6)",
          borderTop: "1px solid var(--hair)",
        }}>
          <button type="button" className="pill-btn ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="pill-btn"
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? "Saving…" : hasExisting ? "Update" : "Save day"}
          </button>
        </div>
      </div>
    </div>
  );
}
