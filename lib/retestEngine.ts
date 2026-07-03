import {
  getBiomarkers, getCategories, getLatestResults, getResultsForBiomarker,
  getAllRetestRules,
  getActiveRetestTemplates, getUserProfile, resolveRanges, statusDirection,
  getFreshnessWindowsOverride,
} from "./db";
import { getActiveInterventions, type InterventionView } from "./treatmentDb";
import { isVolatilityClass, resolveWindows, type FreshnessWindows, type VolatilityClass } from "./freshness";
import { RELATIONSHIP_AXES } from "./biomarkerRelations";

const MAX_COMPANION_MISSING = 3; // cap missing names rendered into the suggestion

// Phase-dependent hormones swing wildly during an IVF stimulation cycle, so a
// normal-range comparison is not meaningful — they are excluded from value-based triggers.
const IVF_STIM_PHASE = "IVF stim";

// ── Types ───────────────────────────────────────────────────────────────────

export type RetestReason =
  | { kind: "stale";     lastTested: string; intervalDays: number }
  | { kind: "severity";  status: "atrisk" | "borderline"; suggestedDays: number }
  | { kind: "treatment"; eventLabel: string; eventDate: string; intervalDays: number; ruleId: string }
  | { kind: "trend";     direction: "up" | "down"; readingCount: number; pctDelta: number }
  | { kind: "companion"; missingBiomarkerIds: string[]; missingNames: string[]; panelName: string };

export interface RetestEntry {
  biomarkerId: string;
  biomarkerName: string;
  categoryId: string;
  categoryName: string;
  lastValue: number | null;
  lastQualitative: string | null;
  lastDate: string | null;
  status: string | null;
  direction: "high" | "low" | null;
  reasons: RetestReason[];
  earliestDueDate: string;
  suggestion: string;
}

// Lower number = higher priority when a biomarker has several reasons.
const PRIORITY: Record<RetestReason["kind"], number> = {
  severity: 0, treatment: 1, trend: 2, stale: 3, companion: 4,
};

export const RETEST_DEFAULT_TEMPLATES: Record<string, string> = {
  stale:     "{biomarker} — last tested {monthsAgo} months ago ({intervalRec} recommended).",
  severity:  "{biomarker} {statusLabel} ({value}{unit}) — retest in {windowLabel}.",
  treatment: "Started {eventLabel} on {eventDate} — retest {biomarker} in {windowLabel}.",
  trend:     "{biomarker} trending {direction} over {n} readings — retest in {windowLabel}.",
  companion: "You have {biomarker} but not {missingList} — consider the full {panelName}.",
};

// ── Date helpers ──────────────────────────────────────────────────────────────

function parseDate(s: string): Date { return new Date(s.slice(0, 10) + "T00:00:00Z"); }
function isoDate(d: Date): string { return d.toISOString().slice(0, 10); }
function addDays(s: string, n: number): string {
  const d = parseDate(s); d.setUTCDate(d.getUTCDate() + n); return isoDate(d);
}
function daysBetween(from: string, to: Date): number {
  return Math.floor((to.getTime() - parseDate(from).getTime()) / 86_400_000);
}

// ── Label helpers ─────────────────────────────────────────────────────────────

function windowLabel(days: number): string {
  if (days <= 14) return "2 weeks";
  if (days <= 35) return "4 weeks";
  if (days <= 50) return "6 weeks";
  if (days <= 100) return "3 months";
  if (days <= 200) return "6 months";
  return "a year";
}
function intervalRec(days: number): string {
  if (days === 365) return "annual";
  if (days === 730) return "every 2 years";
  if (days === 180) return "every 6 months";
  return `every ${Math.round(days / 30)} months`;
}
export function applyTemplate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

function likeToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("^" + escaped.replace(/%/g, ".*").replace(/_/g, ".") + "$", "i");
}

// ── Engine ──────────────────────────────────────────────────────────────────

interface RawReason { reason: RetestReason; dueDate: string }

/**
 * Sprint U W6 — freshness is the source of truth for retest cadence.
 * Precedence ladder for the "stale" stale-signal interval:
 *   1. Treatment rules (e.g., 42d after levothyroxine) emit their own signal kind, not stale.
 *   2. Per-biomarker `retest_interval_days` override — if a clinician explicitly set one via the CMS.
 *   3. Class default from `volatility_class` × `getFreshnessWindows()` (the canonical source).
 *
 * Returns null when the biomarker is `stable_genetic` (timeless) or its class is unknown
 * and no legacy override is set.
 */
function getStaleWindow(
  biomarker: { volatility_class: string | null; retest_interval_days: number | null },
  windows: FreshnessWindows,
): number | null {
  if (biomarker.retest_interval_days != null) return biomarker.retest_interval_days;
  const cls = biomarker.volatility_class;
  if (!isVolatilityClass(cls)) return null;
  const days = windows[cls as VolatilityClass].currentMaxDays;
  return Number.isFinite(days) ? days : null;
}

