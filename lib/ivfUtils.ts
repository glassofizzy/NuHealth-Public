/**
 * IVF pure utility functions — shared between components and tests.
 *
 * No DB access, no side effects. All functions are deterministic.
 */

import type { StimDayRow, Medication, TriggerData } from "./db";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface FollicleWarning {
  value: number | string;
  message: string;
}

export interface NormalizeResult {
  values: number[];
  warnings: FollicleWarning[];
  unresolved?: string[];
}

export interface GroupedFollicle {
  size: number;
  count: number;
}

export interface EndoUnitResult {
  suspected: "cm" | "mm" | "typo";
  suggestedMm: number;
  message?: string;
}

export interface LabWarning {
  field: string;
  message: string;
}

export interface LabValidationResult {
  warnings: LabWarning[];
  blocked: boolean;
}

export interface TriggerCellResult {
  hasTrigger: boolean;
  detail: {
    isDual: boolean;
    time: string | null;
    meds: string[];
    label: string;
  } | null;
}

// ── Follicle normalization ─────────────────────────────────────────────────────

/**
 * Normalize follicle input to an array of individual mm values with warnings.
 *
 * - `mode: 'grouped'` — expands [{size, count}] to individual mm array.
 * - `mode: 'individual'` — parses numbers from a mixed array; flags ranges and unusual sizes.
 *
 * Always returns { values, warnings[, unresolved] }.
 */
export function normalizeFollicles(
  args:
    | { mode: "grouped"; data: GroupedFollicle[] }
    | { mode: "individual"; data: (number | string)[] }
): NormalizeResult {
  const { mode, data } = args;
  const values: number[] = [];
  const warnings: FollicleWarning[] = [];
  const unresolved: string[] = [];

  if (mode === "grouped") {
    for (const g of data as GroupedFollicle[]) {
      for (let i = 0; i < Math.max(0, g.count); i++) {
        values.push(g.size);
      }
      if (g.size < 1 || g.size > 40) {
        warnings.push({
          value: g.size,
          message: "Unusual follicle size — confirm mm units",
        });
      }
    }
  } else {
    for (const item of data as (number | string)[]) {
      const str = String(item).trim();

      // Detect range entries (e.g., "10-12" or "10–12")
      if (/^\d+\s*[-–]\s*\d+$/.test(str)) {
        unresolved.push(str);
        warnings.push({
          value: str,
          message:
            "Range entries must be entered as individual measurements or grouped counts",
        });
        continue;
      }

      const n = typeof item === "number" ? item : parseFloat(str);
      if (isNaN(n)) {
        warnings.push({ value: str, message: `"${str}" is not a valid number` });
        continue;
      }
      if (n < 1 || n > 40) {
        warnings.push({
          value: n,
          message: "Unusual follicle size — confirm mm units",
        });
      }
      values.push(n);
    }
  }

  const result: NormalizeResult = { values, warnings };
  if (unresolved.length > 0) result.unresolved = unresolved;
  return result;
}

/**
 * Group individual mm follicle array into { size, count }[] sorted descending.
 * Empty input → [].
 */
export function groupFollicles(follicles: number[]): GroupedFollicle[] {
  if (!follicles || follicles.length === 0) return [];
  const counts = new Map<number, number>();
  for (const mm of follicles) counts.set(mm, (counts.get(mm) ?? 0) + 1);
  return Array.from(counts.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([size, count]) => ({ size, count }));
}

// ── Endometrial thickness unit detection ──────────────────────────────────────

/**
 * Detect likely unit-entry errors for endometrial thickness.
 *
 * - Values 0 < n < 2: likely entered in cm → suspect cm
 * - Values 30 < n ≤ 200 with plausible /10 result (3–20mm): likely typo
 * - Otherwise: assumed mm
 * - 0: no detection (zero is zero)
 */
export function detectEndoUnit(n: number): EndoUnitResult | null {
  if (n === 0) return null;
  if (n > 0 && n < 2) {
    return {
      suspected: "cm",
      suggestedMm: parseFloat((n * 10).toFixed(1)),
    };
  }
  if (n > 30 && n <= 200) {
    const candidate = parseFloat((n / 10).toFixed(1));
    if (candidate >= 3 && candidate <= 20) {
      return {
        suspected: "typo",
        suggestedMm: candidate,
        message: `Did you mean ${candidate}mm? ${n}mm is unusually thick.`,
      };
    }
  }
  return { suspected: "mm", suggestedMm: n };
}

// ── Lab validation ────────────────────────────────────────────────────────────

/**
 * Validate stim-day lab values. Returns soft warnings (non-blocking).
 * Currently flags: E2 > 10,000 pmol/L.
 */
export function validateStimDayLabs(labs: {
  e2?: { value: number; unit: string } | null;
  lh?: { value: number; unit: string } | null;
  prog?: { value: number; unit: string } | null;
  fsh?: { value: number; unit: string } | null;
}): LabValidationResult {
  const warnings: LabWarning[] = [];
  if (labs.e2 && labs.e2.value > 10000) {
    warnings.push({
      field: "e2",
      message: `E2 value (${labs.e2.value} ${labs.e2.unit}) is unusually high — confirm entry`,
    });
  }
  return { warnings, blocked: false };
}

// ── Medication helpers ────────────────────────────────────────────────────────

/**
 * Pure sync version of copy-yesterday-meds.
 * Given the full day list and a target date, returns the medications from the preceding day.
 * Returns [] if no prior day record exists.
 */
export function copyYesterdayMeds(
  days: StimDayRow[],
  targetDate: string
): Medication[] {
  const prev = new Date(targetDate + "T00:00:00Z");
  prev.setUTCDate(prev.getUTCDate() - 1);
  const prevDate = prev.toISOString().slice(0, 10);
  const prevDay = days.find(d => d.date === prevDate);
  if (prevDay && prevDay.source !== "none" && prevDay.medications.length > 0) {
    return prevDay.medications.map(m => ({ ...m }));
  }
  return [];
}

// ── Trigger helpers ───────────────────────────────────────────────────────────

/**
 * Convenience wrapper — returns { hasTrigger, detail } for a StimDayRow.
 * detail is null when no trigger_data is present.
 */
export function getTriggerCell(day: StimDayRow): TriggerCellResult {
  if (!day.trigger_data) return { hasTrigger: false, detail: null };
  const t = day.trigger_data as TriggerData;
  return {
    hasTrigger: true,
    detail: {
      isDual: t.isDual,
      time: t.time,
      meds: t.meds.map(m => `${m.name} ${m.dose} ${m.unit}`),
      label: t.isDual ? "Dual Trigger" : "Trigger",
    },
  };
}
