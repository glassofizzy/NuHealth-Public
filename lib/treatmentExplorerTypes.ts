// Client-safe: no DB imports. Types + the pure report coercer for the Treatment
// Explorer (pre-start "what to watch out for" check). Mirrors the discovery
// pattern: schema-validated LLM output still passes through a tolerant coercer
// that clamps enums, caps lengths, and drops malformed/ungrounded items.

export const EXPLORATION_STATUSES = ["explored", "archived", "converted"] as const;
export type ExplorationStatus = typeof EXPLORATION_STATUSES[number];

export const EXPLORATION_RUN_STATUSES = ["running", "complete", "error"] as const;
export type ExplorationRunStatus = typeof EXPLORATION_RUN_STATUSES[number];

export type ExplorationNarrativeError = "gemini_auth" | "parse" | "provider";

/** The candidate treatment as submitted — never a treatment_records row. */
export interface ProposedTreatment {
  type: string;
  name: string;
  class?: string | null;
  brand?: string | null;
  product_url?: string | null;
  dose?: string | null;
  schedule?: string | null;
  indication?: string | null;
}

// ── Deterministic pass result (instant — reviewed rules + library data) ──────

import type { InteractionFlag } from "./interactionTypes";

export interface ExplorerLibraryAlternative { name: string; type: string; for_condition: string | null; evidence: string; note: string | null; }

export interface ExplorerLibraryProfile {
  kind: "supplement" | "catalog" | "drug" | "procedure";
  compound: string | null;
  rda_display: string | null;
  ul_display: string | null;
  ul_mg: number | null;
  absorption_window_mg: number | null;
  forms: { form: string; elemental_pct: number | null; recommended: boolean; absorption_note: string }[];
  form_recommendation: string | null;
  use_cases: { label: string; evidence: string }[];
  intake_guidance: { rule: string; reason: string }[];
  matchedDosing: { baseline: string | null; situational: string[]; protocol: string[] } | null;
  sideEffects: string[];
  interactions: string[];
  /** Plain-language overview (procedure/therapy) — null for drug/supplement. */
  overview?: string | null;
  /** Generic labelled bullet sections (drug dosing/monitoring; procedure prep/recovery/risks). */
  sections?: { label: string; items: string[] }[];
  /** Well-evidenced alternatives for the condition (drug + procedure libraries). */
  alternatives?: ExplorerLibraryAlternative[];
  /** true when the enrichment is fresh (reviewed=0) — "not yet curator-reviewed". */
  preliminary: boolean;
}

export interface ExplorerContra { condition: string; note: string; severity: string; preliminary: boolean; }

/** A synergy ("helps with") or antagonist ("competes with") relation; when the
 *  counterpart matches one of the user's ACTIVE treatments its label is set. */
export interface ExplorerRelation { compound: string; note: string; activeMatch: string | null; }

export interface ExplorerStaleness { biomarkerId: string; name: string; reportDate: string; freshness: string; note: string; }

export interface DeterministicExploration {
  flags: InteractionFlag[];
  dosageAlert: { level: string; reason: string } | null;
  contraindications: ExplorerContra[];
  libraryProfile: ExplorerLibraryProfile | null;
  helpsWith: ExplorerRelation[];
  competesWith: ExplorerRelation[];
  staleness: ExplorerStaleness[];
  catalogMatched: boolean;
}

// ── Full exploration row as the API returns it (client-safe view type) ───────

export interface ExplorationView {
  id: string;
  created_at: string;
  updated_at: string;
  status: ExplorationStatus;
  run_status: ExplorationRunStatus;
  proposed: ProposedTreatment;
  catalog_id: string | null;
  deterministic: DeterministicExploration | null;
  narrative: ExplorerReport | null;
  narrative_error: string | null;
  generation_id: string | null;
  converted_record_id: string | null;
}

// ── Report shape (research draft AND evaluator final share it) ───────────────

export type ExplorerConfidence = "high" | "moderate" | "low";
export type ExplorerSeverity = "warning" | "caution" | "info";

export interface ExplorerSource { title: string; publisher: string; url: string; }

export interface ExplorerWatchOut {
  title: string;
  detail: string;
  severity: ExplorerSeverity;
  confidence: ExplorerConfidence;
  sources: ExplorerSource[];
  relatesTo: { type: string; id: string; label: string }[];
}

/** Emitted ONLY when a reliable authority supports the protocol at high
 *  confidence — "commonly used protocol, confirm with your doctor" framing. */