export function computeRetests(
  now: Date = new Date(),
  interventions: InterventionView[] = getActiveInterventions(),
): RetestEntry[] {
  const biomarkers = getBiomarkers();
  const bioMap = new Map(biomarkers.map(b => [b.id, b]));
  const catMap = new Map(getCategories().map(c => [c.id, c.name]));
  const templates = { ...RETEST_DEFAULT_TEMPLATES, ...(getActiveRetestTemplates() ?? {}) };
  const windows = resolveWindows(getFreshnessWindowsOverride());
  const profile = getUserProfile();
  const sex = profile?.sex ?? null;
  const age = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;

  // Latest reading per biomarker (live status recomputed by getLatestResults).
  const latest = getLatestResults();
  const latestMap = new Map(latest.map(r => [r.biomarker_id, r]));

  const byBio = new Map<string, RawReason[]>();
  const push = (bioId: string, raw: RawReason) => {
    const arr = byBio.get(bioId) ?? [];
    arr.push(raw);
    byBio.set(bioId, arr);
  };

  // 1. Stale — last result is older than the class-driven freshness window
  //    (or a per-biomarker override, when one has been explicitly set).
  for (const b of biomarkers) {
    const intervalDays = getStaleWindow(b, windows);
    if (intervalDays == null) continue;
    const last = latestMap.get(b.id);
    if (!last) continue;
    const age = daysBetween(last.report_date, now);
    if (age > intervalDays) {
      push(b.id, {
        reason: { kind: "stale", lastTested: last.report_date, intervalDays },
        dueDate: addDays(last.report_date, intervalDays),
      });
    }
  }

  // 2. Severity — at-risk/borderline result older than 14 days.
  for (const r of latest) {
    if (r.status !== "atrisk" && r.status !== "borderline") continue;
    if (daysBetween(r.report_date, now) < 14) continue;
    // Skip phase-dependent hormones measured during an IVF stim cycle (expected to be extreme).
    if (bioMap.get(r.biomarker_id)?.phase_dependent === 1 && r.cycle_phase === IVF_STIM_PHASE) continue;
    const suggestedDays = r.status === "atrisk" ? 28 : 42;
    push(r.biomarker_id, {
      reason: { kind: "severity", status: r.status, suggestedDays },
      dueDate: addDays(r.report_date, suggestedDays),
    });
  }

  // 3. Treatment — recent medication/supplement matched to a retest rule. Interventions live in
  //    treatment_records (C2); getActiveInterventions maps them to medication/supplement kinds.
  const rules = getAllRetestRules();
  for (const ev of interventions) {
    if (ev.kind !== "medication" && ev.kind !== "supplement") continue;
    if (!ev.start_date) continue;
    const startAge = daysBetween(ev.start_date, now);
    if (startAge < 0 || startAge > 180) continue; // started within the last 6 months
    for (const rule of rules) {
      if (rule.event_kind !== ev.kind) continue;
      if (!likeToRegex(rule.label_pattern).test(ev.label)) continue;
      push(rule.biomarker_id, {
        reason: { kind: "treatment", eventLabel: ev.label, eventDate: ev.start_date, intervalDays: rule.interval_days, ruleId: rule.id },
        dueDate: addDays(ev.start_date, rule.interval_days),
      });
    }
  }

  // 4. Trend — ≥3 monotonic readings with >15% total change (volatile markers only).
  for (const b of biomarkers) {
    if (b.likely_changes === 0) continue;
    // Skip phase-dependent hormones whose latest reading is an IVF stim measurement.
    if (b.phase_dependent === 1 && latestMap.get(b.id)?.cycle_phase === IVF_STIM_PHASE) continue;
    const history = getResultsForBiomarker(b.id);
    if (history.length < 3) continue;
    const vals = history.map(h => h.value);
    const first = vals[0], last = vals[vals.length - 1];
    if (first === 0) continue;
    const pctDelta = (last - first) / Math.abs(first);
    if (Math.abs(pctDelta) <= 0.15) continue;
    const up = pctDelta > 0;
    const monotonic = vals.every((v, i) => i === 0 || (up ? v >= vals[i - 1] : v <= vals[i - 1]));
    if (!monotonic) continue;
    const lastDate = history[history.length - 1].report_date;
    push(b.id, {
      reason: { kind: "trend", direction: up ? "up" : "down", readingCount: vals.length, pctDelta },
      dueDate: addDays(lastDate, 90),
    });
  }

  // 5. Companion gap (Sprint U W2) — active relationship axis missing one or more
  //    never-tested members. Axes are broader than panels (e.g., cardio_metabolic
  //    has 16 members); we cap missing names at MAX_COMPANION_MISSING so the
  //    suggestion stays readable.
  for (const axis of RELATIONSHIP_AXES) {
    const members = axis.biomarkerIds;
    if (members.length < 2) continue;
    const present = members
      .map(m => latestMap.get(m))
      .filter((r): r is NonNullable<typeof r> => !!r && daysBetween(r.report_date, now) <= 90);
    if (present.length === 0) continue; // axis not recently active
    const missing = members.filter(m => !latestMap.has(m));
    if (missing.length === 0) continue;
    const cappedMissing = missing.slice(0, MAX_COMPANION_MISSING);
    const anchor = present.sort((a, b) => b.report_date.localeCompare(a.report_date))[0];
    push(anchor.biomarker_id, {
      reason: {
        kind: "companion",
        missingBiomarkerIds: cappedMissing,
        missingNames: cappedMissing.map(m => bioMap.get(m)?.name ?? m),
        panelName: axis.name, // field name kept for back-compat; renders as axis name
      },
      dueDate: isoDate(now),
    });
  }

  // ── Merge by biomarker, render suggestion from the highest-priority reason ──
  const entries: RetestEntry[] = [];
  for (const [bioId, raws] of byBio) {
    const bio = bioMap.get(bioId);
    if (!bio) continue;
    const last = latestMap.get(bioId);
    // Fully exclude phase-dependent hormones measured during an IVF stim cycle (any reason).
    if (bio.phase_dependent === 1 && last?.cycle_phase === IVF_STIM_PHASE) continue;
    raws.sort((a, b) => PRIORITY[a.reason.kind] - PRIORITY[b.reason.kind]);
    const earliestDueDate = raws.map(r => r.dueDate).sort()[0];

    // Direction (high/low) for out-of-range numeric markers, for accurate labelling.
    let direction: "high" | "low" | null = null;
    if (last && last.qualitative_result == null && (last.status === "atrisk" || last.status === "borderline")) {
      const range = resolveRanges(bioId, last.cycle_phase, last.report_date, sex, age);
      if (range) direction = statusDirection(last.value, range);
    }

    const suggestion = renderSuggestion(raws[0].reason, bio, last, direction, templates, rules);
    entries.push({
      biomarkerId: bioId,
      biomarkerName: bio.name,
      categoryId: bio.category_id,
      categoryName: catMap.get(bio.category_id) ?? bio.category_id,
      lastValue: last?.value ?? null,
      lastQualitative: last?.qualitative_result ?? null,
      lastDate: last?.report_date ?? null,
      status: last?.status ?? null,
      direction,
      reasons: raws.map(r => r.reason),
      earliestDueDate,
      suggestion,
    });
  }

  entries.sort((a, b) => a.earliestDueDate.localeCompare(b.earliestDueDate));
  return entries;
}

