"use client";

import type { IvfCycle, StimDayRow, Medication } from "@/lib/db";
import { formatBioValue } from "@/lib/formatResultValue";

// ── Table utilities (exported for tests) ──────────────────────────────────────

/** Derive unique medication names across all days that have data. */
export function deriveMedicationRows(days: StimDayRow[]): string[] {
  const names = new Set<string>();
  for (const day of days) {
    if (day.source !== "none") {
      for (const med of day.medications) {
        if (med.name) names.add(med.name);
      }
    }
  }
  return Array.from(names);
}

/** Get dose for a specific medication on a specific day. Returns null → renders as —. */
export function getCellDose(day: StimDayRow, medName: string): number | null {
  if (day.source === "none") return null;
  const med = day.medications.find((m: Medication) => m.name === medName);
  if (!med) return null;
  return med.dose; // may be 0 (explicit zero = "none given today")
}

interface FollicleDisplay {
  lines: { size: number; count: number }[];
  overflowCount: number;
}

/** Group individual follicle mm array into sorted descending {size, count} lines.
 *  Returns null for empty input → renders as —. */
export function formatFollicleCell(follicles: number[]): FollicleDisplay | null {
  if (!follicles || follicles.length === 0) return null;
  const counts = new Map<number, number>();
  for (const mm of follicles) counts.set(mm, (counts.get(mm) ?? 0) + 1);
  const sorted = Array.from(counts.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([size, count]) => ({ size, count }));
  const MAX_LINES = 5;
  if (sorted.length <= MAX_LINES) return { lines: sorted, overflowCount: 0 };
  return { lines: sorted.slice(0, MAX_LINES), overflowCount: sorted.length - MAX_LINES };
}

/** Count days with at least one non-null data field. */
export function countTrackedDays(days: StimDayRow[]): number {
  return days.filter(d => d.source !== "none").length;
}

/** Format trigger cell detail (time + meds label) for a given TriggerData object. */
export function getTriggerDetail(trigger: import("@/lib/db").TriggerData): {
  isDual: boolean; time: string | null; meds: string[]; label: string;
} {
  return {
    isDual: trigger.isDual,
    time: trigger.time,
    meds: trigger.meds.map(m => `${m.name} ${m.dose} ${m.unit}`),
    label: trigger.isDual ? "Dual Trigger" : "Trigger",
  };
}

/** Derive unique trigger medication names across all days that have trigger data. */
export function deriveTriggerMedRows(days: StimDayRow[]): string[] {
  const names = new Set<string>();
  for (const day of days) {
    if (day.trigger_data) {
      for (const med of day.trigger_data.meds) {
        if (med.name) names.add(med.name);
      }
    }
  }
  return Array.from(names);
}

/** Get trigger med dose+unit for a specific med name on a specific day. Returns null → —. */
export function getTriggerMedDose(
  day: StimDayRow,
  medName: string
): { dose: number; unit: string } | null {
  if (!day.trigger_data) return null;
  const med = day.trigger_data.meds.find(m => m.name === medName);
  return med ? { dose: med.dose, unit: med.unit } : null;
}

// ── Design-matched style constants ────────────────────────────────────────────
// Copied from StimDayLogTransposed in ivf-app.jsx

const cellBase: React.CSSProperties = {
  padding: "10px 12px",
  fontSize: "12px",
};

const labelCell: React.CSSProperties = {
  ...cellBase,
  color: "var(--ink-3)",
  fontSize: "11px",
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  textAlign: "left",
  whiteSpace: "nowrap",
  position: "sticky",
  left: 0,
  background: "var(--bg)",
  zIndex: 1,
};

const sectionLabel: React.CSSProperties = {
  ...cellBase,
  color: "var(--ink-2)",
  fontSize: "10px",
  textTransform: "uppercase",
  letterSpacing: "0.08em",
  fontWeight: "600",
  textAlign: "left",
  whiteSpace: "nowrap",
  position: "sticky",
  left: 0,
  background: "var(--bg)",
  zIndex: 1,
  paddingTop: "14px",
};

const dataCell: React.CSSProperties = {
  ...cellBase,
  textAlign: "center",
  fontFamily: "var(--num-font)",
};

const pill: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "2px 9px",
  minWidth: "54px",
  borderRadius: "100px",
  border: "1px solid var(--hair)",
  fontSize: "12px",
  fontFamily: "var(--num-font)",
  whiteSpace: "nowrap",
};

// ── Main StimTable ────────────────────────────────────────────────────────────