export interface ExplorerRecommendedDose {
  protocol: string;
  dose_range: string;
  source: string;
  confidence: ExplorerConfidence;
}

export type ExplorerRecheckWhen = "baseline" | "recheck_4_6_weeks" | "recheck_3_months" | "if_symptomatic";

export interface ExplorerBiomarkerWatch {
  biomarkerId: string;               // an id from the user's data, or "untested:<slug>"
  name: string;
  currentValue: string | null;       // null for untested markers
  currentStatus: string | null;
  why: string;
  when: ExplorerRecheckWhen;
  sources: ExplorerSource[];
}

export interface ExplorerSymptomWatch {
  symptom: string;
  why: string;
  urgency: "routine" | "prompt" | "urgent";
}

export interface ExplorerInteraction {
  with: string;
  note: string;
  severity: ExplorerSeverity;
  confidence: ExplorerConfidence;
  sources: ExplorerSource[];
}

export interface ExplorerAlternative {
  name: string;
  type: "medication" | "supplement" | "procedure" | "lifestyle";
  why: string;
  evidence: "consensus" | "mixed" | "inconclusive";
  sources: ExplorerSource[];
}

export interface ExplorerReport {
  summary: string;
  watchOuts: ExplorerWatchOut[];
  recommendedDose: ExplorerRecommendedDose | null;
  biomarkersToWatch: ExplorerBiomarkerWatch[];
  symptomWatchList: ExplorerSymptomWatch[];
  interactionsWithCurrent: ExplorerInteraction[];
  alternatives: ExplorerAlternative[];
  questionsForDoctor: string[];
}

// ── Coercer ──────────────────────────────────────────────────────────────────

const CAPS = { watchOuts: 6, biomarkers: 6, symptoms: 6, interactions: 6, alternatives: 4, questions: 5, sources: 3, relatesTo: 4 };

function inSet<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(String(v)) ? (v as T) : fallback;
}

