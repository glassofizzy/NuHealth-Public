/**
 * Biomarker freshness scoring + temporal compatibility for cross-system insights.
 *
 * Pure functions — no DB reads. Callers (lib/insights.ts) pass in marker snapshots
 * and any CMS-edited window overrides. See REQUIREMENTS.md §8c (Temporal Model).
 */

export type VolatilityClass =
  | "stable_genetic"
  | "structural_imaging"
  | "glycemic"
  | "lipid"
  | "ovarian_reserve"
  | "nutrient"
  | "liver_enzyme"
  | "inflammation"
  | "reproductive_hormone"
  | "urine";

export type FreshnessScore =
  | "current"      // within the class's current window
  | "recent"       // past current but within ~2x current
  | "stale"        // past recent but within 2x recent (still usable as historical trend)
  | "historical"   // beyond 2x recent — background context only
  | "timeless";    // stable_genetic markers — never expire

export type TemporalCompatibility =
  | "same_snapshot"
  | "compatible_window"
  | "mixed_age"
  | "historical_context_only"
  | "incompatible";

export interface FreshnessWindow { currentMaxDays: number; recentMaxDays: number; }
export type FreshnessWindows = Record<VolatilityClass, FreshnessWindow>;

/**
 * Fast-moving classes — used by computeTemporalCompatibility to suppress
 * cross-system insights when two fast-moving markers span large gaps.
 */
const FAST_MOVING: ReadonlySet<VolatilityClass> = new Set<VolatilityClass>([
  "liver_enzyme", "inflammation", "reproductive_hormone", "urine",
]);

/**
 * Default freshness windows in days. Values are taken at the LONGER end of each
 * clinical range from the project's volatility taxonomy. CMS-overridable via
 * app_settings.freshness_windows.
 */
export const DEFAULT_FRESHNESS_WINDOWS: FreshnessWindows = {
  stable_genetic:       { currentMaxDays: Infinity, recentMaxDays: Infinity }, // → "timeless"
  structural_imaging:   { currentMaxDays: 730,  recentMaxDays: 1825 },         // current ≤ 24 mo, stale-after 60 mo (context-specific)
  lipid:                { currentMaxDays: 365,  recentMaxDays: 540 },          // current ≤ 12 mo, stale-after 18 mo
  ovarian_reserve:      { currentMaxDays: 365,  recentMaxDays: 730 },          // current ≤ 12 mo, stale-after 24 mo
  nutrient:             { currentMaxDays: 365,  recentMaxDays: 730 },          // current ≤ 12 mo, stale-after 24 mo
  glycemic:             { currentMaxDays: 90,   recentMaxDays: 180 },          // current ≤ 3 mo, stale-after 6 mo
  liver_enzyme:         { currentMaxDays: 90,   recentMaxDays: 180 },          // current ≤ 3 mo, stale-after 6 mo
  inflammation:         { currentMaxDays: 56,   recentMaxDays: 90 },           // current ≤ 8 wk, stale-after 3 mo
  reproductive_hormone: { currentMaxDays: 180,  recentMaxDays: 365 },          // current ≤ 6 mo general fertility; IVF stim handled by prompt rule
  urine:                { currentMaxDays: 28,   recentMaxDays: 60 },           // current ≤ 4 wk, stale-after 2 mo
};

export function isVolatilityClass(s: string | null | undefined): s is VolatilityClass {
  return s != null && s in DEFAULT_FRESHNESS_WINDOWS;
}

/**
 * Resolve effective windows by merging an override with defaults. Any class missing
 * from the override falls back to the default. Used by callers that read the JSON
 * blob from app_settings.freshness_windows.
 */
export function resolveWindows(override: Partial<FreshnessWindows> | null | undefined): FreshnessWindows {
  if (!override) return DEFAULT_FRESHNESS_WINDOWS;
  const out: FreshnessWindows = { ...DEFAULT_FRESHNESS_WINDOWS };
  for (const key of Object.keys(DEFAULT_FRESHNESS_WINDOWS) as VolatilityClass[]) {
    const ov = override[key];
    if (ov && typeof ov.currentMaxDays === "number" && typeof ov.recentMaxDays === "number") {
      out[key] = ov;
    }
  }
  return out;
}

function daysBetween(fromISO: string, toISO: string): number {
  const from = Date.parse(fromISO);
  const to = Date.parse(toISO);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.floor((to - from) / 86_400_000);
}

/**
 * Compute a freshness score for a single biomarker result.
 * - `stable_genetic` markers always return "timeless" regardless of asOfDate.
 * - Unknown/null class → falls back to "nutrient" (conservative medium volatility).
 */