interface Props {
  cycle: IvfCycle;
  days: StimDayRow[];
  onCellClick: (date: string) => void;
}

export default function StimTable({ cycle, days, onCellClick }: Props) {
  const medNames = deriveMedicationRows(days);
  const triggerMedNames = deriveTriggerMedRows(days);
  const trackedCount = countTrackedDays(days);
  const numDayCols = days.length;

  if (days.length === 0) {
    return (
      <div className="cat-section">
        <div className="cat-head">
          <h2 className="display">Stimulation Timeline</h2>
          <span className="cat-meta">0 days tracked · transposed</span>
        </div>
        <p style={{ color: "var(--ink-3)", fontSize: "13px" }}>
          No stim data yet — click any day column to start entering data.
        </p>
      </div>
    );
  }

  return (
    <div className="cat-section">
      <div className="cat-head">
        <h2 className="display">Stimulation Timeline</h2>
        <span className="cat-meta">{trackedCount} days tracked · transposed</span>
      </div>

      <div style={{ overflowX: "auto", marginBottom: "24px" }}>
        <table style={{ width: "100%", fontSize: "13px", borderCollapse: "collapse", minWidth: "720px" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid var(--hair)" }}>
              {/* Label column header */}
              <th style={{ ...labelCell, color: "var(--ink-3)", fontSize: "11px", fontWeight: "400" }}>
                Day
              </th>
              {/* Day columns */}
              {days.map(day => (
                <th
                  key={day.date}
                  onClick={() => onCellClick(day.date)}
                  style={{
                    padding: "12px 8px",
                    textAlign: "center",
                    color: "var(--ink)",
                    fontSize: "13px",
                    fontWeight: "500",
                    minWidth: "100px",
                    cursor: "pointer",
                  }}
                >
                  <div>D{day.cycle_day}</div>
                  <div style={{ fontSize: "10px", color: "var(--ink-3)", fontWeight: "400", marginTop: "2px" }}>
                    {day.date.slice(5)}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>

            {/* ── MEDICATIONS section ───────────────────────────────────────── */}
            <tr>
              <td style={sectionLabel} colSpan={numDayCols + 1}>Medications</td>
            </tr>

            {medNames.length === 0 ? (
              <tr>
                <td style={{ ...labelCell, fontStyle: "italic", color: "var(--ink-4)" }}>
                  No medications recorded
                </td>
                {days.map(day => (
                  <td key={day.date} style={{ ...dataCell, background: "transparent" }} />
                ))}
              </tr>
            ) : (
              medNames.map(medName => {
                const unit = days.map(d => d.medications.find((m: Medication) => m.name === medName)?.unit).find(u => u) ?? "";
                const label = unit ? `${medName} (${unit})` : medName;
                return (
                  <tr key={medName}>
                    <td style={labelCell}>{label}</td>
                    {days.map(day => {
                      const dose = getCellDose(day, medName);
                      return (
                        <td
                          key={day.date}
                          onClick={() => onCellClick(day.date)}
                          style={{ ...dataCell, background: "transparent", cursor: "pointer" }}
                        >
                          {dose !== null && <span style={pill}>{dose}</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}

            {/* ── TRIGGER section ───────────────────────────────────────────── */}
            <tr>
              <td style={{ ...sectionLabel, borderTop: "1px solid var(--hair-2)" }} colSpan={numDayCols + 1}>Trigger</td>
            </tr>

            {/* Trigger time row */}
            <tr>
              <td style={labelCell}>Trigger time</td>
              {days.map(day => {
                const time = day.trigger_data?.time ?? null;
                return (
                  <td
                    key={day.date}
                    onClick={() => onCellClick(day.date)}
                    style={{ ...dataCell, background: "transparent", cursor: "pointer" }}
                  >
                    {time && <span style={pill}>{time}</span>}
                  </td>
                );
              })}
            </tr>

            {/* One row per unique trigger medication name */}
            {triggerMedNames.length === 0 && !days.some(d => d.trigger_data?.time) ? (
              <tr>
                <td style={{ ...labelCell, fontStyle: "italic", color: "var(--ink-4)" }}>
                  No trigger recorded
                </td>
                {days.map(day => (
                  <td key={day.date} style={{ ...dataCell, background: "transparent" }} />
                ))}
              </tr>
            ) : (
              triggerMedNames.map(medName => {
                const unit = days.map(d => d.trigger_data?.meds.find(m => m.name === medName)?.unit).find(u => u) ?? "";
                const label = unit ? `${medName} (${unit})` : medName;
                return (
                  <tr key={medName}>
                    <td style={labelCell}>{label}</td>
                    {days.map(day => {
                      const entry = getTriggerMedDose(day, medName);
                      return (
                        <td
                          key={day.date}
                          onClick={() => onCellClick(day.date)}
                          style={{ ...dataCell, background: "transparent", cursor: "pointer" }}
                        >
                          {entry && <span style={pill}>{entry.dose}</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}

            {/* ── HORMONE LABS section ──────────────────────────────────────── */}
            <tr>
              <td style={{ ...sectionLabel, borderTop: "1px solid var(--hair-2)" }} colSpan={numDayCols + 1}>Hormone Labs</td>
            </tr>
            {(["fsh", "e2", "lh", "prog"] as const).map(labId => {
              const labLabels: Record<string, string> = { fsh: "FSH", e2: "E2", lh: "LH", prog: "P4" };
              const unit = days.map(d => d.labs[labId]?.unit).find(u => u) ?? "";
              const label = unit ? `${labLabels[labId]} (${unit})` : labLabels[labId];
              return (
                <tr key={labId}>
                  <td style={{ ...labelCell }}>{label}</td>
                  {days.map(day => {
                    const lab = day.labs[labId];
                    return (
                      <td
                        key={day.date}
                        onClick={() => onCellClick(day.date)}
                        style={{ ...dataCell, cursor: "pointer" }}
                      >
                        {lab && <span style={pill}>{formatBioValue(lab.value)}</span>}
                      </td>
                    );
                  })}
                </tr>
              );
            })}

            {/* ── ULTRASOUND section ────────────────────────────────────────── */}
            <tr>
              <td style={{ ...sectionLabel, borderTop: "1px solid var(--hair-2)" }} colSpan={numDayCols + 1}>Ultrasound</td>
            </tr>

            {/* Follicles sub-row */}
            <tr>
              <td style={{ ...labelCell }}>Follicles</td>
              {days.map(day => {
                const grouped = formatFollicleCell(day.follicles);
                return (
                  <td
                    key={day.date}
                    onClick={() => onCellClick(day.date)}
                    style={{
                      ...dataCell,
                      textAlign: "center",
                      verticalAlign: "top",
                      paddingTop: "12px",
                      cursor: "pointer",
                    }}
                  >
                    {grouped && (
                      <div style={{ fontSize: "11px", color: "var(--ink-2)", lineHeight: "1.5" }}>
                        {grouped.lines.map((l, i) => (
                          <div key={i}>{l.size}mm: {l.count}</div>
                        ))}
                        {grouped.overflowCount > 0 && (
                          <div style={{ color: "var(--ink-3)", fontStyle: "italic" }}>
                            +{grouped.overflowCount} more
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                );
              })}
            </tr>

            {/* Endo sub-row */}
            <tr>
              <td style={{ ...labelCell }}>Endo (mm)</td>
              {days.map(day => {
                const val = day.endo_thickness;
                return (
                  <td
                    key={day.date}
                    onClick={() => onCellClick(day.date)}
                    style={{ ...dataCell, cursor: "pointer" }}
                  >
                    {val != null && <span style={pill}>{val.toFixed(1)}</span>}
                  </td>
                );
              })}
            </tr>

            {/* ── CLINICAL NOTES section ────────────────────────────────────── */}
            <tr>
              <td style={{ ...sectionLabel, borderTop: "1px solid var(--hair-2)" }} colSpan={numDayCols + 1}>Clinical Notes</td>
            </tr>
            <tr>
              <td style={labelCell}></td>
              {days.map(day => {
                const note = day.source !== "none" && day.clinical_notes.length > 0
                  ? day.clinical_notes[0].text
                  : null;
                const truncated = note && note.length > 60 ? note.slice(0, 57) + "…" : note;
                const extra = day.clinical_notes.length > 1 ? ` +${day.clinical_notes.length - 1}` : "";
                return (
                  <td
                    key={day.date}
                    onClick={() => onCellClick(day.date)}
                    style={{
                      ...cellBase,
                      color: truncated ? "var(--ink-2)" : "var(--ink-4)",
                      fontSize: "11px",
                      verticalAlign: "top",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    {truncated && (
                      <>{truncated}{extra && <span style={{ color: "var(--ink-4)" }}>{extra}</span>}</>
                    )}
                  </td>
                );
              })}
            </tr>

          </tbody>
        </table>
      </div>

      <p style={{ fontSize: "11px", color: "var(--ink-4)", textAlign: "right" }}>
        Click any cell to enter or edit data for that day
      </p>
    </div>
  );
}