function s(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function sOrNull(v: unknown, max: number): string | null {
  const t = s(v, max);
  return t ? t : null;
}

/** Sources must carry a plausible http(s) URL — anything else is dropped. */
function coerceSources(v: unknown): ExplorerSource[] {
  if (!Array.isArray(v)) return [];
  const out: ExplorerSource[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const url = s(o.url, 500);
    if (!/^https?:\/\/\S+\.\S+/.test(url)) continue;
    const title = s(o.title, 200);
    if (!title) continue;
    out.push({ title, publisher: s(o.publisher, 100), url });
    if (out.length >= CAPS.sources) break;
  }
  return out;
}

/**
 * Validate + clamp an explorer report (from either stage). Returns null when the
 * payload is structurally unusable (non-object / empty summary).
 *  - Substantive claims (watchOuts, interactionsWithCurrent, alternatives,
 *    recommendedDose) REQUIRE ≥1 valid authoritative source — ungrounded items drop.
 *  - biomarkersToWatch ids must exist in `validBiomarkerIds` or be "untested:*".
 *  - alternatives are forced empty when the proposal had no indication.
 *  - recommendedDose survives only at high confidence with a named source.
 */
export function coerceExplorerReport(
  parsed: unknown,
  opts: { validBiomarkerIds: Set<string>; hasIndication: boolean },
): ExplorerReport | null {
  if (!parsed || typeof parsed !== "object") return null;
  const o = parsed as Record<string, unknown>;
  const summary = s(o.summary, 600);
  if (!summary) return null;

  const watchOuts: ExplorerWatchOut[] = [];
  for (const raw of Array.isArray(o.watchOuts) ? o.watchOuts : []) {
    if (!raw || typeof raw !== "object") continue;
    const w = raw as Record<string, unknown>;
    const title = s(w.title, 100);
    const detail = s(w.detail, 500);
    const sources = coerceSources(w.sources);
    if (!title || !detail || sources.length === 0) continue;
    const relatesTo: ExplorerWatchOut["relatesTo"] = [];
    for (const r of Array.isArray(w.relatesTo) ? w.relatesTo : []) {
      if (!r || typeof r !== "object") continue;
      const e = r as Record<string, unknown>;
      const id = s(e.id, 120);
      if (!id) continue;
      relatesTo.push({ type: s(e.type, 40), id, label: s(e.label, 120) });
      if (relatesTo.length >= CAPS.relatesTo) break;
    }
    watchOuts.push({
      title, detail,
      severity: inSet(w.severity, ["warning", "caution", "info"], "info"),
      confidence: inSet(w.confidence, ["high", "moderate", "low"], "low"),
      sources, relatesTo,
    });
    if (watchOuts.length >= CAPS.watchOuts) break;
  }

  let recommendedDose: ExplorerRecommendedDose | null = null;
  if (o.recommendedDose && typeof o.recommendedDose === "object") {
    const d = o.recommendedDose as Record<string, unknown>;
    const protocol = s(d.protocol, 300);
    const dose_range = s(d.dose_range, 100);
    const source = s(d.source, 300);
    const confidence = inSet(d.confidence, ["high", "moderate", "low"], "low");
    // The user-locked rule: a dose statement only from a reliable authority at
    // high confidence — anything weaker is dropped, never downgraded to prose.
    if (protocol && dose_range && source && confidence === "high") {
      recommendedDose = { protocol, dose_range, source, confidence };
    }
  }

  const biomarkersToWatch: ExplorerBiomarkerWatch[] = [];
  for (const raw of Array.isArray(o.biomarkersToWatch) ? o.biomarkersToWatch : []) {
    if (!raw || typeof raw !== "object") continue;
    const b = raw as Record<string, unknown>;
    const biomarkerId = s(b.biomarkerId, 120);
    const name = s(b.name, 120);
    const why = s(b.why, 300);
    if (!biomarkerId || !name || !why) continue;
    if (!opts.validBiomarkerIds.has(biomarkerId) && !biomarkerId.startsWith("untested:")) continue;
    biomarkersToWatch.push({
      biomarkerId, name,
      currentValue: sOrNull(b.currentValue, 60),
      currentStatus: sOrNull(b.currentStatus, 30),
      why,
      when: inSet(b.when, ["baseline", "recheck_4_6_weeks", "recheck_3_months", "if_symptomatic"], "baseline"),
      sources: coerceSources(b.sources),
    });
    if (biomarkersToWatch.length >= CAPS.biomarkers) break;
  }

  const symptomWatchList: ExplorerSymptomWatch[] = [];
  for (const raw of Array.isArray(o.symptomWatchList) ? o.symptomWatchList : []) {
    if (!raw || typeof raw !== "object") continue;
    const w = raw as Record<string, unknown>;
    const symptom = s(w.symptom, 100);
    const why = s(w.why, 250);
    if (!symptom || !why) continue;
    symptomWatchList.push({ symptom, why, urgency: inSet(w.urgency, ["routine", "prompt", "urgent"], "routine") });
    if (symptomWatchList.length >= CAPS.symptoms) break;
  }

  const interactionsWithCurrent: ExplorerInteraction[] = [];
  for (const raw of Array.isArray(o.interactionsWithCurrent) ? o.interactionsWithCurrent : []) {
    if (!raw || typeof raw !== "object") continue;
    const w = raw as Record<string, unknown>;
    const withLabel = s(w.with, 120);
    const note = s(w.note, 400);
    const sources = coerceSources(w.sources);
    if (!withLabel || !note || sources.length === 0) continue;
    interactionsWithCurrent.push({
      with: withLabel, note,
      severity: inSet(w.severity, ["warning", "caution", "info"], "info"),
      confidence: inSet(w.confidence, ["high", "moderate", "low"], "low"),
      sources,
    });
    if (interactionsWithCurrent.length >= CAPS.interactions) break;
  }

  const alternatives: ExplorerAlternative[] = [];
  if (opts.hasIndication) {
    for (const raw of Array.isArray(o.alternatives) ? o.alternatives : []) {
      if (!raw || typeof raw !== "object") continue;
      const a = raw as Record<string, unknown>;
      const name = s(a.name, 120);
      const why = s(a.why, 400);
      const sources = coerceSources(a.sources);
      if (!name || !why || sources.length === 0) continue;
      alternatives.push({
        name, why,
        type: inSet(a.type, ["medication", "supplement", "procedure", "lifestyle"], "lifestyle"),
        evidence: inSet(a.evidence, ["consensus", "mixed", "inconclusive"], "inconclusive"),
        sources,
      });
      if (alternatives.length >= CAPS.alternatives) break;
    }
  }

  const questionsForDoctor = (Array.isArray(o.questionsForDoctor) ? o.questionsForDoctor : [])
    .filter((q): q is string => typeof q === "string" && q.trim().length > 0)
    .map(q => q.trim().slice(0, 300))
    .slice(0, CAPS.questions);

  return { summary, watchOuts, recommendedDose, biomarkersToWatch, symptomWatchList, interactionsWithCurrent, alternatives, questionsForDoctor };
}