function renderSuggestion(
  reason: RetestReason,
  bio: { name: string; unit: string | null; retest_interval_days: number | null },
  last: { value: number; qualitative_result?: string | null } | undefined,
  direction: "high" | "low" | null,
  templates: Record<string, string>,
  rules: ReturnType<typeof getAllRetestRules>,
): string {
  const unit = bio.unit ? ` ${bio.unit}` : "";
  switch (reason.kind) {
    case "stale":
      return applyTemplate(templates.stale, {
        biomarker: bio.name,
        monthsAgo: Math.max(1, Math.round(reason.intervalDays / 30.44)),
        intervalRec: intervalRec(reason.intervalDays),
      });
    case "severity": {
      const label = reason.status === "borderline" ? "borderline"
        : direction === "high" ? "high"
        : direction === "low" ? "low"
        : "out of range";
      const isQual = last?.qualitative_result != null;
      return applyTemplate(templates.severity, {
        biomarker: bio.name,
        statusLabel: label,
        value: isQual ? last!.qualitative_result! : (last?.value ?? ""),
        unit: isQual ? "" : unit,
        windowLabel: windowLabel(reason.suggestedDays),
      });
    }
    case "treatment": {
      // Prefer a CMS "treatment" override; otherwise the rule's own reason_template.
      const ruleTpl = rules.find(r => r.id === reason.ruleId)?.reason_template;
      const tpl = templates.treatment !== RETEST_DEFAULT_TEMPLATES.treatment ? templates.treatment : (ruleTpl ?? templates.treatment);
      return applyTemplate(tpl, {
        biomarker: bio.name,
        eventLabel: reason.eventLabel,
        eventDate: reason.eventDate,
        windowLabel: windowLabel(reason.intervalDays),
      });
    }
    case "trend":
      return applyTemplate(templates.trend, {
        biomarker: bio.name,
        direction: reason.direction,
        n: reason.readingCount,
        windowLabel: windowLabel(90),
      });
    case "companion":
      return applyTemplate(templates.companion, {
        biomarker: bio.name,
        missingList: reason.missingNames.join(", "),
        panelName: reason.panelName,
      });
  }
}
