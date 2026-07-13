// Pure dose formatting + parsing helpers for the treatment drawer.
// Parsing is deliberately strict: an unrecognised dose returns null and the
// dosage chart degrades gracefully rather than plotting a wrong number.

import type { DoseGuideline } from "./drawerTypes";

export type DoseUnit = DoseGuideline["unit"]; // "mg" | "mcg" | "IU" | "g"

// Format a dose amount, promoting ≥1000 mg to g for readability.
export function doseAmount(value: number, unit: DoseUnit): string {
  if (unit === "mg" && value >= 1000) {
    const g = value / 1000;
    return `${Number.isInteger(g) ? g : g.toFixed(1)} g`;
  }
  return `${value} ${unit}`;
}

export function doseText(g: DoseGuideline): string {
  if (g.dose_per_kg != null) return `${g.dose_per_kg} ${g.unit}/kg`;
  if (g.dose_min != null && g.dose_max != null && g.dose_min !== g.dose_max) {
    return `${g.dose_min}–${doseAmount(g.dose_max, g.unit)}`;
  }
  const v = g.dose_min ?? g.dose_max;
  return v != null ? doseAmount(v, g.unit) : "—";
}

export const KIND_LABELS: Record<DoseGuideline["kind"], string> = {
  rda: "RDA", ai: "Adequate intake", general: "General use",
  repletion: "Repletion", maintenance: "Maintenance", therapeutic: "Therapeutic", performance: "Performance",
};

export function guidelineLabel(g: DoseGuideline): string {
  return g.label?.trim() || KIND_LABELS[g.kind];
}

// ── parsing ──────────────────────────────────────────────────────────────────

const UNIT_ALIASES: Record<string, DoseUnit> = {
  mg: "mg", mcg: "mcg", "µg": "mcg", ug: "mcg", g: "g", iu: "IU",
};

// mass units expressed in mg; IU is not a mass and never converts.
const MG_FACTOR: Record<Exclude<DoseUnit, "IU">, number> = { mcg: 0.001, mg: 1, g: 1000 };

export function convertDose(value: number, from: DoseUnit, to: DoseUnit): number | null {
  if (from === to) return value;
  if (from === "IU" || to === "IU") return null;
  return (value * MG_FACTOR[from]) / MG_FACTOR[to];
}

const NUM = String.raw`\d+(?:[\d,]*\d)?(?:\.\d+)?`;
const UNIT = String.raw`(mcg|µg|ug|mg|iu|g)`;
const MULT_RE = new RegExp(String.raw`(${NUM})\s*[x×]\s*(${NUM})\s*${UNIT}\b`, "i");
const SINGLE_RE = new RegExp(String.raw`(${NUM})\s*${UNIT}\b`, "i");
const RANGE_RE = new RegExp(String.raw`(${NUM})\s*(?:–|—|-|to)\s*(${NUM})\s*${UNIT}\b`, "i");

const toNum = (s: string) => parseFloat(s.replace(/,/g, ""));

/** First `amount + unit` (or `N × M unit`) found in free text, in its own unit. */
export function parseDoseValue(text: string | null | undefined): { value: number; unit: DoseUnit } | null {
  if (!text) return null;
  const m = MULT_RE.exec(text);
  if (m) {
    const unit = UNIT_ALIASES[m[3].toLowerCase()];
    return unit ? { value: toNum(m[1]) * toNum(m[2]), unit } : null;
  }
  const s = SINGLE_RE.exec(text);
  if (s) {
    const unit = UNIT_ALIASES[s[2].toLowerCase()];
    return unit ? { value: toNum(s[1]), unit } : null;
  }
  return null;
}

/** Parse free text ("2 x 500 mg caps daily") into `unit`; null when it can't be trusted. */
export function parseDoseToUnit(text: string | null | undefined, unit: DoseUnit): number | null {
  const parsed = parseDoseValue(text);
  if (!parsed || parsed.value <= 0) return null;
  return convertDose(parsed.value, parsed.unit, unit);
}

/** RDA parsed from display text; null when the text declares no RDA exists. */
export function parseRdaDisplay(text: string | null | undefined, unit: DoseUnit): number | null {
  if (!text || /no\s+(?:established|official|set)\s+RDA/i.test(text)) return null;
  return parseDoseToUnit(text, unit);
}

/**
 * The guideline that anchors the green safe-range band: the matched baseline
 * when it carries a dose range, else a well-documented (strong-evidence)
 * range — maintenance protocol first, then a matched situational guideline.
 * Per-kg-only guidelines can't anchor an absolute axis and are skipped.
 */
export function pickBandGuideline(matched: {
  baseline: DoseGuideline | null;
  situational: DoseGuideline[];
  protocol: DoseGuideline[];
} | null | undefined): DoseGuideline | null {
  const ranged = (g: DoseGuideline | null | undefined): g is DoseGuideline =>
    g != null && g.dose_min != null && g.dose_max != null;
  if (ranged(matched?.baseline)) return matched!.baseline;
  const maintenance = matched?.protocol.find(g => g.protocol_phase === "maintenance" && g.evidence === "strong" && ranged(g));
  if (maintenance) return maintenance;
  return matched?.situational.find(g => g.evidence === "strong" && ranged(g)) ?? null;
}

/** First "min–max unit" range found in free text ("310–420 mg/day adults…"), in its own unit. */
export function parseDoseRange(text: string | null | undefined): { min: number; max: number; unit: DoseUnit } | null {
  if (!text) return null;
  const m = RANGE_RE.exec(text);
  if (!m) return null;
  const unit = UNIT_ALIASES[m[3].toLowerCase()];
  if (!unit) return null;
  const min = toNum(m[1]);
  const max = toNum(m[2]);
  return min > 0 && max >= min ? { min, max, unit } : null;
}

/**
 * Axis bounds for the dose number line: 10% padding beyond the lowest/highest
 * plotted point. Order-agnostic min/max keeps the axis sane when UL < RDA
 * (legitimate for magnesium — the UL covers supplemental intake only).
 */
export function computeDoseAxis(points: number[]): { axisMin: number; axisMax: number } {
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = Math.max(max - min, 1);
  return { axisMin: Math.max(0, min - span * 0.1), axisMax: max + span * 0.1 };
}
