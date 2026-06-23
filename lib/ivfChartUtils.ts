/**
 * ivfChartUtils.ts — Pure chart data transforms for the IVF follicle growth chart.
 *
 * All functions are deterministic and free of side effects for easy unit testing.
 */

import type { StimDayRow } from "./db";

// ── Interfaces ────────────────────────────────────────────────────────────────

export interface ChartVisit {
  cycleDay: number;
  follicles: number[];
  isTrigger: boolean;
}

export interface ChartSeries {
  label: string;
  paletteIndex: number;  // position in series array → deterministic palette
  visits: ChartVisit[];
  triggerDay: number | null;
  warnings: { size: number; message: string }[];
}

export interface ClusteredFollicle {
  cycleDay: number;
  size: number;
  count: number;
}

// ── Maturity buckets ──────────────────────────────────────────────────────────

export type MaturityBucket = "small" | "growing" | "approaching" | "mature";

/**
 * Classifies a follicle by size into a maturity bucket:
 *   <10mm  → small
 *   10–13  → growing
 *   14–17  → approaching
 *   ≥18    → mature
 */
export function maturityBucket(size: number): MaturityBucket {
  if (size < 10) return "small";
  if (size <= 13) return "growing";
  if (size <= 17) return "approaching";
  return "mature";
}

// ── Palette system ────────────────────────────────────────────────────────────

export interface FolliclePalette {
  small: string;
  growing: string;
  approaching: string;
  mature: string;
  accent: string;
}

/**
 * Six hand-tuned, colour-blind-safe palettes for the first six series.
 * Indices 0–5 cover all UI-selectable combinations (max 4 on chart, 3 comparison).
 */
export const FOLLICLE_PALETTES: FolliclePalette[] = [
  // 0 — ER #1: slate blue-grey (#95a8ac family)
  { small: "#d4dfe1", growing: "#b5c8cb", approaching: "#95a8ac", mature: "#6b8a8e", accent: "#6b8a8e" },
  // 1 — ER #2: japandi warm (earth / clay)
  { small: "#e0cfc3", growing: "#c09e85", approaching: "#91806c", mature: "#7f6554", accent: "#7f6554" },
  // 2 — ER #3: dusty rose (#d4b1b0 family)
  { small: "#f0dedd", growing: "#d4b1b0", approaching: "#be8a88", mature: "#ab6a55", accent: "#ab6a55" },
  // 3 — ER #4: japandi olive-green
  { small: "#e3e4d5", growing: "#b9b99d", approaching: "#8c8d76", mature: "#636450", accent: "#636450" },
  // 4 — gold (unchanged)
  { small: "#e8dfc5", growing: "#d4bf85", approaching: "#b89a45", mature: "#8a7030", accent: "#8a7030" },
  // 5 — teal (unchanged)
  { small: "#d0e0e0", growing: "#8ac0be", approaching: "#529e9c", mature: "#267a78", accent: "#267a78" },
];

/**
 * Generates an oklch palette for index ≥ 6 using the golden-angle hue distribution.
 * hue = (index × 137.508) % 360 — guarantees maximally distinct hues for any N.
 */
export function generatePalette(index: number): FolliclePalette {
  const hue = (index * 137.508) % 360;
  return {
    small:       `oklch(0.88 0.05 ${hue.toFixed(1)})`,
    growing:     `oklch(0.78 0.09 ${hue.toFixed(1)})`,
    approaching: `oklch(0.65 0.12 ${hue.toFixed(1)})`,
    mature:      `oklch(0.50 0.15 ${hue.toFixed(1)})`,
    accent:      `oklch(0.50 0.15 ${hue.toFixed(1)})`,
  };
}

/**
 * Returns the palette for a given index.
 * Uses hand-tuned palettes for 0–5; generates oklch palettes for ≥6.
 */
export function getPalette(index: number): FolliclePalette {
  return index < FOLLICLE_PALETTES.length ? FOLLICLE_PALETTES[index] : generatePalette(index);
}

/**
 * Maps a follicle size to its colour within a given series palette.
 */
export function colorForSize(size: number, paletteIndex: number): string {
  const palette = getPalette(paletteIndex);
  const bucket = maturityBucket(size);
  return palette[bucket];
}

// ── Chart data transforms ─────────────────────────────────────────────────────

/** Suspicious size threshold — follicles >35mm are likely measurement errors. */
const MAX_REASONABLE_SIZE = 35;

/**
 * Builds a chart series from a single cycle's stim days.
 * Only days with follicle data (non-empty follicles array) are included as visits.
 * Source='none' (synthetic fill-in) days are excluded.
 * Trigger detection uses `trigger_data !== null` (not day_type).
 */
export function buildChartSeries(
  days: StimDayRow[],
  opts: { label: string; paletteIndex: number },
): ChartSeries {
  const visits: ChartVisit[] = [];
  let triggerDay: number | null = null;
  const warnings: { size: number; message: string }[] = [];

  for (const day of days) {
    if (day.source === "none") continue;
    if (day.trigger_data !== null) {
      triggerDay = day.cycle_day;
    }
    if (day.follicles.length === 0) continue;

    // Warn about suspicious sizes.
    for (const size of day.follicles) {
      if (size > MAX_REASONABLE_SIZE) {
        warnings.push({ size, message: `Follicle size ${size}mm on D${day.cycle_day} exceeds expected range` });
      }
    }

    visits.push({
      cycleDay: day.cycle_day,
      follicles: day.follicles,
      isTrigger: day.trigger_data !== null,
    });
  }

  return {
    label: opts.label,
    paletteIndex: opts.paletteIndex,
    visits,
    triggerDay,
    warnings,
  };
}

/**
 * Builds all chart series for a set of cycles.
 * Assigns paletteIndex = input array index — each cycle gets a distinct palette.
 * Supports any number of cycles; palettes 0–5 are hand-tuned, ≥6 are generated.
 */
export function buildAllSeries(
  inputs: { days: StimDayRow[]; label: string }[],
): ChartSeries[] {
  return inputs.map((input, i) =>
    buildChartSeries(input.days, { label: input.label, paletteIndex: i })
  );
}

/**
 * Clusters follicles by size for a single cycle day.
 * Returns one entry per unique size, sorted descending.
 */
export function clusterFollicles(follicles: number[], cycleDay: number): ClusteredFollicle[] {
  const countBySize = new Map<number, number>();
  for (const size of follicles) {
    countBySize.set(size, (countBySize.get(size) ?? 0) + 1);
  }
  return Array.from(countBySize.entries())
    .sort(([a], [b]) => b - a)
    .map(([size, count]) => ({ cycleDay, size, count }));
}