export function computeFreshness(
  cls: VolatilityClass | null,
  asOfDate: string,
  today: string = new Date().toISOString().slice(0, 10),
  windows: FreshnessWindows = DEFAULT_FRESHNESS_WINDOWS,
): FreshnessScore {
  if (cls === "stable_genetic") return "timeless";
  const effective: VolatilityClass = cls ?? "nutrient";
  const days = Math.max(0, daysBetween(asOfDate, today));
  const w = windows[effective];
  if (days <= w.currentMaxDays) return "current";
  if (days <= w.recentMaxDays) return "recent";
  if (days <= w.recentMaxDays * 2) return "stale";
  return "historical";
}

export interface TemporalSnapshot {
  biomarkerId: string;
  volatilityClass: VolatilityClass | null;
  asOfDate: string;
  freshness: FreshnessScore;
}

export interface TemporalContext {
  compatibility: TemporalCompatibility;
  oldestMarker: { id: string; asOfDate: string } | null;
  newestMarker: { id: string; asOfDate: string } | null;
  spanDays: number;
}

/**
 * Classify a group of markers (typically the biomarkers backing one cross-system
 * insight axis) for temporal compatibility. Encodes the project rule:
 *
 *  - same_snapshot      → all dates identical: proceed normally
 *  - compatible_window  → span fits inside the tightest current window: proceed normally
 *  - incompatible       → any fast-moving marker spans more than its recent window:
 *                         the cross-system insight cannot be honestly drawn
 *  - historical_context_only → every marker is stale/historical/timeless: use only as background
 *  - mixed_age          → some current, some stale: downgrade confidence + name the older marker
 */
export function computeTemporalCompatibility(
  snapshots: TemporalSnapshot[],
  windows: FreshnessWindows = DEFAULT_FRESHNESS_WINDOWS,
): TemporalContext {
  if (snapshots.length === 0) {
    return { compatibility: "same_snapshot", oldestMarker: null, newestMarker: null, spanDays: 0 };
  }
  if (snapshots.length === 1) {
    const s = snapshots[0];
    return {
      compatibility: "same_snapshot",
      oldestMarker: { id: s.biomarkerId, asOfDate: s.asOfDate },
      newestMarker: { id: s.biomarkerId, asOfDate: s.asOfDate },
      spanDays: 0,
    };
  }

  // Find oldest/newest by asOfDate. Skip any malformed dates.
  let oldest = snapshots[0];
  let newest = snapshots[0];
  for (const s of snapshots) {
    if (Date.parse(s.asOfDate) < Date.parse(oldest.asOfDate)) oldest = s;
    if (Date.parse(s.asOfDate) > Date.parse(newest.asOfDate)) newest = s;
  }
  const spanDays = daysBetween(oldest.asOfDate, newest.asOfDate);
  const oldestMarker = { id: oldest.biomarkerId, asOfDate: oldest.asOfDate };
  const newestMarker = { id: newest.biomarkerId, asOfDate: newest.asOfDate };

  if (spanDays === 0) {
    return { compatibility: "same_snapshot", oldestMarker, newestMarker, spanDays };
  }

  const freshSet = new Set(snapshots.map(s => s.freshness));
  const allFreshOrTimeless = snapshots.every(s =>
    s.freshness === "current" || s.freshness === "recent" || s.freshness === "timeless"
  );
  const allStaleOrTimeless = snapshots.every(s =>
    s.freshness === "stale" || s.freshness === "historical" || s.freshness === "timeless"
  );

  // Tightest current window among the non-timeless classes present.
  const nonTimelessCurrentWindows = snapshots
    .filter(s => s.volatilityClass != null && s.volatilityClass !== "stable_genetic")
    .map(s => windows[(s.volatilityClass as VolatilityClass)].currentMaxDays)
    .filter(d => Number.isFinite(d));
  const tightestCurrent = nonTimelessCurrentWindows.length > 0
    ? Math.min(...nonTimelessCurrentWindows)
    : Infinity;

  // incompatible — the OLDEST marker is fast-moving AND itself stale/historical.
  // Rationale: combining a recent slow marker (e.g. vitamin D from 2 years ago) with
  // a current fast marker is "mixed_age" — both can still be cited as long as we
  // caveat the older one. But combining two fast-moving markers across snapshots
  // (e.g. CRP 18 months apart) cannot honestly support a current insight at all.
  if (
    oldest.volatilityClass &&
    FAST_MOVING.has(oldest.volatilityClass) &&
    (oldest.freshness === "stale" || oldest.freshness === "historical")
  ) {
    return { compatibility: "incompatible", oldestMarker, newestMarker, spanDays };
  }

  if (allFreshOrTimeless && spanDays <= tightestCurrent) {
    return { compatibility: "compatible_window", oldestMarker, newestMarker, spanDays };
  }

  if (allStaleOrTimeless) {
    return { compatibility: "historical_context_only", oldestMarker, newestMarker, spanDays };
  }

  // Anything else with a non-trivial span and mixed freshness.
  if (freshSet.size > 1 || !allFreshOrTimeless) {
    return { compatibility: "mixed_age", oldestMarker, newestMarker, spanDays };
  }

  return { compatibility: "compatible_window", oldestMarker, newestMarker, spanDays };
}
