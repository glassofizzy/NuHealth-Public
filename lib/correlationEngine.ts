import {
  getDb, getBiomarkers, getCategories, getResultsForBiomarker,
  getUserProfile, resolveRanges, computeStatus, getActiveCorrelationTemplates,
  type TestResult, type LifeEvent,
} from "./db";
import { getClinicalEvents } from "./clinicalEvents";
import { getActiveInterventions, type InterventionView } from "./treatmentDb";

// ── Types ───────────────────────────────────────────────────────────────────

export type CorrelationKind =
  | { kind: "delta";      pctChange: number }
  | { kind: "tier-shift"; from: string; to: string }
  | { kind: "during";     overlap: boolean }
  | { kind: "cyclical";   phase: string; nObservations: number };

export interface CorrelationEntry {
  biomarkerId: string;
  biomarkerName: string;
  categoryId: string;
  categoryName: string;
  eventId: string;
  eventLabel: string;
  eventKind: string;
  eventStart: string;
  eventEnd: string | null;
  correlation: CorrelationKind;
  beforeValue: number | null;
  afterValue: number | null;
  observation: string;
}

const PCT_THRESHOLD = 0.20;
const CV_THRESHOLD = 0.30;
const PER_CATEGORY_CAP = 10;

export const CORRELATION_DEFAULT_TEMPLATES: Record<string, string> = {
  "delta":      "{biomarker} {changeVerb} {pctLabel} ({before} → {after}) around {eventLabel} ({eventDate}).",
  "tier-shift": "{biomarker} moved from {fromLabel} to {toLabel} around {eventLabel} ({eventDate}).",
  "during":     "{biomarker} was out of range during {eventLabel}.",
  "cyclical":   "{biomarker} held steady across {n} {phase}-phase readings.",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseDate(s: string): Date { return new Date(s.slice(0, 10) + "T00:00:00Z"); }
function isoDate(d: Date): string { return d.toISOString().slice(0, 10); }
function addDays(s: string, n: number): string {
  const d = parseDate(s); d.setUTCDate(d.getUTCDate() + n); return isoDate(d);
}
function daysApart(a: string, b: string): number {
  return Math.abs(parseDate(a).getTime() - parseDate(b).getTime()) / 86_400_000;
}

function statusLabel(s: string | null): string {
  return s === "atrisk" ? "out of range" : s === "borderline" ? "borderline" : "optimal";
}

function applyTemplate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

type Reading = TestResult & { report_date: string };

interface Candidate {
  bioId: string;
  event: LifeEvent;
  correlation: CorrelationKind;
  before: Reading | null;
  after: Reading | null;
  magnitude: number; // for per-category capping
}

// ── Engine ──────────────────────────────────────────────────────────────────

export function computeCorrelations(opts?: {
  events?: LifeEvent[];
  interventions?: InterventionView[];
}): CorrelationEntry[] {
  const profile = getUserProfile();
  const sex = profile?.sex ?? null;
  const age = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;

  const biomarkers = getBiomarkers();
  const bioMap = new Map(biomarkers.map(b => [b.id, b]));
  const catMap = new Map(getCategories().map(c => [c.id, c.name]));
  const templates = { ...CORRELATION_DEFAULT_TEMPLATES, ...(getActiveCorrelationTemplates() ?? {}) };

  const liveStatus = (bioId: string, r: Reading): string | null => {
    const range = resolveRanges(bioId, r.cycle_phase, r.report_date, sex, age);
    if (!range) return r.status;
    const bio = bioMap.get(bioId);
    return computeStatus(r.value, { ...range, qualitative_expected: bio?.qualitative_expected ?? null }, r.qualitative_result, r.value_operator);
  };

  const distinctIds = (getDb().prepare("SELECT DISTINCT biomarker_id FROM test_results").all() as { biomarker_id: string }[])
    .map(r => r.biomarker_id);
  const historyMap = new Map<string, Reading[]>(distinctIds.map(id => [id, getResultsForBiomarker(id) as Reading[]]));

  // C5: events come from the canonical union (condition/infection chapters +
  // ivf_cycles-derived IVF windows); interventions (medication/supplement/surgery)
  // from treatment_records. Both mapped to the life-event shape so the correlation
  // windows treat them identically.
  const interventionEvents: LifeEvent[] = (opts?.interventions ?? getActiveInterventions())
    .filter(i => i.start_date)
    .map(i => ({
      id: i.id, parent_id: null, label: i.label, start_date: i.start_date as string,
      end_date: i.end_date, kind: i.kind, dose: i.dose, notes: null, cycle_phase: null,
    }));
  const events: LifeEvent[] = [
    ...(opts?.events ?? getClinicalEvents()),
    ...interventionEvents,
  ];
  const candidates: Candidate[] = [];

  const pairWindow = (ev: typeof events[number]): [string, string] => {
    const extended = ev.kind === "fertility"
      || (ev.cycle_phase?.startsWith("Pregnancy") ?? false)
      || ev.cycle_phase === "IVF stim";
    return extended
      ? [addDays(ev.start_date, -90), addDays(ev.end_date ?? ev.start_date, 90)]
      : [addDays(ev.start_date, -180), addDays(ev.start_date, 180)];
  };

  for (const ev of events) {
    const [wStart, wEnd] = pairWindow(ev);
    for (const bioId of distinctIds) {
      const history = historyMap.get(bioId)!;
      const inWindow = history.filter(h => h.report_date >= wStart && h.report_date <= wEnd);
      if (inWindow.length === 0) continue;

      // "during" — illness/condition with an out-of-range reading inside the event span
      if (ev.kind === "illness" || ev.kind === "condition") {
        const inside = inWindow.find(h =>
          h.report_date >= ev.start_date &&
          (ev.end_date ? h.report_date <= ev.end_date : true) &&
          liveStatus(bioId, h) === "atrisk");
        if (inside) {
          candidates.push({ bioId, event: ev, before: null, after: inside, magnitude: 0.9,
            correlation: { kind: "during", overlap: true } });
        }
      }

      const before = [...inWindow].reverse().find(h => h.report_date < ev.start_date) ?? null;
      const after = inWindow.find(h => h.report_date >= ev.start_date) ?? null;
      if (!before || !after) continue;

      const sBefore = liveStatus(bioId, before);
      const sAfter = liveStatus(bioId, after);
      const pct = (after.value - before.value) / Math.abs(before.value);

      if (sBefore !== sAfter) {
        candidates.push({ bioId, event: ev, before, after, magnitude: 1.0,
          correlation: { kind: "tier-shift", from: sBefore ?? "unknown", to: sAfter ?? "unknown" } });
      } else if (Math.abs(pct) >= PCT_THRESHOLD) {
        candidates.push({ bioId, event: ev, before, after, magnitude: Math.abs(pct),
          correlation: { kind: "delta", pctChange: pct } });
      }
    }
  }

  // Cyclical — phase-dependent markers with ≥3 stable readings in one cycle phase.
  for (const bioId of distinctIds) {
    const bio = bioMap.get(bioId);
    if (!bio || bio.phase_dependent !== 1) continue;
    const byPhase = new Map<string, number[]>();
    for (const r of historyMap.get(bioId)!) {
      if (!r.cycle_phase) continue;
      const arr = byPhase.get(r.cycle_phase) ?? [];
      arr.push(r.value);
      byPhase.set(r.cycle_phase, arr);
    }
    for (const [phase, vals] of byPhase) {
      if (vals.length < 3) continue;
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      if (mean === 0) continue;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
      if (sd / Math.abs(mean) > CV_THRESHOLD) continue;
      candidates.push({
        bioId, before: null, after: null, magnitude: 0.5,
        event: { id: `cycle:${phase}`, parent_id: null, label: `${phase} phase`, start_date: "", end_date: null, kind: "cycle", dose: null, notes: null, cycle_phase: phase },
        correlation: { kind: "cyclical", phase, nObservations: vals.length },
      });
    }
  }

  // ── Competing-event attribution for before/after candidates ──
  // Group delta/tier-shift candidates sharing the same (bioId, after date). The owner is
  // the event whose start is closest to the after reading; others are mentioned in the copy.
  const pairCands = candidates.filter(c => c.before && c.after);
  const otherCands = candidates.filter(c => !c.before || !c.after);
  const groups = new Map<string, Candidate[]>();
  for (const c of pairCands) {
    const key = `${c.bioId}@${c.after!.report_date}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(c);
  }

  const entries: CorrelationEntry[] = [];
  const emit = (c: Candidate, competingLabels: string[]) => {
    const bio = bioMap.get(c.bioId)!;
    entries.push({
      biomarkerId: c.bioId,
      biomarkerName: bio.name,
      categoryId: bio.category_id,
      categoryName: catMap.get(bio.category_id) ?? bio.category_id,
      eventId: c.event.id,
      eventLabel: c.event.label,
      eventKind: c.event.kind,
      eventStart: c.event.start_date,
      eventEnd: c.event.end_date,
      correlation: c.correlation,
      beforeValue: c.before?.value ?? null,
      afterValue: c.after?.value ?? null,
      observation: renderObservation(c, bio.name, templates, statusLabel) +
        (competingLabels.length ? ` Also around ${competingLabels.join(", ")}.` : ""),
    });
  };

  for (const group of groups.values()) {
    if (group.length === 1) { emit(group[0], []); continue; }
    const owner = group.reduce((best, c) =>
      daysApart(c.event.start_date, c.after!.report_date) < daysApart(best.event.start_date, best.after!.report_date) ? c : best);
    const others = group.filter(c => c !== owner).map(c => c.event.label);
    emit(owner, others);
  }
  for (const c of otherCands) emit(c, []);

  // ── Cap top-N per category by magnitude ──
  const byCat = new Map<string, CorrelationEntry[]>();
  for (const e of entries) {
    (byCat.get(e.categoryId) ?? byCat.set(e.categoryId, []).get(e.categoryId)!).push(e);
  }
  const capped: CorrelationEntry[] = [];
  const magOf = (e: CorrelationEntry) =>
    e.correlation.kind === "delta" ? Math.abs(e.correlation.pctChange)
    : e.correlation.kind === "tier-shift" ? 1.0
    : e.correlation.kind === "during" ? 0.9 : 0.5;
  for (const list of byCat.values()) {
    list.sort((a, b) => magOf(b) - magOf(a));
    capped.push(...list.slice(0, PER_CATEGORY_CAP));
  }
  return capped;
}

function renderObservation(
  c: Candidate,
  bioName: string,
  templates: Record<string, string>,
  statusLbl: (s: string | null) => string,
): string {
  const k = c.correlation;
  switch (k.kind) {
    case "delta": {
      const up = k.pctChange > 0;
      return applyTemplate(templates.delta, {
        biomarker: bioName,
        changeVerb: up ? "rose" : "fell",
        pctLabel: `${Math.round(Math.abs(k.pctChange) * 100)}%`,
        before: c.before!.value,
        after: c.after!.value,
        eventLabel: c.event.label,
        eventDate: c.event.start_date,
      });
    }
    case "tier-shift":
      return applyTemplate(templates["tier-shift"], {
        biomarker: bioName,
        fromLabel: statusLbl(k.from),
        toLabel: statusLbl(k.to),
        eventLabel: c.event.label,
        eventDate: c.event.start_date,
      });
    case "during":
      return applyTemplate(templates.during, { biomarker: bioName, eventLabel: c.event.label });
    case "cyclical":
      return applyTemplate(templates.cyclical, { biomarker: bioName, n: k.nObservations, phase: k.phase });
  }
}
