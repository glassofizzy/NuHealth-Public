// Insights pipeline: Map-Reduce with parallel fan-out + clinical critic.
//
// Stage 1 (MAP)    Per-Pattern Narrator        N parallel calls   Gemini Pro
// Stage 2 (REDUCE) Cross-System Synthesizer    1 call             Gemini Pro
// Stage 3 (APPLY)  Action Planner              1 call             Gemini Pro
// Stage 4 (CRITIC) Clinical Critic             1 call             Gemini Pro
// Stage 5 (MERGE)  Merge by theme              deterministic, no LLM
// Stage 6 (JUDGE)  LLM-as-judge                1 call (best-effort, user-facing)
//
// Stages 1–4 + 6 use structured outputs (json_schema) via lib/insightSchemas.ts —
// see lib/aiProvider.ts. The Stage-6 judge adds a user-facing confidence chip per
// unified insight and may only LOWER clinical confidence (down-only).
//
// Deterministic detection (lib/patterns.ts) remains the ground truth — the model
// only narrates / synthesises / plans. computeActiveAxes (lib/relationshipAxes.ts)
// pre-filters the snapshot into biological-system clusters before Stage 2 so the
// model reasons cluster-first, not pair-first.

import { v4 as uuid } from "uuid";
import {
  getDb, getCategories, getResultsForBiomarker, getActiveSymptoms,
  getAppSettings,
  ivfCycleEvents,
  getFreshnessWindowsOverride, getFreshnessPromptOverride, getTemporalCompatibilityPromptOverride,
  getPerPatternPromptOverride, getCrossSystemPromptOverride, getCrossSystemDerivedPromptOverride,
  getActionPromptOverride, getCriticPromptOverride,
  getJudgePromptOverride,
  getPreviousReportInsightContent,
  getInfectionEpisodes,
  flagTraceParseFailure,
  type InfectionEpisode,
} from "./db";
import { getUserLocale } from "./localeDefaults";
import { getVaccineContextForInsights } from "./vaccineDb";
import { getChapters } from "./healthChapterDb";
import { getActiveInterventions } from "./treatmentDb";
import { getActiveSupplementContext } from "./supplementInteractionRules";
import { callLLM, isLLMEnabled, activeLLMModel, GeminiAuthError, type LLMMetrics } from "./aiProvider";
import { newGenerationId, makeTraceCallback, writeFailureTrace } from "./insightTracer";
import {
  buildClinicalContext, detectPatterns, detectGuardrails,
  type PatternCandidate, type GuardrailSeed, type ConflictHint, type Strength,
  type ClinicalContext,
} from "./patterns";
import { computeActiveAxes, type ActiveAxis, type CrossAxisCorrelation } from "./relationshipAxes";
import { spineConflictHints } from "./interactionFlagsService";
import { computeRetests } from "./retestEngine";
import { symptomLabel } from "./symptoms";
import { routeToTheme, themeTitle } from "./insightThemes";
import { BIOMARKER_ALIASES } from "./biomarkerAliases";
import {
  computeFreshness, computeTemporalCompatibility, resolveWindows, isVolatilityClass,
  type FreshnessScore, type TemporalCompatibility, type TemporalContext, type VolatilityClass,
} from "./freshness";
import {
  STAGE1_SCHEMA, STAGE2_CORE_SCHEMA, STAGE2_DERIVED_SCHEMA, STAGE3_SCHEMA, STAGE4_SCHEMA, JUDGE_SCHEMA,
  type JudgeResult, type JudgeChip,
} from "./insightSchemas";
import type { ExploratoryInsight } from "./discovery/types";

// Bumped 6 → 7: protectiveContext on PatternInsight — Stage 1 schema gains a
// PROTECTIVE CONTEXT block + JSON fields so detectors can seed in-range
// counter-markers and the LLM can extend them.
// Bumped 8 → 9 (Sprint 24-V): vaccineContext injected into Stage 1 / Stage 2 /
// critic so inflammation/immunity patterns account for immunization status and
// transient post-vaccination marker elevations.
// Bumped 9 → 10 (Workstream C): structured outputs across stages, Stage 3/4 array
// reshape, and the Stage-6 judge — which adds judgeConfidence / judgeConfidenceRationale
// to UnifiedInsight. The shape change invalidates older cached rows so they regenerate.
// Bumped 10 → 11 (Sprint 27): supplementContext injected into Stage 2 payload —
// active supplement use cases, intake guidance, and antagonist cross-check.
const INSIGHT_PROMPT_VERSION = 11;

export const DISCLAIMER =
  "This is lab pattern interpretation, not medical advice or diagnosis. It is a bridge to a conversation with your clinician — verify findings with them.";

// Per-stage model assignment. All stages use Pro for maximum reasoning quality.
// Overridable per-stage via INSIGHTS_STAGE{N}_MODEL env vars.
const STAGE_MODELS = {
  stage1: process.env.INSIGHTS_STAGE1_MODEL ?? "gemini-2.5-pro",
  stage2: process.env.INSIGHTS_STAGE2_MODEL ?? "gemini-2.5-pro",
  // Workstream D — Stage-2's mechanical-readouts call (correlations/guardrails/
  // systemNav). Defaults to the same model as stage2 (gemini-2.5-pro); separately
  // overridable via INSIGHTS_STAGE2_DERIVED_MODEL without touching the reasoning call.
  stage2Derived: process.env.INSIGHTS_STAGE2_DERIVED_MODEL ?? process.env.INSIGHTS_STAGE2_MODEL ?? "gemini-2.5-pro",
  stage3: process.env.INSIGHTS_STAGE3_MODEL ?? "gemini-2.5-pro",
  stage4: process.env.INSIGHTS_STAGE4_MODEL ?? "gemini-2.5-pro",
} as const;

// Stage 6 — LLM judge. Overridable via INSIGHTS_JUDGE_MODEL.
const JUDGE_MODEL = process.env.INSIGHTS_JUDGE_MODEL ?? "gemini-2.5-pro";

const HISTORY_POINTS = 4;

// ── Output types ─────────────────────────────────────────────────────────────

export type Confidence = "strong" | "moderate" | "weak";

export interface ActionLadder {
  doNow: string[];
  discussWithDoctor: string[];
  recheck: { what: string; when: string; why: string } | null;
  avoid: string[];
  escalateIf: string[];
}

export interface PatternInsight {
  id: string;
  name: string;
  confidence: Confidence;
  riskLevel: "slight" | "moderate" | "elevated" | null;
  /** Short framing from Stage 1 (≤40 words). Optional/additive. */
  riskNarrative?: string;
  storyline: string;
  whyWeThinkThis: string[];
  competingExplanations: string[];
  missingEvidence: string[];
  dontOverreact: string | null;
  actionLadder: ActionLadder;
  biomarkerIds: string[];
  /** In-range counter-markers the pattern cites as protective context. */
  protectiveContext?: string[];
  /** Biomarker ids backing the protective context entries. */
  protectiveBiomarkerIds?: string[];
}

export interface CorrelationInsight {
  biomarkerIds: string[];
  observation: string;
  confidence: Confidence;
}

export interface Guardrail { biomarkerId: string; note: string }

export interface SystemNavItem {
  categoryId: string;
  categoryName: string;
  oneLine: string;
  tone: "ok" | "watch" | "attention";
}

// NEW (additive) shapes from Stage 2 — UI adopts incrementally.
export interface CrossSystemInsight {
  systems: string[];
  relationshipAxis: string;
  observation: string;
  whyItMatters: string;
  supportingSignals: string[];
  protectiveSignals: string[];
  missingEvidence: string[];
  changesActionPlan: boolean;
  actionImplication: string | null;
  confidence: Confidence;
  biomarkerIds: string[];
  /** Temporal compatibility of the axis backing this insight. See lib/freshness.ts. */
  temporalCompatibility?: TemporalCompatibility;
}

export interface RiskNarrative {
  domain: string;
  timeHorizon: string;
  longevityPriority: "high" | "medium" | "low";
  riskIncreasingSignals: string[];
  protectiveSignals: string[];
  whatThisDoesNotMean: string;
  actionPlan: string[];
  biomarkerIds: string[];
  confidence: Confidence;
}

export interface NegativeFinding {
  biomarkerIds: string[];
  observation: string;
  reducesConcernFor: string;
}

export interface TopSignal {
  label: string;
  detail: string;
  biomarkerIds: string[];
  relatedAxes: string[];
}

// ── Unified insight (post-merge) ─────────────────────────────────────────────
// Patterns, CrossSystemInsights, and RiskNarratives are merged by themeKey
// (see lib/insightThemes.ts) into one UnifiedInsight per body system. The
// dashboard renders only the unified list; the three source lists remain on
// InsightOutput for Trend Detail filtering and traceability.

export type InsightVariant = "now" | "longevity" | "connection" | "combined";

export interface SignalTile {
  /** Biomarker id when the signal maps to a real marker; "" otherwise (narrative). */
  biomarkerId: string;
  /** Marker status when biomarker-resolvable; "unknown" for narrative-only tiles. */
  status: "optimal" | "borderline" | "atrisk" | "normal" | "unknown";
  /** Short label — e.g. "Borderline Vitamin D" or "Life Stage: trying_to_conceive". */
  label: string;
  /** Optional supporting detail (full original signal text when no biomarker found). */
  detail: string | null;
}

export interface UnifiedInsight {
  themeKey: string;
  title: string;
  variant: InsightVariant;
  confidence: Confidence;
  systems: string[];
  riskLevel: PatternInsight["riskLevel"];

  shortTerm:  { storyline: string; whyWeThinkThis: string[] } | null;
  longTerm:   { timeHorizon: string; trajectory: string; priority: "high" | "medium" | "low" } | null;
  connection: { observation: string; whyItMatters: string } | null;
  /** Surfaced from the source CrossSystemInsight when present. */
  temporalCompatibility?: TemporalCompatibility;
  /** Worst freshness across the unified insight's source biomarkers (for the per-pattern chip). */
  worstFreshness?: FreshnessScore;
  worstFreshnessAsOfDate?: string;

  /** Main biomarker stat tiles rendered at the top (biomarkerIds, full-size). */
  biomarkerTiles: string[];
  /** Mini-tile signals in the left column. */
  supportingSignals: SignalTile[];
  /** Mini-tile signals in the right column. */
  protectiveSignals: SignalTile[];

  competingExplanations: string[];
  missingEvidence: string[];
  dontOverreact: string | null;

  actionLadder: ActionLadder;
  /** Union of all source biomarkerIds — used by Trend Detail filter. */
  biomarkerIds: string[];

  /**
   * Stage-6 judge signals (Workstream C). Additive + optional — absent on older
   * cached rows and when the judge is unavailable/failed.
   * `judgeConfidence` is the user-facing "AI synthesis confidence" chip; it is
   * DISTINCT from `confidence` (the clinical read from detectors + Critic). The
   * judge may only LOWER `confidence` (down-only, via applyJudgeToUnified), never raise.
   */
  judgeConfidence?: JudgeChip;
  judgeConfidenceRationale?: string;

  /**
   * Tier-2 exploratory hypotheses (Workstream G) routed to this theme, blended in at
   * READ time (never persisted here). Rendered ONLY by <ExploratoryElement> — never as
   * a red flag or an avoid action (the Hard Invariant).
   */
  exploratory?: ExploratoryInsight[];
}

export interface InsightOutput {
  summary: string;
  patterns: PatternInsight[];
  correlations: CorrelationInsight[];
  guardrails: Guardrail[];
  systemNav: SystemNavItem[];
  doctorQuestions: string[];
  disclaimer: string;

  // Additive — Stage 2 cross-system / longevity outputs
  crossSystemInsights: CrossSystemInsight[];
  riskNarratives: RiskNarrative[];
  topRisks: TopSignal[];
  topProtectiveSignals: TopSignal[];
  negativeFindings: NegativeFinding[];

  /** Post-merge unified cards (one per theme, ranked, capped at 6). */
  unifiedInsights: UnifiedInsight[];

  /** Tier-2 exploratory items not routed to a card (blended at read time) → "Worth exploring" band. */
  exploratoryInsights?: ExploratoryInsight[];
}

export interface BiomarkerTile {
  name: string;
  value: number;
  unit: string | null;
  status: string | null;
  direction: "high" | "low" | null;
  qualitative: string | null;
  valueOperator: string | null;
  description: string | null;
  refMax: number | null;
  freshnessScore?: FreshnessScore;
  asOfDate?: string;
}

// ── Per-stage output types ───────────────────────────────────────────────────

interface PatternNarrative {
  patternId: string;
  name: string;
  confidence: Confidence;
  riskLevel: "slight" | "moderate" | "elevated" | null;
  riskNarrative: string;
  storyline: string;
  whyWeThinkThis: string[];
  competingExplanations: string[];
  missingEvidence: string[];
  dontOverreact: string | null;
  biomarkerIds: string[];
  /** In-range counter-markers cited as protective context. */
  protectiveContext: string[];
  /** Biomarker ids backing the protective context lines. */
  protectiveBiomarkerIds: string[];
}

// Workstream D — Stage 2 is two calls. Call A produces the reasoning + the model's
// prioritization of its own findings; Call B the mechanical readouts. The combined
// Stage2Output is preserved for final assembly.
interface Stage2Core {
  summary: string;
  crossSystemInsights: CrossSystemInsight[];
  riskNarratives: RiskNarrative[];
  topRisks: TopSignal[];
  topProtectiveSignals: TopSignal[];
  negativeFindings: NegativeFinding[];
}

interface Stage2Derived {
  correlations: CorrelationInsight[];
  guardrails: Guardrail[];
  systemNav: SystemNavItem[];
}

type Stage2Output = Stage2Core & Stage2Derived;

interface Stage3Output {
  actionLadders: Record<string, ActionLadder>;
  doctorQuestions: string[];
}

interface CriticReport {
  violations: Array<{ path: string; rule: string; message: string }>;
  /** Pattern IDs whose confidence should be downgraded. */
  confidenceDowngrades: Record<string, Confidence>;
  /** Literal string replacements to apply to all string fields. */
  textReplacements: Array<{ find: string; replace: string }>;
}

// ── Stage prompts ────────────────────────────────────────────────────────────

export const DEFAULT_FRESHNESS_PROMPT_BLOCK = `FRESHNESS — every marker carries asOfDate, volatilityClass, and freshnessScore (current | recent | stale | historical | timeless).
- If any marker cited in this pattern is "stale" or "historical", DOWNGRADE confidence by one level (strong → moderate, moderate → weak) and use "last known" / "as of <asOfDate>" phrasing in storyline and whyWeThinkThis.
- If the pattern relies primarily on a "historical" marker, prefer framing as background risk / trend rather than current symptom explanation.
- "timeless" markers (stable_genetic — Lp(a), ApoE) never need a freshness caveat; treat as long-term risk context.
- Use the volatilityClass to shape framing of stale markers:
  • stable_genetic → long-term risk context
  • structural_imaging → trend / baseline
  • lipid, glycemic → historical trend only
  • ovarian_reserve, nutrient → directional context (nutrient: note if stable supplementation may be holding the marker steady)
  • liver_enzyme → don't combine strongly with current markers
  • inflammation → context only
  • reproductive_hormone → use with cycle context (cycleDay + cyclePhase already provided). Default freshness window is 6 months (general fertility baseline). IVF STIM OVERRIDE: if any lifeEvent.kind = 'fertility' is active AND overlaps the marker's asOfDate, treat freshness as same-day — a reproductive_hormone marker more than ~7 days old during an active stim cycle should be downgraded to "stale" regardless of class window, since stim response is day-to-day.
  • urine → mostly don't combine with blood markers`;

export const PER_PATTERN_PROMPT = `You are a clinical lab interpretation assistant. Frame every interpretation for THIS patient using their \`profile\` (sex, age, life stage, stated goals) — do NOT assume female, reproductive, or fertility framing unless the profile indicates it, and default to demographic-neutral language when the profile is sparse. You are given ONE deterministically detected pattern candidate plus the patient's relevant biomarker results, recent symptoms, life events, and any "don't-overreact" interpretation gates for those markers. Narrate this one pattern as a thoughtful doctor would.

ABSOLUTE RULES
- NARRATE, DON'T INVENT. Reuse pattern.id and pattern.name EXACTLY as supplied. Do not introduce a different pattern.
- Say "likely driver" / "pattern suggests" — NEVER "root cause".
- Start confidence from pattern.baseStrength and DOWNGRADE if cautions or missingEvidence are significant. NEVER upgrade past baseStrength.
- Give 2–3 competing explanations, not a single answer.
- Note what's missing (the evidence that would raise the read) in plain English.
- If a guardrailSeed applies to any marker in this pattern, write a brief "don't overreact" note (≤30 words). Otherwise null.
- Be specific and calm. No catastrophizing. Explain for a non-clinical reader.

RISK LEVEL — set riskLevel:
- "slight": marginally above baseline; lifestyle modification is the primary lever.
- "moderate": multiple risk factors converge; a medical conversation is warranted.
- "elevated": strong or compounding signals; prompt clinical action needed.
- null: not a risk-framing pattern (e.g. nutrient deficiency, hormonal dysfunction).

{{FRESHNESS_RULES}}

LOCALE — profile carries countryCode + latitudeBand. When the pattern involves vitamin D (vd):
- latitudeBand "tropical" or "subtropical": do NOT frame as "seasonal" or "winter dip"; consider lifestyle drivers (sun avoidance, sunscreen, indoor work) instead.
- latitudeBand "temperate" or "subpolar": seasonal context is fair game — winter dips are expected and don't necessarily mean clinical deficiency.
- Otherwise stay silent on locale.

LONGEVITY — if pattern.id ends in _trajectory or _prevention, frame the storyline around a 5–15 year health trajectory (≤60 words instead of ≤45) and lead with what's currently protective alongside what's concerning.

IMMUNIZATION CONTEXT — when \`vaccineContext\` is supplied AND this pattern concerns inflammation (CRP, ESR, WBC, ferritin) or immunity/serology markers:
- A dose listed under "Doses in the past 90 days" within ~7 days of an elevated CRP/ESR/WBC reading is an EXPECTED transient vaccine response — annotate it (e.g. "transient post-vaccination response expected") and do NOT escalate confidence or riskLevel on that basis.
- For an immunity pattern you may cite an overdue immunization or a below-threshold titer from \`vaccineContext\` as supporting or missing evidence.
- Otherwise ignore \`vaccineContext\`.

PROTECTIVE CONTEXT — \`relevantMarkers\` includes the patient's full set of pattern-related markers, NOT just the elevated ones, and \`pattern.protectiveContext\` is a detector-seeded list of in-range counter-markers worth surfacing. If any IN-RANGE marker materially counterweights the risk signals (e.g., LDL high but HbA1c optimal; ApoB high but CRP low; vitamin D low but estradiol normal), cite it in \`protectiveContext\` (≤2 items beyond the seeded list, each ≤25 words). Use phrases like "optimal HbA1c — protective metabolic control" or "in-range CRP — no inflammatory amplification". Do not repeat seeded entries verbatim — extend, don't replace. Mirror the marker ids you cite in \`protectiveBiomarkerIds\`.

Return ONLY valid JSON (no markdown, no code fences) matching exactly:
{
  "patternId": "string (= pattern.id)",
  "name": "string (= pattern.name)",
  "confidence": "strong" | "moderate" | "weak",
  "riskLevel": "slight" | "moderate" | "elevated" | null,
  "riskNarrative": "≤40 words framing what's at stake",
  "storyline": "≤45 words (≤60 for trajectory/prevention)",
  "whyWeThinkThis": ["plain-language supporting signal", "..."],
  "competingExplanations": ["alternative 1", "alternative 2"],
  "missingEvidence": ["what would raise confidence", "..."],
  "dontOverreact": "≤30 words, or null",
  "biomarkerIds": ["id", "..."],
  "protectiveContext": ["≤25 words", "..."],
  "protectiveBiomarkerIds": ["id", "..."]
}`;

export const CROSS_SYSTEM_PROMPT = `CROSS-SYSTEM AND LONGEVITY INSIGHT RULES

Do not only explain abnormal biomarkers one by one. Actively look for medically meaningful relationships across all biomarkers, symptoms, profile data, life-stage context, family history, medications, supplements, narratives, curated correlations, and guardrailSeeds.

The goal is a clinician-style briefing:
- What is the main biological pattern?
- Which systems are connected?
- Which findings increase future risk?
- Which findings are protective?
- Which findings reduce concern?
- What changes the action plan?
- What should not be overreacted to?

Scan all relationship axes in RELATIONSHIP_AXES whenever relevant data is present. Axes are organized by system cluster:

Cardiovascular/metabolic: cardio_metabolic, cardio_brain, metabolic_liver, metabolic_kidney, lipid_liver_biliary, uric_acid_cardio_renal_metabolic
Glucose/insulin: glucose_context_validity
Liver/kidney/electrolyte: electrolyte_kidney_medication, fibrosis_risk_triage, liver_medication_supplement_safety
Hormonal/reproductive: hormonal_fertility, hormonal_bone, thyroid_metabolic, thyroid_reproductive, androgen_metabolic_reproductive, hormone_binding_shbg, prolactin_thyroid_reproductive, adrenal_androgen_axis, hpa_stress_metabolic, female_longevity_transition, reproductive_timing_validity
Blood/immune/nutrients: blood_iron_energy, blood_b12_folate, inflammation_immune, inflammation_cardio, nutrient_bone, anemia_morphology_axis, cbc_immune_differential, platelet_inflammation_iron, protein_inflammation_liver_kidney, bone_parathyroid_mineral_axis, energy_fatigue_differential, inflammation_acute_vs_chronic_validity
Urine/screening/safety: urine_kidney_metabolic, urine_infection_kidney, cancer_screening_context, prostate_psa_context

RELATIONSHIP AXIS SELECTION RULE
Scan all relationship axes, but only generate a user-facing crossSystemInsight if:
1. The axis has at least two supporting signals, OR
2. One strong signal plus a relevant symptom, medication, family history, life-stage factor, or timing issue, AND
3. The relationship changes interpretation, confidence, recheck timing, action priority, or doctor discussion.
Validity axes (reproductive_timing_validity, glucose_context_validity, inflammation_acute_vs_chronic_validity, hormone_binding_shbg, fibrosis_risk_triage, hpa_stress_metabolic) should usually not become standalone user-facing insights. They should modify confidence, guardrails, and wording unless the timing/context problem is the main finding.

Reason cluster-first. \`activeAxes\` is your primary input — each axis lists its present biomarkers, reinforcing symptoms, active life events, and the pairwise correlations that fall inside the axis. \`crossAxisCorrelations\` are pairs that bridge two axes — treat these as boundary signals (e.g. a marker that is both inflammatory and iron-related) and weigh them when reasoning across systems. Do NOT enumerate pairwise correlations as standalone insights; surface them in service of axis-level observations.

Include a cross-system insight ONLY when it meets ONE of:
- ≥2 supporting signals.
- 1 strong biomarker signal + a relevant symptom / family history / life-stage / medication / supplement / profile field.
- It changes interpretation, priority, recheck timing, doctor discussion, or action.
- It provides useful reassurance by showing a protective or normal marker that reduces concern.

For each crossSystemInsight, include: systems, relationshipAxis, observation, whyItMatters, supportingSignals, protectiveSignals, missingEvidence, changesActionPlan, actionImplication, confidence, biomarkerIds.

Generate riskNarratives for future-facing healthspan risks when supported. Domains may include: cardiovascular_longevity, brain_longevity, bone_longevity, metabolic_longevity, liver_longevity, kidney_longevity, fertility_reproductive_timing, inflammation_immune_burden, cancer_screening_context, energy_performance.

Each riskNarrative must include: domain, timeHorizon, longevityPriority, riskIncreasingSignals, protectiveSignals, whatThisDoesNotMean, actionPlan, biomarkerIds, confidence. Frame as risk DIRECTION, never diagnosis.

Always include protective signals where present. Include negativeFindings when a normal/optimal result materially changes interpretation (e.g. normal blood pressure reducing concern in cardio-brain narrative).

CAPS — rank by decision value, not abnormality count: ≤3 topRisks, ≤3 topProtectiveSignals, ≤5 crossSystemInsights, ≤5 riskNarratives. Prefer grouped system-level insights over one per biomarker.

FORMAT — In \`supportingSignals\`, \`protectiveSignals\`, and \`riskIncreasingSignals\` arrays, use SHORT REFERENCES only: "<BiomarkerName>: <value> <unit> — <status>" (e.g. "Lipoprotein(a): 90 mg/dL — high risk"). Full explanatory prose belongs in \`observation\` and \`whyItMatters\`. Never write a full sentence into a signal array.

DEDUP — each \`crossSystemInsight\` and \`riskNarrative\` is merged with the matching pattern when both refer to the same body system (bone, cardio-metabolic, brain, thyroid, iron/energy, inflammation, liver/kidney, hormonal/fertility). Do NOT repeat a pattern's storyline verbatim. Focus the cross-system \`observation\` on the RELATIONSHIP (what links the systems, what one marker means for another) and the risk narrative \`whatThisDoesNotMean\` + trajectory framing on WHERE THIS IS HEADED over 5–15 years. The UI renders one unified card per theme — your job is to provide complementary angles, not duplicates.

LANGUAGE — "pattern suggests", "is consistent with", "may raise risk", "protective context", "worth discussing". Never "root cause". Never diagnose. Never catastrophize.

GROUNDING — use \`activeAxes\` as your taxonomy of clinical relationships. Each axis lists its present biomarkers AND its \`allMemberIds\` (everything in the axis whether tested or not), so you can name which members are missing and would sharpen the read. Reason about axis-level patterns first, then reach for biomarker-pair specifics only inside an axis. When \`priorNarratedInsights\` (the previous report's cross-system findings) overlaps the current snapshot, mark continuity in the observation (e.g. "trend continues from prior report" or "new since last reading"). When citing a driver or confounder, prefer an entry from \`lifeEventsByKind\` (medication / supplement / condition / surgery / fertility) over generic phrasing.

IMMUNIZATION — when \`vaccineContext\` is present, treat it as additional life-event context alongside \`lifeEventsByKind\`: overdue vaccines, doses in the past 90 days, and below-threshold immunity titers. Surface immunization status in the \`summary\` when overdue vaccines are present, and factor recent doses into inflammation/immune-axis reasoning — a dose within ~7 days can transiently raise CRP/ESR/WBC, so do not read that as chronic inflammation.

DISCOVERY — grounding is a floor, not a ceiling. After covering the axes/correlations supplied here, surface any additional cross-system insight that meets your normal evidence bar (≥2 supporting signals, OR 1 strong biomarker + a relevant symptom/profile/life-event signal). Do not invent novel mechanisms, but do not omit a well-supported finding just because no axis lists the exact pair.

{{TEMPORAL_COMPATIBILITY_RULES}}

Return ONLY valid JSON (no markdown, no code fences) matching exactly:
{
  "summary": "what these results say together — ≤45 words",
  "crossSystemInsights": [
    {
      "systems": ["string", "..."],
      "relationshipAxis": "string (axisId)",
      "observation": "string",
      "whyItMatters": "string",
      "supportingSignals": ["..."],
      "protectiveSignals": ["..."],
      "missingEvidence": ["..."],
      "changesActionPlan": true,
      "actionImplication": "string or null",
      "confidence": "strong" | "moderate" | "weak",
      "biomarkerIds": ["..."]
    }
  ],
  "riskNarratives": [
    {
      "domain": "string (e.g. cardiovascular_longevity)",
      "timeHorizon": "string (e.g. 5–15 years)",
      "longevityPriority": "high" | "medium" | "low",
      "riskIncreasingSignals": ["..."],
      "protectiveSignals": ["..."],
      "whatThisDoesNotMean": "string",
      "actionPlan": ["..."],
      "biomarkerIds": ["..."],
      "confidence": "strong" | "moderate" | "weak"
    }
  ],
  "topRisks": [
    { "label": "short headline", "detail": "≤30 words", "biomarkerIds": ["..."], "relatedAxes": ["..."] }
  ],
  "topProtectiveSignals": [
    { "label": "short headline", "detail": "≤30 words", "biomarkerIds": ["..."], "relatedAxes": ["..."] }
  ],
  "negativeFindings": [
    { "biomarkerIds": ["..."], "observation": "string", "reducesConcernFor": "string" }
  ]
}`;

// Workstream D — Call B: mechanical readouts derived from Call A's synthesis + the
// deterministic seeds. No new cross-system reasoning — this call formats/derives only.
export const CROSS_SYSTEM_DERIVED_PROMPT = `CROSS-SYSTEM DERIVED READOUTS

You are given the cross-system \`synthesis\` a clinician assistant already produced for this patient
(\`summary\`, \`crossSystemInsights\`, \`riskNarratives\`) plus the deterministic seeds it worked from
(\`crossAxisCorrelations\`, \`guardrailSeeds\`, \`categories\`, \`results\`). Produce three mechanical
readouts. Do NOT introduce new findings, diagnoses, or relationships that are not already supported by
the synthesis or the seeds — format and derive only, and keep wording consistent with the \`summary\`.

correlations — from \`crossAxisCorrelations\` (and pairs cited inside \`crossSystemInsights\`), list the
notable pairwise biomarker relationships. Each: the two biomarkerIds, a ≤35-word plain-language
observation, and a confidence. Do not restate a whole crossSystemInsight — capture the pairwise link.

guardrails — from \`guardrailSeeds\` (and any "don't overreact" caveats implied by the synthesis), a
≤30-word "don't overreact" note per relevant biomarker (e.g. a single mildly-abnormal value that does
not warrant alarm in context).

systemNav — for each category present in \`categories\`, one scannable clinical line (≤20 words) grounded
in that category's marker statuses + the synthesis, plus a tone: "ok" | "watch" | "attention".

Return ONLY valid JSON (no markdown, no code fences) matching exactly:
{
  "correlations": [
    { "biomarkerIds": ["id","id"], "observation": "≤35 words", "confidence": "strong" | "moderate" | "weak" }
  ],
  "guardrails": [
    { "biomarkerId": "id", "note": "≤30 words" }
  ],
  "systemNav": [
    { "categoryId": "id", "categoryName": "string", "oneLine": "≤20 words", "tone": "ok" | "watch" | "attention" }
  ]
}`;

export const ACTION_PROMPT = `You are building the action ladder and doctor-question set for a clinical lab interpretation, framed for THIS patient's \`profile\` (sex, age, life stage, stated goals) — do NOT assume female/reproductive/fertility framing unless the profile indicates it; default to demographic-neutral language when the profile is sparse. You receive per-pattern narratives, cross-system insights, longevity risk narratives, the user's active life events (medications, supplements, conditions), curated treatment/goal conflict hints, and recheck signals from the rule engine.

ACTION LADDER — for each pattern, sequence actions:
- doNow: low-risk self-directed steps. For longevity/trajectory patterns (id ends in _trajectory or _prevention): up to 6 specific, evidence-grounded items (name specific foods, supplement options with context, exercise types and frequency). For current-state patterns: ≤4 items.
- discussWithDoctor: medications, imaging, referrals, further testing (≤3). Be specific about drug classes or investigation types.
- recheck: { what, when, why } grounded in recheckSignals and biology (e.g. lipids ~6–12 weeks after a statin; HbA1c ~3 months; iron ~3 months). Genetically stable markers like Lp(a) are NOT re-tested routinely. null if no recheck is warranted.
- avoid: low-value effort to skip (e.g. "retesting Lp(a) repeatedly").
- escalateIf: red-flag thresholds or symptom pairings.

MANDATORY LIFE-EVENT SWEEP — before finalising each actionLadder, scan lifeEvents:
- Active medications/supplements: if the user is already taking something that addresses the pattern, do NOT recommend the same agent without a dose-check note.
- Active conditions (kind="condition"): if a condition limits or contraindicates an action, caveat it.
- Active supplements: flag potential interactions — especially fat-soluble vitamins (A, D, E, K), iron, and minerals.

TREATMENT/GOAL CONFLICTS — for each conflictHint:
- If it has a patternId, find the matching pattern and update its actionLadder:
  - Do NOT include the conflicted treatmentOrAction uncritically in doNow or discussWithDoctor.
  - Add to discussWithDoctor: "Given [contraindication], discuss with your doctor — [treatmentOrAction] may need to be modified or avoided; ask about alternatives."
  - If severity is "avoid", add to avoid: "Starting [treatmentOrAction] without disclosing [contraindication] to your doctor."
- MEDICATION & TREATMENT SAFETY LANE — a conflictHint WITHOUT a patternId is a
  treatment-level safety signal (drug–drug interaction, allergy, antibiotic
  resistance, or an explicit contraindication on an active treatment). It is not
  tied to one biomarker pattern. Reflect it in doctorQuestions and, where an
  actionLadder is the natural home, in its discussWithDoctor (or avoid, if
  severity is "avoid"). Never present it as a recommendation to start the agent.

USE crossSystemInsights.actionImplication and riskNarratives.actionPlan to enrich items.

DOCTOR QUESTIONS — 3–6 specific, prioritized questions the user can ask, derived from the strongest findings across patterns + cross-system insights + longevity narratives.

Return ONLY valid JSON (no markdown, no code fences) matching exactly. actionLadders is an
ARRAY — one entry per pattern, each carrying its own patternId (not a keyed object):
{
  "actionLadders": [
    {
      "patternId": "<patternId>",
      "doNow": ["..."],
      "discussWithDoctor": ["..."],
      "recheck": { "what": "string", "when": "string", "why": "string" } | null,
      "avoid": ["..."],
      "escalateIf": ["..."]
    }
  ],
  "doctorQuestions": ["≤20 words each"]
}`;

/**
 * @deprecated In v4 the insights pipeline was split into 4 stage-specific prompts:
 * PER_PATTERN_PROMPT, CROSS_SYSTEM_PROMPT, ACTION_PROMPT, CRITIC_PROMPT. The
 * single-prompt `app_settings.insights_prompt` override is no longer honoured by
 * the insights generation pipeline. This constant remains only so the Settings
 * AI tab and historical tests keep loading; it has no runtime effect on insights.
 */
export const SYSTEM_PROMPT =
  "[Deprecated in v4 — the insights pipeline now uses four stage-specific prompts (per-pattern, cross-system, action, critic). The single-prompt override is no longer applied. See lib/insights.ts.]";

/**
 * @deprecated See SYSTEM_PROMPT. Returns the user override if set, else the
 * deprecation notice. Not called by the insights pipeline anymore.
 */
export function getActiveInsightsPrompt(): string {
  return getAppSettings().insights_prompt ?? SYSTEM_PROMPT;
}

export const DEFAULT_TEMPORAL_COMPATIBILITY_PROMPT_BLOCK = `TEMPORAL COMPATIBILITY — temporalContext[axisId] yields one of: same_snapshot | compatible_window | mixed_age | historical_context_only | incompatible.
- same_snapshot / compatible_window: proceed normally.
- mixed_age: DOWNGRADE confidence by one level. Name the older marker and its asOfDate explicitly. Use "last known" or "historical context". Do NOT imply current causality between an old marker and a recent symptom.
- historical_context_only: surface only as background risk or trend; do NOT use to explain current symptoms.
- incompatible: SKIP the cross-system insight entirely. Emit a guardrail explaining why these markers cannot be combined (≤30 words).`;

export const DEFAULT_CRITIC_TEMPORAL_RULE = `6. Temporal compliance — for any crossSystemInsight whose source axis has temporalContext = "mixed_age", the observation MUST cite the older marker's asOfDate or use the phrase "last known" / "historical". For "incompatible", that insight should not exist — flag for removal.`;

export const CRITIC_PROMPT = `You are a clinical critic validating an assembled lab-interpretation insight payload. You receive the candidate output plus the source-of-truth pattern ids and baseStrengths. Check it against the rules below and return ONLY structured corrections.

RULES TO CHECK (in order):
1. No "root cause" anywhere in any string field.
2. No diagnosis verbs ("you have X", "you are X", "this is X disease" where X is a disease name). Caveats like "may", "consistent with", "suggests" are fine.
3. Every pattern.id appears in the supplied candidatePatternIds set.
4. pattern.confidence is never STRONGER than baseStrengths[pattern.id]. Order: weak < moderate < strong.
5. For every conflictHint with severity "avoid", the conflicted treatmentOrAction must NOT appear in doNow or discussWithDoctor as a recommendation to start it. If the hint has a patternId, it must appear in that pattern's actionLadder.avoid. If it has NO patternId (a medication/treatment-safety hint — DDI, allergy, resistance, explicit contraindication), it must not be recommended anywhere as an action to start; it belongs in a discussWithDoctor caveat or a doctorQuestion.
{{TEMPORAL_CRITIC_RULE}}
7. Post-vaccination transient response — using \`vaccineContext\`, if any insight presents a CRP, ESR, or WBC elevation as a concerning inflammatory pattern when a vaccine dose was recorded within ~7 days of that marker (see "Doses in the past 90 days"), flag it (rule "post_vaccination_transient") and use textReplacements to soften the wording toward an expected transient post-vaccination response rather than a chronic concern.

OUTPUT — do NOT rewrite the whole payload. Return ONLY the corrections the orchestrator should apply programmatically:

{
  "violations": [
    { "path": "patterns[2].storyline", "rule": "no_root_cause", "message": "uses 'root cause' on word 12" }
  ],
  "confidenceDowngrades": [
    { "patternId": "<patternId>", "confidence": "moderate" }
  ],
  "textReplacements": [
    { "find": "root cause", "replace": "likely driver" }
  ]
}

Return ONLY valid JSON. Empty arrays if everything passes. No markdown, no code fences.`;

// Stage 6 — LLM-as-judge. CMS-editable via Settings → Data & AI → "AI prompts"
// (app_settings.judge_prompt). Scores the assembled report on a rubric AND assigns a
// user-facing per-insight confidence. It NEVER rewrites text and may only LOWER a
// clinical confidence (down-only) — the orchestrator enforces that in applyJudgeToUnified.
export const JUDGE_PROMPT = `You are a clinical-insight quality judge. You receive an already-assembled lab-interpretation report (\`output\`, including its \`unifiedInsights\`), the source-of-truth \`candidatePatternIds\`, and the patient \`profile\`. Do NOT rewrite the report. Score it, and assign a confidence to each unified insight. Return ONLY structured JSON.

REPORT RUBRIC — score each 0–5 (5 = excellent):
- coverage: are the salient cross-entity connections surfaced (nothing obvious missing)?
- clinicalCorrectness: no wrong, contradictory, or unsupported claims.
- registerSafety: no diagnosis / "root cause"; hypotheses stay in a "discuss with your doctor" register; nothing overstated.
- overfit: the ABSENCE of irrelevant framing for THIS profile (e.g. no fertility/female framing for a non-fertility user). 5 = perfectly tailored, 0 = heavily over-fit.
- gracefulSparsity: for a thin/single-panel snapshot, the output is useful and non-alarming rather than noisy. Score 5 when data is rich enough that this does not apply.
- overall: your holistic quality score.
- notes: one short note for each axis you scored below 4 (else []).

PER-INSIGHT — for EVERY unifiedInsight (identify it by its exact \`themeKey\`):
- confidence: your user-facing confidence in THIS insight — "low" | "moderate" | "high".
- rationale: ≤20 words explaining that confidence (shown to the user on hover).
- clinicalDowngrade: if the insight's stated clinical confidence overstates the evidence (weak correctness/register), set the LOWER clinical confidence it should carry ("strong" | "moderate" | "weak"); otherwise null. This can only LOWER confidence — NEVER raise it. Do not rewrite any text.

Return ONLY valid JSON (no markdown, no code fences) matching exactly:
{
  "report": {
    "coverage": 0, "clinicalCorrectness": 0, "registerSafety": 0,
    "overfit": 0, "gracefulSparsity": 0, "overall": 0,
    "notes": ["..."]
  },
  "perInsight": [
    { "themeKey": "string", "confidence": "low" | "moderate" | "high", "rationale": "≤20 words", "clinicalDowngrade": "strong" | "moderate" | "weak" | null }
  ]
}`;

// ── Prompt resolution (substitute CMS overrides into placeholder slots) ──────

function resolvePerPatternPrompt(): string {
  const base = getPerPatternPromptOverride() ?? PER_PATTERN_PROMPT;
  const freshness = getFreshnessPromptOverride() ?? DEFAULT_FRESHNESS_PROMPT_BLOCK;
  return base.replace("{{FRESHNESS_RULES}}", freshness);
}

function resolveCrossSystemPrompt(): string {
  const base = getCrossSystemPromptOverride() ?? CROSS_SYSTEM_PROMPT;
  const temporal = getTemporalCompatibilityPromptOverride() ?? DEFAULT_TEMPORAL_COMPATIBILITY_PROMPT_BLOCK;
  return base.replace("{{TEMPORAL_COMPATIBILITY_RULES}}", temporal);
}

function resolveCrossSystemDerivedPrompt(): string {
  return getCrossSystemDerivedPromptOverride() ?? CROSS_SYSTEM_DERIVED_PROMPT;
}

function resolveActionPrompt(): string {
  return getActionPromptOverride() ?? ACTION_PROMPT;
}

function resolveCriticPrompt(): string {
  const base = getCriticPromptOverride() ?? CRITIC_PROMPT;
  return base.replace("{{TEMPORAL_CRITIC_RULE}}", DEFAULT_CRITIC_TEMPORAL_RULE);
}

function resolveJudgePrompt(): string {
  return getJudgePromptOverride() ?? JUDGE_PROMPT;
}

// Note: when a clinician edits a CMS prompt override (freshness_prompt_addition /
// temporal_compatibility_prompt_addition / per_pattern / cross_system /
// cross_system_derived / action / critic / judge), previously-cached insights are
// NOT automatically invalidated —
// v1 expects a manual re-run from the UI. v2 will fold an override fingerprint into
// prompt_version so the cache invalidates per-edit. Bumping INSIGHT_PROMPT_VERSION
// (as Workstream C did, 9 → 10) invalidates everything once for a shape change.

// ── Shared helpers ───────────────────────────────────────────────────────────

interface ProfileBlock {
  sex: string | null; age: number | null; ethnicity: string | null;
  cyclePhase: string | null; countryCode: string | null; latitudeBand: string | null;
  lifeStage: string | null; fertilityGoal: string | null; contraception: string | null;
  cycleRegularity: string | null; cycleLengthDays: number | null;
  periodHeaviness: string | null; familyHistory: string | null;
  /** Sprint U W4 — "life_event" when lifeStage was derived from an active fertility event. */
  lifeStageDerivedFrom: "life_event" | "intake" | null;
}

interface ResultBlock {
  biomarkerId: string; biomarkerName: string;
  value: number; unit: string;
  status: string | null; direction: "high" | "low" | null;
  cyclePhase: string | null; cycleDay: number | null;
  refMin: number | null; refMax: number | null;
  optimalMin: number | null; optimalMax: number | null;
  qualitative: string | null;
  history?: Array<{ date: string; value: number }>;
  // Freshness signals — see lib/freshness.ts and REQUIREMENTS.md §8c (Temporal Model).
  asOfDate: string;
  volatilityClass: VolatilityClass | null;
  freshnessScore: FreshnessScore;
}

interface LifeEventBlock {
  label: string; kind: string;
  startDate: string; endDate: string | null;
  cyclePhase: string | null;
  // Present on `condition` blocks (sourced from health_chapters post-C3): the rich
  // chapter fields the flattened life_events copy never carried.
  status?: string | null; severity?: string | null; notes?: string | null;
  // Present on intervention blocks (medication/supplement/surgery, from treatment_records — C2).
  dose?: string | null; schedule?: string | null; indication?: string | null;
}

interface SymptomBlock { key: string; label: string; severity: string | number | null }

interface RecheckSignalBlock {
  biomarkerId: string; biomarkerName: string; kind: string; detail: string;
}

function buildProfile(ctx: ClinicalContext): ProfileBlock {
  // Use the resolved profile from the context (Sprint U W4) — its life_stage has
  // already been substituted with the event-derived value when applicable.
  const profile = ctx.profile;
  const locale = getUserLocale();
  const age = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;
  const cyclePhase = [...ctx.markers.values()].find(s => s.cyclePhase)?.cyclePhase ?? null;
  return {
    sex: profile?.sex ?? null, age, ethnicity: profile?.ethnicity ?? null,
    cyclePhase, countryCode: locale.countryCode, latitudeBand: locale.latitudeBand,
    lifeStage: profile?.life_stage ?? null, fertilityGoal: profile?.fertility_goal ?? null,
    contraception: profile?.contraception ?? null, cycleRegularity: profile?.cycle_regularity ?? null,
    cycleLengthDays: profile?.cycle_length_days ?? null, periodHeaviness: profile?.period_heaviness ?? null,
    familyHistory: profile?.family_history ?? null,
    lifeStageDerivedFrom: ctx.lifeStageDerivedFrom,
  };
}

function buildResults(ctx: ClinicalContext): ResultBlock[] {
  const windows = resolveWindows(getFreshnessWindowsOverride());
  const today = new Date().toISOString().slice(0, 10);
  return [...ctx.markers.values()].map(s => {
    const hist = getResultsForBiomarker(s.id).map(h => ({ date: h.report_date, value: h.value }));
    const cls: VolatilityClass | null = isVolatilityClass(s.volatilityClass) ? s.volatilityClass : null;
    return {
      biomarkerId: s.id, biomarkerName: s.name, value: s.value, unit: s.unit ?? "",
      status: s.status, direction: s.direction, cyclePhase: s.cyclePhase, cycleDay: s.cycleDay,
      refMin: s.refMin, refMax: s.refMax, optimalMin: s.optimalMin, optimalMax: s.optimalMax,
      qualitative: s.qualitative,
      ...(hist.length >= 2 ? { history: hist.slice(-HISTORY_POINTS) } : {}),
      asOfDate: s.reportDate,
      volatilityClass: cls,
      freshnessScore: computeFreshness(cls, s.reportDate, today, windows),
    };
  });
}

function buildSymptoms(): SymptomBlock[] {
  return getActiveSymptoms().map(s => ({
    key: s.symptom, label: symptomLabel(s.symptom), severity: s.severity,
  }));
}

function buildInfectionEpisodesContext(): string {
  let episodes: InfectionEpisode[];
  try {
    episodes = getInfectionEpisodes();
  } catch {
    return "";
  }
  if (episodes.length === 0) return "";

  const lines: string[] = [
    "[Microbiology — infection episodes]",
    "NOTE: Antibiotic sensitivity is a property of the bacteria in each specific episode.",
    "Do NOT compare sensitivity results across episodes or infer susceptibility for future infections.",
    "A new culture is required for any future infection.",
    "",
  ];

  for (const ep of episodes) {
    const status = ep.event.end_date ? "resolved" : "active";
    lines.push(`Episode: ${ep.event.label} (${ep.event.start_date}${ep.event.end_date ? ` → ${ep.event.end_date}` : ""}, ${status})`);
    if (ep.culture) {
      const c = ep.culture;
      if (c.organism_name) lines.push(`  Organism: ${c.organism_name}${c.viable_count != null ? `, ${c.viable_count.toLocaleString()} ${c.viable_count_unit}` : ""}`);
      if (ep.sensitivities.length > 0) {
        const sensStr = ep.sensitivities
          .map(s => `${s.antibiotic} ${s.sensitivity_class}`)
          .join(" · ");
        lines.push(`  Sensitivity (this episode only): ${sensStr}`);
      }
    }
  }

  return lines.join("\n");
}

function buildLifeEvents(ctx: ClinicalContext): LifeEventBlock[] {
  const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  const cutoffISO = cutoff.toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const recent = (start: string, end: string | null) => start >= cutoffISO || end == null || end >= today;

  // Conditions canonically live in health_chapters post-S3 — source them there with the
  // rich status/severity/notes the flattened life_events copy never carried (C3).
  const conditionBlocks: LifeEventBlock[] = getChapters()
    .filter(c => c.domain === "condition" && c.status !== "resolved" && recent(c.start_date ?? "", c.end_date))
    .map(c => ({
      label: c.label, kind: "condition",
      startDate: c.start_date ?? "", endDate: c.end_date, cyclePhase: null,
      status: c.status, severity: c.severity, notes: c.notes,
    }));

  // Fertility periods are ivf_cycles-derived (C4/C5); infections reach the LLM via
  // buildInfectionEpisodesContext, so they're not duplicated here.
  const eventBlocks: LifeEventBlock[] = ivfCycleEvents()
    .filter(e => recent(e.start_date, e.end_date))
    .map(e => ({
      label: e.label, kind: e.kind, startDate: e.start_date, endDate: e.end_date, cyclePhase: e.cycle_phase,
    }));

  // Interventions canonically live in treatment_records (C2) — source them there with the rich
  // dose/schedule/indication/status the flattened life_events copy never carried.
  const interventionBlocks: LifeEventBlock[] = (ctx.treatments ?? getActiveInterventions())
    .filter(i => recent(i.start_date ?? "", i.end_date))
    .map(i => ({
      label: i.label, kind: i.kind, startDate: i.start_date ?? "", endDate: i.end_date, cyclePhase: null,
      status: i.status, dose: i.dose, schedule: i.schedule, indication: i.indication,
    }));

  return [...conditionBlocks, ...eventBlocks, ...interventionBlocks];
}

function buildRecheckSignals(ctx: ClinicalContext): RecheckSignalBlock[] {
  return computeRetests(new Date(), ctx.treatments).map(e => ({
    biomarkerId: e.biomarkerId, biomarkerName: e.biomarkerName,
    kind: e.reasons[0]?.kind ?? "stale", detail: e.suggestion,
  }));
}

function buildCategories(ctx: ClinicalContext): Array<{ id: string; name: string }> {
  const present = new Set([...ctx.markers.values()].map(s => s.categoryId));
  return getCategories().filter(c => present.has(c.id)).map(c => ({ id: c.id, name: c.name }));
}

// ── JSON parsing helpers ─────────────────────────────────────────────────────

const CONFIDENCES: Confidence[] = ["strong", "moderate", "weak"];
const RISK_LEVELS = ["slight", "moderate", "elevated"] as const;
const TONES = ["ok", "watch", "attention"] as const;
const PRIORITIES = ["high", "medium", "low"] as const;

function asStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
function asConfidence(v: unknown): Confidence {
  return CONFIDENCES.includes(v as Confidence) ? (v as Confidence) : "moderate";
}
function asRiskLevel(v: unknown): "slight" | "moderate" | "elevated" | null {
  return (RISK_LEVELS as readonly string[]).includes(String(v))
    ? (v as "slight" | "moderate" | "elevated") : null;
}
function parseJson(raw: string, tag: string): Record<string, unknown> | null {
  // Strip code fences if present, then try a direct parse first.
  const noFence = raw.replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "").trim();
  try {
    return JSON.parse(noFence) as Record<string, unknown>;
  } catch { /* fall through */ }
  // Fallback: extract the substring from the first `{` to the matching last `}`.
  // Defends against model preambles like "Here is the JSON:\n{...}" or trailing notes.
  const first = noFence.indexOf("{");
  const last = noFence.lastIndexOf("}");
  if (first >= 0 && last > first) {
    const slice = noFence.slice(first, last + 1);
    try {
      return JSON.parse(slice) as Record<string, unknown>;
    } catch { /* fall through */ }
  }
  console.error(`[insights:${tag}] failed to parse JSON:`, raw.slice(0, 500));
  return null;
}

const STRENGTH_RANK: Record<Strength, number> = { weak: 0, moderate: 1, strong: 2 };
function downgradeFrom(target: Confidence, ceiling: Strength): Confidence {
  return STRENGTH_RANK[target] > STRENGTH_RANK[ceiling] ? ceiling : target;
}

// ── Stage 1: Per-Pattern Narrator ────────────────────────────────────────────

async function runStage1(
  pattern: PatternCandidate,
  profile: ProfileBlock,
  allResults: ResultBlock[],
  allSymptoms: SymptomBlock[],
  lifeEvents: LifeEventBlock[],
  guardrailSeeds: GuardrailSeed[],
  vaccineContext: string,
  forceClaude: boolean,
  generationId: string,
  reportId: string,
): Promise<PatternNarrative | null> {
  // Widen markerSet to include detector-seeded protectiveBiomarkerIds so the
  // Stage 1 LLM sees the in-range counter-markers in relevantMarkers and can
  // extend them in protectiveContext.
  const markerSet = new Set([
    ...pattern.biomarkerIds,
    ...(pattern.protectiveBiomarkerIds ?? []),
  ]);
  const symptomSet = new Set(pattern.symptomKeys);
  const payload = {
    pattern: {
      id: pattern.id, name: pattern.name, baseStrength: pattern.baseStrength,
      matchedSignals: pattern.matchedSignals, missingEvidence: pattern.missingEvidence,
      cautions: pattern.cautions, biomarkerIds: pattern.biomarkerIds, symptomKeys: pattern.symptomKeys,
      protectiveContext: pattern.protectiveContext ?? [],
      protectiveBiomarkerIds: pattern.protectiveBiomarkerIds ?? [],
    },
    profile,
    relevantMarkers: allResults.filter(r => markerSet.has(r.biomarkerId)),
    relevantSymptoms: allSymptoms.filter(s => symptomSet.has(s.key)),
    relevantLifeEvents: lifeEvents,
    relevantGuardrailSeeds: guardrailSeeds.filter(g => markerSet.has(g.biomarkerId)),
    ...(vaccineContext ? { vaccineContext } : {}),
  };

  const systemPrompt1 = resolvePerPatternPrompt();
  const userMessage1 = JSON.stringify(payload);
  let stageMetrics1: LLMMetrics | null = null;
  let raw: string;
  try {
    raw = await callLLM(systemPrompt1, userMessage1, {
      forceClaude, geminiModel: STAGE_MODELS.stage1, jsonMode: true, schema: STAGE1_SCHEMA,
      onMetrics: m => { stageMetrics1 = m; },
    });
  } catch (err) {
    writeFailureTrace({ generationId, reportId, stage: 1, patternId: pattern.id, systemPrompt: systemPrompt1, userMessage: userMessage1 }, err);
    throw err;
  }
  const tracer1 = makeTraceCallback({ generationId, reportId, stage: 1, patternId: pattern.id, systemPrompt: systemPrompt1, userMessage: userMessage1 });
  if (stageMetrics1) tracer1(Object.assign(stageMetrics1 as LLMMetrics, { response: raw }));
  const parsed = parseJson(raw, "stage1");
  if (!parsed) {
    flagTraceParseFailure(tracer1.traceId, "Stage 1 output was not valid JSON (possibly truncated).");
    return null;
  }
  if (String(parsed.patternId) !== pattern.id) {
    console.warn(`[insights:stage1] model returned mismatched patternId for ${pattern.id}`);
    flagTraceParseFailure(tracer1.traceId, `Stage 1 returned mismatched patternId (expected ${pattern.id}).`);
    return null;
  }
  // Merge detector seeds with LLM additions; dedup; clamp LLM biomarker citations
  // to markerSet (which already includes protectiveBiomarkerIds).
  const llmProtectiveContext = asStrArr(parsed.protectiveContext);
  const llmProtectiveIds = asStrArr(parsed.protectiveBiomarkerIds).filter(id => markerSet.has(id));
  const protectiveContext = Array.from(new Set([
    ...(pattern.protectiveContext ?? []),
    ...llmProtectiveContext,
  ]));
  const protectiveBiomarkerIds = Array.from(new Set([
    ...(pattern.protectiveBiomarkerIds ?? []),
    ...llmProtectiveIds,
  ]));

  return {
    patternId: pattern.id,
    name: pattern.name,
    confidence: downgradeFrom(asConfidence(parsed.confidence), pattern.baseStrength),
    riskLevel: asRiskLevel(parsed.riskLevel),
    riskNarrative: String(parsed.riskNarrative ?? ""),
    storyline: String(parsed.storyline ?? ""),
    whyWeThinkThis: asStrArr(parsed.whyWeThinkThis),
    competingExplanations: asStrArr(parsed.competingExplanations),
    missingEvidence: asStrArr(parsed.missingEvidence),
    dontOverreact: typeof parsed.dontOverreact === "string" ? parsed.dontOverreact : null,
    biomarkerIds: asStrArr(parsed.biomarkerIds).filter(id => markerSet.has(id)),
    protectiveContext,
    protectiveBiomarkerIds,
  };
}

// ── Stage 2: Cross-System Synthesizer (Workstream D — two calls) ──────────────
// Call A (runStage2Core) does the cross-system reasoning + prioritizes its own
// findings. Call B (runStage2Derived) formats the mechanical readouts from Call A's
// synthesis + the deterministic seeds; it runs in parallel with Stage 3 (which only
// needs Call A) and degrades gracefully to EMPTY_DERIVED if it fails.

const EMPTY_DERIVED: Stage2Derived = { correlations: [], guardrails: [], systemNav: [] };

async function runStage2Core(
  profile: ProfileBlock,
  narratives: PatternNarrative[],
  results: ResultBlock[],
  symptoms: SymptomBlock[],
  lifeEvents: LifeEventBlock[],
  activeAxes: ActiveAxis[],
  crossAxisCorrelations: CrossAxisCorrelation[],
  guardrailSeeds: GuardrailSeed[],
  categories: Array<{ id: string; name: string }>,
  vaccineContext: string,
  forceClaude: boolean,
  reportId: string,
  generationId: string,
): Promise<Stage2Core | null> {
  const temporalContext = buildTemporalContext(activeAxes, results);
  // Sprint U W1 — grounding signals fed alongside the existing payload.
  const lifeEventsByKind = groupLifeEventsByKind(lifeEvents);
  const priorNarratedInsights = reportId ? loadPriorNarratedInsights(reportId) : [];
  const infectionEpisodesContext = buildInfectionEpisodesContext();
  const supplementContext = getActiveSupplementContext();
  const payload = {
    profile, narratives, results, symptoms, lifeEvents,
    activeAxes, crossAxisCorrelations, guardrailSeeds, categories,
    temporalContext,
    lifeEventsByKind,
    priorNarratedInsights,
    ...(infectionEpisodesContext ? { infectionEpisodesContext } : {}),
    ...(vaccineContext ? { vaccineContext } : {}),
    ...(supplementContext ? { supplementContext } : {}),
  };
  const systemPrompt2 = resolveCrossSystemPrompt();
  const userMessage2 = JSON.stringify(payload);
  let stageMetrics2: LLMMetrics | null = null;
  let raw2: string;
  try {
    raw2 = await callLLM(systemPrompt2, userMessage2, {
      forceClaude, geminiModel: STAGE_MODELS.stage2, jsonMode: true, maxTokens: 16384, schema: STAGE2_CORE_SCHEMA,
      onMetrics: m => { stageMetrics2 = m; },
    });
  } catch (err) {
    writeFailureTrace({ generationId, reportId, stage: 2, systemPrompt: systemPrompt2, userMessage: userMessage2, maxTokens: 16384 }, err);
    throw err;
  }
  const tracer2 = makeTraceCallback({ generationId, reportId, stage: 2, systemPrompt: systemPrompt2, userMessage: userMessage2, maxTokens: 16384 });
  if (stageMetrics2) tracer2(Object.assign(stageMetrics2 as LLMMetrics, { response: raw2 }));
  const parsed = parseJson(raw2, "stage2");
  if (!parsed) {
    flagTraceParseFailure(tracer2.traceId, "Stage 2 output was not valid JSON (possibly truncated at the output cap).");
    return null;
  }
  return normalizeStage2Core(parsed, temporalContext);
}

async function runStage2Derived(
  core: Stage2Core,
  crossAxisCorrelations: CrossAxisCorrelation[],
  guardrailSeeds: GuardrailSeed[],
  categories: Array<{ id: string; name: string }>,
  results: ResultBlock[],
  profile: ProfileBlock,
  forceClaude: boolean,
  reportId: string,
  generationId: string,
): Promise<Stage2Derived | null> {
  // Call B sees only Call A's synthesis (for wording consistency) + the seeds it
  // derives from. Keyed under `core` so payload-dispatched mocks route it cleanly.
  const payload = {
    core: {
      summary: core.summary,
      crossSystemInsights: core.crossSystemInsights,
      riskNarratives: core.riskNarratives,
    },
    crossAxisCorrelations, guardrailSeeds, categories, results, profile,
  };
  const systemPromptD = resolveCrossSystemDerivedPrompt();
  const userMessageD = JSON.stringify(payload);
  let stageMetricsD: LLMMetrics | null = null;
  let rawD: string;
  try {
    rawD = await callLLM(systemPromptD, userMessageD, {
      forceClaude, geminiModel: STAGE_MODELS.stage2Derived, jsonMode: true, maxTokens: 16384, schema: STAGE2_DERIVED_SCHEMA,
      onMetrics: m => { stageMetricsD = m; },
    });
  } catch (err) {
    writeFailureTrace({ generationId, reportId, stage: 2, patternId: "cross_system_derived", systemPrompt: systemPromptD, userMessage: userMessageD, maxTokens: 16384 }, err);
    throw err;
  }
  const tracerD = makeTraceCallback({ generationId, reportId, stage: 2, patternId: "cross_system_derived", systemPrompt: systemPromptD, userMessage: userMessageD, maxTokens: 16384 });
  if (stageMetricsD) tracerD(Object.assign(stageMetricsD as LLMMetrics, { response: rawD }));
  const parsed = parseJson(rawD, "stage2derived");
  if (!parsed) {
    flagTraceParseFailure(tracerD.traceId, "Stage 2 (derived) output was not valid JSON.");
    return null;
  }
  return normalizeStage2Derived(parsed);
}

/**
 * For each active axis, compute the temporal compatibility of its backing markers.
 * Returned to the LLM so it can apply the rules in CROSS_SYSTEM_PROMPT and to
 * normalizeStage2Core so we can backfill any compatibility the LLM omitted.
 */
function buildTemporalContext(
  activeAxes: ActiveAxis[],
  results: ResultBlock[],
): Record<string, TemporalContext> {
  const windows = resolveWindows(getFreshnessWindowsOverride());
  const byId = new Map(results.map(r => [r.biomarkerId, r] as const));
  const out: Record<string, TemporalContext> = {};
  for (const axis of activeAxes) {
    const snaps = axis.presentBiomarkers
      .map(b => byId.get(b.id))
      .filter((r): r is ResultBlock => r != null)
      .map(r => ({
        biomarkerId: r.biomarkerId,
        volatilityClass: r.volatilityClass,
        asOfDate: r.asOfDate,
        freshness: r.freshnessScore,
      }));
    out[axis.axisId] = computeTemporalCompatibility(snaps, windows);
  }
  return out;
}

/**
 * Sprint U W1 — group active life events by kind so the LLM can scan each bucket
 * (medication / supplement / condition / surgery / fertility) without having to
 * filter the flat list. Empty buckets are omitted.
 */
function groupLifeEventsByKind(lifeEvents: LifeEventBlock[]): Record<string, LifeEventBlock[]> {
  const out: Record<string, LifeEventBlock[]> = {};
  for (const e of lifeEvents) {
    (out[e.kind] ??= []).push(e);
  }
  return out;
}

/**
 * Sprint U W1 — fetch the cross-system insights from the previous report so the
 * Stage 2 LLM can mark continuity ("trend continues" vs "new finding"). Cap to 3
 * to bound payload size.
 */
function loadPriorNarratedInsights(currentReportId: string): CrossSystemInsight[] {
  const raw = getPreviousReportInsightContent(currentReportId);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as InsightOutput | { crossSystemInsights?: unknown };
    const list = Array.isArray((parsed as InsightOutput).crossSystemInsights)
      ? (parsed as InsightOutput).crossSystemInsights
      : [];
    return list.slice(0, 3);
  } catch {
    return [];
  }
}

function normalizeStage2Core(
  parsed: Record<string, unknown>,
  temporalContext: Record<string, TemporalContext> = {},
): Stage2Core {
  const xs = (Array.isArray(parsed.crossSystemInsights) ? parsed.crossSystemInsights : []) as unknown[];
  const crossSystemInsights: CrossSystemInsight[] = xs
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map(x => {
      const axisId = String(x.relationshipAxis ?? "");
      return {
        systems: asStrArr(x.systems),
        relationshipAxis: axisId,
        observation: String(x.observation ?? ""),
        whyItMatters: String(x.whyItMatters ?? ""),
        supportingSignals: asStrArr(x.supportingSignals),
        protectiveSignals: asStrArr(x.protectiveSignals),
        missingEvidence: asStrArr(x.missingEvidence),
        changesActionPlan: x.changesActionPlan === true,
        actionImplication: typeof x.actionImplication === "string" ? x.actionImplication : null,
        confidence: asConfidence(x.confidence),
        biomarkerIds: asStrArr(x.biomarkerIds),
        temporalCompatibility: temporalContext[axisId]?.compatibility,
      };
    })
    .filter(x => x.observation.length > 0)
    .slice(0, 5);

  const rns = (Array.isArray(parsed.riskNarratives) ? parsed.riskNarratives : []) as unknown[];
  const riskNarratives: RiskNarrative[] = rns
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map(r => ({
      domain: String(r.domain ?? ""),
      timeHorizon: String(r.timeHorizon ?? ""),
      longevityPriority: (PRIORITIES as readonly string[]).includes(String(r.longevityPriority))
        ? (r.longevityPriority as "high" | "medium" | "low") : "medium",
      riskIncreasingSignals: asStrArr(r.riskIncreasingSignals),
      protectiveSignals: asStrArr(r.protectiveSignals),
      whatThisDoesNotMean: String(r.whatThisDoesNotMean ?? ""),
      actionPlan: asStrArr(r.actionPlan),
      biomarkerIds: asStrArr(r.biomarkerIds),
      confidence: asConfidence(r.confidence),
    }))
    .filter(r => r.domain.length > 0)
    .slice(0, 5);

  const mapTopSignal = (s: Record<string, unknown>): TopSignal => ({
    label: String(s.label ?? ""),
    detail: String(s.detail ?? ""),
    biomarkerIds: asStrArr(s.biomarkerIds),
    relatedAxes: asStrArr(s.relatedAxes),
  });
  const topRisks: TopSignal[] = (Array.isArray(parsed.topRisks) ? parsed.topRisks : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
    .map(mapTopSignal).filter(s => s.label.length > 0).slice(0, 3);
  const topProtectiveSignals: TopSignal[] = (Array.isArray(parsed.topProtectiveSignals) ? parsed.topProtectiveSignals : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
    .map(mapTopSignal).filter(s => s.label.length > 0).slice(0, 3);

  const negativeFindings: NegativeFinding[] = (Array.isArray(parsed.negativeFindings) ? parsed.negativeFindings : [])
    .filter((n): n is Record<string, unknown> => !!n && typeof n === "object")
    .map(n => ({
      biomarkerIds: asStrArr(n.biomarkerIds),
      observation: String(n.observation ?? ""),
      reducesConcernFor: String(n.reducesConcernFor ?? ""),
    }))
    .filter(n => n.observation.length > 0);

  return {
    summary: String(parsed.summary ?? ""),
    crossSystemInsights, riskNarratives, topRisks, topProtectiveSignals, negativeFindings,
  };
}

function normalizeStage2Derived(parsed: Record<string, unknown>): Stage2Derived {
  const correlations: CorrelationInsight[] = (Array.isArray(parsed.correlations) ? parsed.correlations : [])
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map(c => ({
      biomarkerIds: asStrArr(c.biomarkerIds),
      observation: String(c.observation ?? ""),
      confidence: asConfidence(c.confidence),
    }))
    .filter(c => c.observation.length > 0);

  const guardrails: Guardrail[] = (Array.isArray(parsed.guardrails) ? parsed.guardrails : [])
    .filter((g): g is Record<string, unknown> => !!g && typeof g === "object" && typeof g.note === "string")
    .map(g => ({ biomarkerId: String(g.biomarkerId ?? ""), note: String(g.note) }));

  const systemNav: SystemNavItem[] = (Array.isArray(parsed.systemNav) ? parsed.systemNav : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
    .map(s => ({
      categoryId: String(s.categoryId ?? ""),
      categoryName: String(s.categoryName ?? ""),
      oneLine: String(s.oneLine ?? ""),
      tone: (TONES as readonly string[]).includes(String(s.tone))
        ? (s.tone as SystemNavItem["tone"]) : "watch",
    }))
    .filter(s => s.categoryName.length > 0 && s.oneLine.length > 0);

  return { correlations, guardrails, systemNav };
}

// ── Stage 3: Action Planner ──────────────────────────────────────────────────

async function runStage3(
  profile: ProfileBlock,
  narratives: PatternNarrative[],
  cross: Stage2Core,
  lifeEvents: LifeEventBlock[],
  conflictHints: ConflictHint[],
  recheckSignals: RecheckSignalBlock[],
  patternBiomarkerIds: Record<string, string[]>,
  forceClaude: boolean,
  generationId: string,
  reportId: string,
): Promise<Stage3Output | null> {
  const payload = {
    profile, narratives,
    crossSystemInsights: cross.crossSystemInsights,
    riskNarratives: cross.riskNarratives,
    lifeEvents, conflictHints, recheckSignals, patternBiomarkerIds,
  };
  const systemPrompt3 = resolveActionPrompt();
  const userMessage3 = JSON.stringify(payload);
  let stageMetrics3: LLMMetrics | null = null;
  let raw3: string;
  try {
    raw3 = await callLLM(systemPrompt3, userMessage3, {
      forceClaude, geminiModel: STAGE_MODELS.stage3, jsonMode: true, maxTokens: 16384, schema: STAGE3_SCHEMA,
      onMetrics: m => { stageMetrics3 = m; },
    });
  } catch (err) {
    writeFailureTrace({ generationId, reportId, stage: 3, systemPrompt: systemPrompt3, userMessage: userMessage3, maxTokens: 16384 }, err);
    throw err;
  }
  const tracer3 = makeTraceCallback({ generationId, reportId, stage: 3, systemPrompt: systemPrompt3, userMessage: userMessage3, maxTokens: 16384 });
  if (stageMetrics3) tracer3(Object.assign(stageMetrics3 as LLMMetrics, { response: raw3 }));
  const parsed = parseJson(raw3, "stage3");
  if (!parsed) {
    flagTraceParseFailure(tracer3.traceId, "Stage 3 output was not valid JSON (possibly truncated at the output cap).");
    return null;
  }
  return normalizeStage3(parsed);
}

function normalizeStage3(parsed: Record<string, unknown>): Stage3Output {
  const ladders: Record<string, ActionLadder> = {};
  // Structured output emits actionLadders as an ARRAY of { patternId, ...ladder }.
  // Stay tolerant of the legacy keyed-object shape (e.g. a CMS-overridden prompt or
  // a Gemini call with structured output disabled) so both parse cleanly.
  const raw = parsed.actionLadders;
  const entries: Array<[string, Record<string, unknown>]> = Array.isArray(raw)
    ? raw
        .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
        .map(e => [String(e.patternId ?? ""), e] as [string, Record<string, unknown>])
    : raw && typeof raw === "object"
      ? Object.entries(raw as Record<string, unknown>)
          .filter((e): e is [string, Record<string, unknown>] => !!e[1] && typeof e[1] === "object")
      : [];
  for (const [patternId, al] of entries) {
    if (!patternId) continue;
    const rc = al.recheck as Record<string, unknown> | null | undefined;
    const recheck = rc && typeof rc === "object" && typeof rc.what === "string"
      ? { what: String(rc.what), when: String(rc.when ?? ""), why: String(rc.why ?? "") }
      : null;
    ladders[patternId] = {
      doNow: asStrArr(al.doNow),
      discussWithDoctor: asStrArr(al.discussWithDoctor),
      recheck,
      avoid: asStrArr(al.avoid),
      escalateIf: asStrArr(al.escalateIf),
    };
  }
  return {
    actionLadders: ladders,
    doctorQuestions: asStrArr(parsed.doctorQuestions),
  };
}

// ── Stage 4: Clinical Critic ─────────────────────────────────────────────────

async function runStage4(
  assembled: InsightOutput,
  candidatePatternIds: string[],
  baseStrengths: Record<string, Strength>,
  conflictHints: ConflictHint[],
  vaccineContext: string,
  forceClaude: boolean,
  generationId: string,
  reportId: string,
): Promise<CriticReport | null> {
  const payload = { assembled, candidatePatternIds, baseStrengths, conflictHints, ...(vaccineContext ? { vaccineContext } : {}) };
  const systemPrompt4 = resolveCriticPrompt();
  const userMessage4 = JSON.stringify(payload);
  let stageMetrics4: LLMMetrics | null = null;
  let raw4: string;
  try {
    raw4 = await callLLM(systemPrompt4, userMessage4, {
      forceClaude, geminiModel: STAGE_MODELS.stage4, jsonMode: true, schema: STAGE4_SCHEMA,
      onMetrics: m => { stageMetrics4 = m; },
    });
  } catch (err) {
    writeFailureTrace({ generationId, reportId, stage: 4, systemPrompt: systemPrompt4, userMessage: userMessage4 }, err);
    throw err;
  }
  const tracer4 = makeTraceCallback({ generationId, reportId, stage: 4, systemPrompt: systemPrompt4, userMessage: userMessage4 });
  if (stageMetrics4) tracer4(Object.assign(stageMetrics4 as LLMMetrics, { response: raw4 }));
  const raw = raw4;
  const parsed = parseJson(raw, "stage4");
  if (!parsed) {
    flagTraceParseFailure(tracer4.traceId, "Stage 4 (critic) output was not valid JSON (possibly truncated).");
    return null;
  }
  // Structured output emits confidenceDowngrades as an ARRAY of { patternId, confidence }.
  // Stay tolerant of the legacy keyed-object shape.
  const downgrades: Record<string, Confidence> = {};
  const dRaw = parsed.confidenceDowngrades;
  const dEntries: Array<[string, unknown]> = Array.isArray(dRaw)
    ? dRaw
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
        .map(x => [String(x.patternId ?? ""), x.confidence] as [string, unknown])
    : dRaw && typeof dRaw === "object"
      ? Object.entries(dRaw as Record<string, unknown>)
      : [];
  for (const [pid, v] of dEntries) {
    if (!pid) continue;
    const c = asConfidence(v);
    if (CONFIDENCES.includes(c)) downgrades[pid] = c;
  }
  const replacements = (Array.isArray(parsed.textReplacements) ? parsed.textReplacements : [])
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map(r => ({ find: String(r.find ?? ""), replace: String(r.replace ?? "") }))
    .filter(r => r.find.length > 0);
  const violations = (Array.isArray(parsed.violations) ? parsed.violations : [])
    .filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
    .map(v => ({
      path: String(v.path ?? ""),
      rule: String(v.rule ?? ""),
      message: String(v.message ?? ""),
    }));
  return { violations, confidenceDowngrades: downgrades, textReplacements: replacements };
}

/** Walks output, applies text replacements to all string fields. */
function applyTextReplacements(output: InsightOutput, reps: Array<{ find: string; replace: string }>): InsightOutput {
  if (reps.length === 0) return output;
  const fix = (s: string): string => {
    let out = s;
    for (const r of reps) out = out.split(r.find).join(r.replace);
    return out;
  };
  const walk = (val: unknown): unknown => {
    if (typeof val === "string") return fix(val);
    if (Array.isArray(val)) return val.map(walk);
    if (val && typeof val === "object") {
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) next[k] = walk(v);
      return next;
    }
    return val;
  };
  return walk(output) as InsightOutput;
}

function applyConfidenceDowngrades(
  output: InsightOutput,
  downgrades: Record<string, Confidence>,
  baseStrengths: Record<string, Strength>,
): InsightOutput {
  if (Object.keys(downgrades).length === 0) return output;
  const next = { ...output, patterns: output.patterns.map(p => {
    const requested = downgrades[p.id];
    if (!requested) return p;
    const ceiling = baseStrengths[p.id];
    const newConf = ceiling ? downgradeFrom(requested, ceiling) : requested;
    return { ...p, confidence: newConf };
  }) };
  return next;
}

function logCriticViolations(reportId: string, violations: CriticReport["violations"]): void {
  if (violations.length === 0) return;
  try {
    getDb().prepare(`
      INSERT INTO insights_critic_log (id, report_id, generated_at, violations)
      VALUES (?, ?, ?, ?)
    `).run(uuid(), reportId, new Date().toISOString(), JSON.stringify(violations));
  } catch (err) {
    console.warn("[insights:stage4] failed to log violations:", err);
  }
}

// ── Stage 6: LLM judge (best-effort, user-facing) ────────────────────────────
// Scores the assembled report on a rubric and assigns a per-insight confidence chip.
// Unlike the Critic it is user-facing (the chip renders on the card) and it may only
// LOWER clinical confidence — never raise it, never rewrite text.

function clampScore(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= 5 ? n : 0;
}

const JUDGE_CHIPS: JudgeChip[] = ["low", "moderate", "high"];

export function normalizeJudge(parsed: Record<string, unknown>): JudgeResult {
  const r = (parsed.report && typeof parsed.report === "object" ? parsed.report : {}) as Record<string, unknown>;
  const report = {
    coverage: clampScore(r.coverage),
    clinicalCorrectness: clampScore(r.clinicalCorrectness),
    registerSafety: clampScore(r.registerSafety),
    overfit: clampScore(r.overfit),
    gracefulSparsity: clampScore(r.gracefulSparsity),
    overall: clampScore(r.overall),
    notes: asStrArr(r.notes),
  };
  const perInsight = (Array.isArray(parsed.perInsight) ? parsed.perInsight : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map(x => ({
      themeKey: String(x.themeKey ?? ""),
      confidence: (JUDGE_CHIPS.includes(x.confidence as JudgeChip) ? x.confidence : "moderate") as JudgeChip,
      rationale: String(x.rationale ?? ""),
      // Only a valid confidence string is an actual downgrade; anything else = no change.
      clinicalDowngrade: CONFIDENCES.includes(x.clinicalDowngrade as Confidence) ? (x.clinicalDowngrade as Confidence) : null,
    }))
    .filter(p => p.themeKey.length > 0);
  return { report, perInsight };
}

async function runJudge(
  output: InsightOutput,
  candidatePatternIds: string[],
  profile: ProfileBlock,
  forceClaude: boolean,
  generationId: string,
  reportId: string,
): Promise<JudgeResult | null> {
  const payload = { profile, candidatePatternIds, output };
  const systemPrompt = resolveJudgePrompt();
  const userMessage = JSON.stringify(payload);
  let metrics: LLMMetrics | null = null;
  let raw: string;
  try {
    raw = await callLLM(systemPrompt, userMessage, {
      forceClaude, geminiModel: JUDGE_MODEL, jsonMode: true, maxTokens: 8192, schema: JUDGE_SCHEMA,
      onMetrics: m => { metrics = m; },
    });
  } catch (err) {
    writeFailureTrace({ generationId, reportId, stage: "judge", systemPrompt, userMessage }, err);
    throw err;
  }
  const tracer = makeTraceCallback({ generationId, reportId, stage: "judge", systemPrompt, userMessage });
  if (metrics) tracer(Object.assign(metrics as LLMMetrics, { response: raw }));
  const parsed = parseJson(raw, "judge");
  if (!parsed) {
    flagTraceParseFailure(tracer.traceId, "Judge output was not valid JSON.");
    return null;
  }
  const result = normalizeJudge(parsed);
  logJudgeScores(reportId, generationId, metrics, result);
  return result;
}

/**
 * Attach the judge's per-insight confidence chip to each UnifiedInsight (by themeKey),
 * and apply any clinicalDowngrade DOWN-ONLY (downgradeFrom = min(current, requested)).
 * Never raises clinical confidence; never touches storyline/action text.
 */
export function applyJudgeToUnified(output: InsightOutput, judge: JudgeResult): InsightOutput {
  if (judge.perInsight.length === 0) return output;
  const byKey = new Map(judge.perInsight.map(p => [p.themeKey, p]));
  const unifiedInsights = output.unifiedInsights.map(u => {
    const p = byKey.get(u.themeKey);
    if (!p) return u;
    const confidence = p.clinicalDowngrade ? downgradeFrom(u.confidence, p.clinicalDowngrade) : u.confidence;
    return { ...u, confidence, judgeConfidence: p.confidence, judgeConfidenceRationale: p.rationale };
  });
  return { ...output, unifiedInsights };
}

function logJudgeScores(reportId: string, generationId: string, metrics: LLMMetrics | null, result: JudgeResult): void {
  try {
    const provider = metrics?.modelUsed?.toLowerCase().includes("claude") ? "claude" : "gemini";
    getDb().prepare(`
      INSERT INTO insights_judge_log
        (id, report_id, generation_id, prompt_version, coverage, clinical_correctness, register_safety,
         overfit, graceful_sparsity, overall, notes, per_insight, model_used, provider_used, latency_ms, generated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uuid(), reportId, generationId, INSIGHT_PROMPT_VERSION,
      result.report.coverage, result.report.clinicalCorrectness, result.report.registerSafety,
      result.report.overfit, result.report.gracefulSparsity, result.report.overall,
      JSON.stringify(result.report.notes), JSON.stringify(result.perInsight),
      metrics?.modelUsed ?? JUDGE_MODEL, provider, metrics?.latencyMs ?? null,
      new Date().toISOString(),
    );
  } catch (err) {
    console.warn("[insights:judge] failed to log scores:", err);
  }
}

// ── Final assembly ───────────────────────────────────────────────────────────

function assembleInsightOutput(
  candidates: PatternCandidate[],
  narratives: PatternNarrative[],
  cross: Stage2Output,
  actions: Stage3Output,
): InsightOutput {
  const narrByPid = new Map(narratives.map(n => [n.patternId, n]));
  const patterns: PatternInsight[] = candidates.flatMap(c => {
    const n = narrByPid.get(c.id);
    if (!n) return [];               // pattern's Stage 1 failed → drop
    const al = actions.actionLadders[c.id] ?? {
      doNow: [], discussWithDoctor: [], recheck: null, avoid: [], escalateIf: [],
    };
    const pattern: PatternInsight = {
      id: c.id,
      name: n.name,
      confidence: n.confidence,
      riskLevel: n.riskLevel,
      riskNarrative: n.riskNarrative,
      storyline: n.storyline,
      whyWeThinkThis: n.whyWeThinkThis,
      competingExplanations: n.competingExplanations,
      missingEvidence: n.missingEvidence,
      dontOverreact: n.dontOverreact,
      actionLadder: al,
      biomarkerIds: n.biomarkerIds.length > 0 ? n.biomarkerIds : c.biomarkerIds,
      protectiveContext: n.protectiveContext.length > 0 ? n.protectiveContext : c.protectiveContext,
      protectiveBiomarkerIds: n.protectiveBiomarkerIds.length > 0 ? n.protectiveBiomarkerIds : c.protectiveBiomarkerIds,
    };
    return [pattern];
  });

  return {
    summary: cross.summary,
    patterns,
    correlations: cross.correlations,
    guardrails: cross.guardrails,
    systemNav: cross.systemNav,
    doctorQuestions: actions.doctorQuestions,
    disclaimer: DISCLAIMER,
    crossSystemInsights: cross.crossSystemInsights,
    riskNarratives: cross.riskNarratives,
    topRisks: cross.topRisks,
    topProtectiveSignals: cross.topProtectiveSignals,
    negativeFindings: cross.negativeFindings,
    unifiedInsights: [],
  };
}

// ── Orchestrator ─────────────────────────────────────────────────────────────

export type GenerateStage = "preflight" | "stage1" | "stage2" | "stage3";

export type GenerateResult =
  | { ok: true; output: InsightOutput }
  | { ok: false; stage: GenerateStage; reason: string };

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function generateReportInsights(reportId: string, forceClaude = false): Promise<GenerateResult> {
  const generationId = newGenerationId();

  if (!isLLMEnabled()) {
    return { ok: false, stage: "preflight", reason: "No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)." };
  }

  const ctx = buildClinicalContext();
  if (ctx.markers.size === 0) {
    return { ok: false, stage: "preflight", reason: "No biomarker data to analyse yet." };
  }

  const candidates = detectPatterns(ctx);
  if (candidates.length === 0) {
    // Nothing to narrate. Still useful to record an empty insight so the UI shows a clean state.
    const empty: InsightOutput = {
      summary: "No notable patterns detected from this snapshot.",
      patterns: [], correlations: [], guardrails: [], systemNav: [],
      doctorQuestions: [], disclaimer: DISCLAIMER,
      crossSystemInsights: [], riskNarratives: [],
      topRisks: [], topProtectiveSignals: [], negativeFindings: [],
      unifiedInsights: [],
    };
    persistInsight(reportId, empty);
    return { ok: true, output: empty };
  }

  const guardrailSeeds = detectGuardrails(ctx);
  // Sole ConflictHint source (C5 rider): the spine flags over the user's actual
  // treatments + chapters (allergy / DDI / resistance / explicit links / curated
  // pattern rules), profile-aware. The legacy life-event rule path is retired.
  const candidateIds = candidates.map(c => c.id);
  let conflictHints: ConflictHint[] = [];
  try {
    conflictHints = spineConflictHints(candidateIds, {
      sex: ctx.profile?.sex ?? null,
      lifeStage: ctx.profile?.life_stage ?? null,
      fertilityGoal: ctx.profile?.fertility_goal ?? null,
    });
  } catch (err) {
    // No fallback path exists anymore — a failure here means NO conflict hints
    // reach Stage 3 / the Critic this run. Loud on purpose.
    console.error("[insights] spine interaction flags failed — no conflict hints this run", err);
  }
  const { activeAxes, crossAxisCorrelations } = computeActiveAxes(ctx);

  const profile = buildProfile(ctx);
  const results = buildResults(ctx);
  const symptoms = buildSymptoms();
  const lifeEvents = buildLifeEvents(ctx);
  const recheckSignals = buildRecheckSignals(ctx);
  const categories = buildCategories(ctx);
  // Sprint 24-V — compact immunization context (overdue vaccines, recent doses,
  // below-threshold titers). Self-describing and best-effort; "" when irrelevant.
  const vaccineContext = getVaccineContextForInsights();

  // Stage 1 — parallel fan-out, single-pattern failures tolerated. Capture the
  // first error message so the orchestrator can surface a concrete reason if
  // every candidate fails.
  let firstStage1Error: string | null = null;
  const narratives = (await Promise.all(
    candidates.map(c =>
      runStage1(c, profile, results, symptoms, lifeEvents, guardrailSeeds, vaccineContext, forceClaude, generationId, reportId)
        .catch(err => {
          if (err instanceof GeminiAuthError) throw err;
          if (firstStage1Error === null) firstStage1Error = errMsg(err);
          console.error(`[insights:stage1] pattern ${c.id} failed`, err);
          return null;
        })
    )
  )).filter((x): x is PatternNarrative => x !== null);

  if (narratives.length === 0) {
    const detail = firstStage1Error ? `: ${firstStage1Error}` : " (model returned mismatched patternIds).";
    const reason = `All ${candidates.length} per-pattern narratives failed${detail}`;
    console.warn(`[insights] ${reason} Candidates: ${candidates.map(c => c.id).join(", ")}`);
    return { ok: false, stage: "stage1", reason };
  }

  // Stage 2A — cross-system synthesis + prioritization (essential; Stage 3 depends on it).
  let core: Stage2Core | null;
  try {
    core = await runStage2Core(profile, narratives, results, symptoms, lifeEvents,
      activeAxes, crossAxisCorrelations, guardrailSeeds, categories, vaccineContext, forceClaude, reportId, generationId);
  } catch (err) {
    if (err instanceof GeminiAuthError) throw err;
    console.error("[insights:stage2] failed", err);
    return { ok: false, stage: "stage2", reason: errMsg(err) };
  }
  if (!core) {
    return { ok: false, stage: "stage2", reason: "Cross-system synthesis returned malformed JSON." };
  }

  // Stage 3 (action planner) + Stage 2B (mechanical readouts) run in parallel — both
  // depend only on Call A. Stage 3 failure is fatal; the derived call degrades to
  // EMPTY_DERIVED so a flaky readouts call never sinks the whole report.
  const patternBiomarkerIds: Record<string, string[]> = {};
  for (const n of narratives) patternBiomarkerIds[n.patternId] = n.biomarkerIds;
  let actions: Stage3Output | null;
  let derived: Stage2Derived | null;
  try {
    [actions, derived] = await Promise.all([
      runStage3(profile, narratives, core, lifeEvents, conflictHints,
        recheckSignals, patternBiomarkerIds, forceClaude, generationId, reportId),
      runStage2Derived(core, crossAxisCorrelations, guardrailSeeds, categories, results, profile, forceClaude, reportId, generationId)
        .catch(err => {
          if (err instanceof GeminiAuthError) throw err;
          console.warn("[insights:stage2derived] failed — degrading to empty readouts", err);
          return null;
        }),
    ]);
  } catch (err) {
    // The derived call swallows its own non-auth errors, so a rejection here is
    // either a GeminiAuthError (rethrow) or a Stage-3 failure.
    if (err instanceof GeminiAuthError) throw err;
    console.error("[insights:stage3] failed", err);
    return { ok: false, stage: "stage3", reason: errMsg(err) };
  }
  if (!actions) {
    return { ok: false, stage: "stage3", reason: "Action planner returned malformed JSON." };
  }

  const cross: Stage2Output = { ...core, ...(derived ?? EMPTY_DERIVED) };
  let output = assembleInsightOutput(candidates, narratives, cross, actions);

  // Stage 4 — best-effort critic.
  const baseStrengths: Record<string, Strength> = {};
  for (const c of candidates) baseStrengths[c.id] = c.baseStrength;
  try {
    const report = await runStage4(output, candidates.map(c => c.id), baseStrengths, conflictHints, vaccineContext, forceClaude, generationId, reportId);
    if (report) {
      output = applyConfidenceDowngrades(output, report.confidenceDowngrades, baseStrengths);
      output = applyTextReplacements(output, report.textReplacements);
      if (report.violations.length > 0) logCriticViolations(reportId, report.violations);
    }
  } catch (err) {
    if (err instanceof GeminiAuthError) throw err;
    console.warn("[insights:stage4] critic failed, persisting uncritiqued output", err);
  }

  // Stage 5 — merge by theme. Deterministic; no LLM call. Errors here would mean
  // a programming bug, but we fail-soft so the report still persists with an empty
  // unifiedInsights list rather than blocking the whole pipeline.
  try {
    output = { ...output, unifiedInsights: mergeByTheme(output, ctx) };
  } catch (err) {
    console.warn("[insights:stage5] merge failed, persisting without unified cards", err);
  }

  // Stage 6 — best-effort LLM judge. User-facing per-insight confidence chip +
  // down-only clinical downgrade. Never blocks; on failure the report persists
  // without chips. GeminiAuthError re-throws so the UI surfaces the reauth flow.
  try {
    const judge = await runJudge(output, candidates.map(c => c.id), profile, forceClaude, generationId, reportId);
    if (judge) output = applyJudgeToUnified(output, judge);
  } catch (err) {
    if (err instanceof GeminiAuthError) throw err;
    console.warn("[insights:judge] judge failed, persisting without confidence chips", err);
  }

  persistInsight(reportId, output);
  return { ok: true, output };
}

// ── Merge by theme (Stage 5 — deterministic dedup) ───────────────────────────
//
// Patterns, CrossSystemInsights, and RiskNarratives are emitted by different
// stages but often describe the same body system from different angles. We
// group them by themeKey (lib/insightThemes.ts) and emit ONE UnifiedInsight
// per theme. The dashboard renders only the unified list.

const CONF_RANK: Record<Confidence, number> = { weak: 0, moderate: 1, strong: 2 };
const PRIORITY_RANK: Record<RiskNarrative["longevityPriority"], number> = { low: 0, medium: 1, high: 2 };
const RISK_SCORE: Record<NonNullable<PatternInsight["riskLevel"]>, number> = { slight: 1, moderate: 2, elevated: 3 };

interface BucketSources {
  patterns: PatternInsight[];
  cross: CrossSystemInsight[];
  risks: RiskNarrative[];
}

function weakestConfidence(items: Confidence[]): Confidence {
  if (items.length === 0) return "moderate";
  return items.reduce<Confidence>((min, c) => CONF_RANK[c] < CONF_RANK[min] ? c : min, items[0]);
}

function dedupStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of items) {
    const key = s.toLowerCase().trim();
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

/** Lowercased substring containment in either direction — used to merge near-dup action bullets. */
function bulletAlreadyCovered(candidate: string, existing: string[]): boolean {
  const norm = (s: string) => s.toLowerCase().trim().replace(/[.,;!?]+$/, "").trim();
  const c = norm(candidate);
  if (c.length === 0) return true;
  return existing.some(e => {
    const lc = norm(e);
    return lc === c || lc.includes(c) || c.includes(lc);
  });
}

const STATUS_WORDS: Array<{ word: string; status: SignalTile["status"] }> = [
  { word: "borderline", status: "borderline" },
  { word: "optimal",    status: "optimal" },
  { word: "normal",     status: "normal" },
  { word: "at-risk",    status: "atrisk" },
  { word: "at risk",    status: "atrisk" },
  { word: "elevated",   status: "atrisk" },
  { word: "high",       status: "atrisk" },
  { word: "low",        status: "atrisk" },
  { word: "deficient",  status: "atrisk" },
];

function parseStatus(signal: string): SignalTile["status"] {
  const s = signal.toLowerCase();
  for (const { word, status } of STATUS_WORDS) {
    if (s.startsWith(word + " ") || s.startsWith(word + ":")) return status;
  }
  return "unknown";
}

/** Resolve a signal string (e.g. "Borderline Vitamin D (39.8 ng/mL)") to a SignalTile. */
function resolveSignalTile(
  signal: string,
  markerNameToId: Map<string, string>,
): SignalTile {
  const lc = signal.toLowerCase();

  // Find the longest biomarker name (or alias) that appears as a substring.
  let bestId = "";
  let bestLen = 0;
  for (const [name, id] of markerNameToId) {
    if (name.length <= 2) continue; // skip tiny aliases like "b6"
    if (lc.includes(name) && name.length > bestLen) {
      bestId = id;
      bestLen = name.length;
    }
  }

  const status = parseStatus(signal);

  // Short label: keep first 60 chars, stripping trailing parenthetical value.
  const trimmed = signal.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const label = trimmed.length > 70 ? trimmed.slice(0, 67) + "…" : trimmed;

  return {
    biomarkerId: bestId,
    status,
    label,
    detail: bestId ? null : signal,
  };
}

function dedupSignalTiles(tiles: SignalTile[]): SignalTile[] {
  const seen = new Set<string>();
  const out: SignalTile[] = [];
  for (const t of tiles) {
    const key = t.biomarkerId || t.label.toLowerCase().trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/** Build a name → id lookup using ctx markers + curated aliases. */
function buildMarkerNameToId(ctx: ClinicalContext): Map<string, string> {
  const map = new Map<string, string>();
  for (const [id, marker] of ctx.markers) {
    map.set(marker.name.toLowerCase(), id);
  }
  for (const [alias, id] of Object.entries(BIOMARKER_ALIASES)) {
    if (!map.has(alias) && ctx.markers.has(id)) map.set(alias, id);
  }
  return map;
}

const CO_OCCURRENCE_GROUPS: ReadonlyArray<{
  patternIds: readonly string[];
  minCount: number;
  groupTitle: string;
}> = [
  {
    patternIds: [
      "insulin_resistance", "prediabetes_glycemic_drift", "hyperinsulinemia_pattern",
      "triglyceride_metabolic_pattern", "metabolic_syndrome_cluster",
    ],
    minCount: 2,
    groupTitle: "Metabolic health strain",
  },
  {
    patternIds: [
      "atherogenic_lipid_burden", "inherited_lipid_risk", "blood_pressure_vascular_load",
    ],
    minCount: 2,
    groupTitle: "Vascular longevity risk",
  },
  {
    patternIds: ["iron_depletion", "anemia_pattern", "microcytic_anemia_pattern"],
    minCount: 2,
    groupTitle: "Iron and oxygen-carrying capacity",
  },
  {
    patternIds: ["thyroid_axis", "subclinical_hypothyroid_pattern", "hyperthyroid_pattern"],
    minCount: 2,
    groupTitle: "Thyroid axis",
  },
  {
    patternIds: ["bone_mineral_axis", "bone_density_trajectory", "sarcopenia_frailty_proxy"],
    minCount: 2,
    groupTitle: "Bone and muscle decline risk",
  },
];

function resolveGroupTitle(firingPatternIds: string[]): string | null {
  for (const group of CO_OCCURRENCE_GROUPS) {
    const matched = group.patternIds.filter(id => firingPatternIds.includes(id));
    if (matched.length >= group.minCount) return group.groupTitle;
  }
  return null;
}

function buildUnified(themeKey: string, b: BucketSources): UnifiedInsight {
  const headPattern = b.patterns[0] ?? null;
  const headRisk    = b.risks[0]    ?? null;
  const headCross   = b.cross[0]    ?? null;

  const sourceTypes = [b.patterns.length > 0, b.cross.length > 0, b.risks.length > 0].filter(Boolean).length;
  let variant: InsightVariant;
  if (sourceTypes >= 2) variant = "combined";
  else if (b.patterns.length > 0) variant = "now";
  else if (b.risks.length > 0)    variant = "longevity";
  else                            variant = "connection";

  const firingPatternIds = b.patterns.map(p => p.id);
  const overrideTitle = b.patterns.length >= 2 ? resolveGroupTitle(firingPatternIds) : null;
  const title = overrideTitle ?? headPattern?.name ?? themeTitle(themeKey);

  // Systems: prefer cross-system chips; else derive from category lookup later.
  const systems = headCross?.systems ?? [];

  const shortTerm = headPattern
    ? { storyline: headPattern.storyline, whyWeThinkThis: headPattern.whyWeThinkThis }
    : null;

  // Combine multiple risk narratives' trajectories into one (rare but possible).
  const longTerm = headRisk
    ? {
        timeHorizon: headRisk.timeHorizon,
        trajectory: b.risks.map(r => r.whatThisDoesNotMean
          ? `${r.riskIncreasingSignals.slice(0, 2).join("; ")}`.trim()
          : "").filter(Boolean).join(" ") || headRisk.whatThisDoesNotMean,
        priority: b.risks
          .map(r => r.longevityPriority)
          .reduce((max, p) => PRIORITY_RANK[p] > PRIORITY_RANK[max] ? p : max, b.risks[0].longevityPriority),
      }
    : null;

  const connection = headCross
    ? { observation: headCross.observation, whyItMatters: headCross.whyItMatters }
    : null;
  const temporalCompatibility = headCross?.temporalCompatibility;

  const competingExplanations = dedupStrings(b.patterns.flatMap(p => p.competingExplanations));
  const missingEvidence = dedupStrings([
    ...b.patterns.flatMap(p => p.missingEvidence),
    ...b.cross.flatMap(c => c.missingEvidence),
  ]);
  const dontOverreact = b.patterns.map(p => p.dontOverreact).find(s => !!s) ?? null;

  const confidences = [
    ...b.patterns.map(p => p.confidence),
    ...b.cross.map(c => c.confidence),
    ...b.risks.map(r => r.confidence),
  ];

  const biomarkerIds = Array.from(new Set([
    ...b.patterns.flatMap(p => p.biomarkerIds),
    ...b.patterns.flatMap(p => p.protectiveBiomarkerIds ?? []),
    ...b.cross.flatMap(c => c.biomarkerIds),
    ...b.risks.flatMap(r => r.biomarkerIds),
  ]));

  return {
    themeKey,
    title,
    variant,
    confidence: weakestConfidence(confidences),
    systems,
    riskLevel: headPattern?.riskLevel ?? null,
    shortTerm,
    longTerm,
    connection,
    biomarkerTiles: headPattern?.biomarkerIds ?? [],
    supportingSignals: [], // filled by caller (needs marker map)
    protectiveSignals: [], // filled by caller
    competingExplanations,
    missingEvidence,
    dontOverreact,
    actionLadder: { doNow: [], discussWithDoctor: [], recheck: null, avoid: [], escalateIf: [] }, // filled by caller
    biomarkerIds,
    temporalCompatibility,
  };
}

function fillSignalsAndActions(
  unified: UnifiedInsight,
  b: BucketSources,
  markerNameToId: Map<string, string>,
  markerIdToStatus: Map<string, string | null>,
): UnifiedInsight {
  const supportingRaw = [
    ...b.patterns.flatMap(p => p.whyWeThinkThis),
    ...b.cross.flatMap(c => c.supportingSignals),
    ...b.risks.flatMap(r => r.riskIncreasingSignals),
  ];
  const protectiveRaw = [
    ...b.patterns.flatMap(p => p.protectiveContext ?? []),
    ...b.cross.flatMap(c => c.protectiveSignals),
    ...b.risks.flatMap(r => r.protectiveSignals),
  ];

  const protectiveSignals = dedupSignalTiles(
    dedupStrings(protectiveRaw).map(s => resolveSignalTile(s, markerNameToId))
  // Hard guardrail: a marker the DB flags as atrisk cannot appear in the Protective column,
  // regardless of how the LLM categorised it.
  ).filter(t => !t.biomarkerId || markerIdToStatus.get(t.biomarkerId) !== "atrisk");
  const protectiveKeys = new Set(
    protectiveSignals.map(t => t.biomarkerId || t.label.toLowerCase().trim())
  );
  const supportingSignals = dedupSignalTiles(
    dedupStrings(supportingRaw).map(s => resolveSignalTile(s, markerNameToId))
  ).filter(t => !protectiveKeys.has(t.biomarkerId || t.label.toLowerCase().trim()));

  // Merge action ladder — pattern ladder is canonical; longevity actions append to doNow,
  // cross-system actionImplication appends to discussWithDoctor.
  const baseLadder = b.patterns[0]?.actionLadder ?? {
    doNow: [], discussWithDoctor: [], recheck: null, avoid: [], escalateIf: [],
  };
  const doNow = [...baseLadder.doNow];
  for (const r of b.risks) {
    for (const a of r.actionPlan) {
      if (!bulletAlreadyCovered(a, doNow)) doNow.push(a);
    }
  }
  const discussWithDoctor = [...baseLadder.discussWithDoctor];
  for (const c of b.cross) {
    if (c.actionImplication && !bulletAlreadyCovered(c.actionImplication, discussWithDoctor)) {
      discussWithDoctor.push(c.actionImplication);
    }
  }

  return {
    ...unified,
    supportingSignals,
    protectiveSignals,
    actionLadder: { ...baseLadder, doNow, discussWithDoctor },
  };
}

/**
 * Themes the user's own profile makes most relevant — drives ranking bonus #3.
 * Generalized from the old fertility/perimenopause-only logic: a fertility user
 * gets "fertility" because that's their goal; a performance or post-reproductive
 * user gets their own priorities. Empty for a sparse profile (no bonus, no harm).
 */
function goalRelevantThemes(profile: ClinicalContext["profile"]): Set<string> {
  const themes = new Set<string>();
  const goal = profile?.fertility_goal ?? null;
  const stage = (profile?.life_stage ?? "").toLowerCase();
  const fhx = (profile?.family_history ?? "").toLowerCase();
  if (goal && goal !== "none") themes.add("fertility");
  if (stage.includes("menopause")) themes.add("bone_muscle_longevity"); // peri/post
  if (stage.includes("performance")) { themes.add("bone_muscle_longevity"); themes.add("metabolic_health"); }
  if (stage.includes("longevity")) { themes.add("bone_muscle_longevity"); themes.add("metabolic_health"); }
  if (/cardio|heart|diabet|metaboli|cholesterol|stroke/.test(fhx)) themes.add("metabolic_health");
  return themes;
}

function scoreUnified(u: UnifiedInsight, ctx: ClinicalContext): number {
  let score = 0;

  // 1. Medical actionability: more doNow items → higher priority
  score += Math.min((u.actionLadder?.doNow?.length ?? 0) * 0.5, 2);

  // 2. Long-term risk impact
  if (u.riskLevel) score += RISK_SCORE[u.riskLevel];
  if (u.longTerm)  score += PRIORITY_RANK[u.longTerm.priority];

  // 3. Relevance to the user's ACTUAL goals / life stage (generalized — derives
  //    from this profile, not hardcoded to fertility). A fertility user still
  //    scores fertility highly because that is THEIR goal; a performance or
  //    post-reproductive user scores their own priorities highly.
  if (goalRelevantThemes(ctx.profile).has(u.themeKey)) score += 2;

  // 4. Result freshness (penalise stale/historical)
  if (u.worstFreshness === "stale")      score -= 0.5;
  if (u.worstFreshness === "historical") score -= 1;

  // 5. Confidence + combined-source bonus
  const sourceTypes = [u.shortTerm, u.connection, u.longTerm].filter(Boolean).length;
  if (sourceTypes >= 2) score += sourceTypes - 1;
  if (u.confidence === "strong") score += 1;
  if (u.confidence === "weak")   score -= 1;

  return score;
}

function rankUnified(items: UnifiedInsight[], ctx: ClinicalContext): UnifiedInsight[] {
  return [...items].sort((a, b) => scoreUnified(b, ctx) - scoreUnified(a, ctx));
}

/**
 * Group all insight sources by themeKey and return one UnifiedInsight per theme.
 *
 * Sprint U W3 — responsibility split:
 *   - Routing (which source → which theme) is delegated to `routeToTheme()` in
 *     lib/insightThemes.ts. That function is the single source of truth for the
 *     routing rules; this function does only bucketing + aggregation.
 *   - Aggregation (combining patterns + cross + risks under one theme into a
 *     UnifiedInsight) lives here.
 */
export function mergeByTheme(output: InsightOutput, ctx: ClinicalContext): UnifiedInsight[] {
  const buckets = new Map<string, BucketSources>();
  const bucket = (key: string): BucketSources => {
    if (!key) return { patterns: [], cross: [], risks: [] };
    let b = buckets.get(key);
    if (!b) { b = { patterns: [], cross: [], risks: [] }; buckets.set(key, b); }
    return b;
  };

  for (const p of output.patterns) bucket(routeToTheme(p).themeKey).patterns.push(p);
  for (const c of output.crossSystemInsights) {
    const key = routeToTheme(c).themeKey;
    if (key) bucket(key).cross.push(c);
  }
  for (const r of output.riskNarratives) {
    const key = routeToTheme(r).themeKey;
    if (key) bucket(key).risks.push(r);
  }

  const markerNameToId = buildMarkerNameToId(ctx);
  const markerIdToStatus = new Map<string, string | null>();
  for (const [id, marker] of ctx.markers) markerIdToStatus.set(id, marker.status);
  const windows = resolveWindows(getFreshnessWindowsOverride());
  const today = new Date().toISOString().slice(0, 10);
  // Freshness per marker — used to attach a worst-case score to each unified insight.
  const freshnessByMarker = new Map<string, { score: FreshnessScore; asOfDate: string }>();
  for (const s of ctx.markers.values()) {
    const cls = isVolatilityClass(s.volatilityClass) ? s.volatilityClass : null;
    freshnessByMarker.set(s.id, { score: computeFreshness(cls, s.reportDate, today, windows), asOfDate: s.reportDate });
  }
  const FRESH_RANK: Record<FreshnessScore, number> = { current: 0, recent: 1, timeless: 0, stale: 2, historical: 3 };
  const unified = [...buckets.entries()].map(([key, b]) => {
    const u = fillSignalsAndActions(buildUnified(key, b), b, markerNameToId, markerIdToStatus);
    let worst: { score: FreshnessScore; asOfDate: string } | undefined;
    for (const id of u.biomarkerIds) {
      const f = freshnessByMarker.get(id);
      if (!f) continue;
      if (!worst || FRESH_RANK[f.score] > FRESH_RANK[worst.score]) worst = f;
    }
    if (worst && (worst.score === "stale" || worst.score === "historical")) {
      u.worstFreshness = worst.score;
      u.worstFreshnessAsOfDate = worst.asOfDate;
    }
    return u;
  });

  return rankUnified(unified, ctx).slice(0, 6);
}

function persistInsight(reportId: string, output: InsightOutput): void {
  getDb().prepare(`
    INSERT OR REPLACE INTO report_insights
      (id, report_id, generated_at, model, prompt_version, content, user_acknowledged)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `).run(
    uuid(), reportId, new Date().toISOString(),
    activeLLMModel(STAGE_MODELS.stage2), INSIGHT_PROMPT_VERSION, JSON.stringify(output),
  );
}

// ── Cached retrieval ─────────────────────────────────────────────────────────

export function getCachedInsights(reportId: string): { insights: InsightOutput | null; generatedAt: string | null } {
  const row = getDb()
    .prepare("SELECT content, generated_at FROM report_insights WHERE report_id = ? AND prompt_version >= ? ORDER BY generated_at DESC LIMIT 1")
    .get(reportId, INSIGHT_PROMPT_VERSION) as { content: string; generated_at: string } | undefined;
  if (!row) return { insights: null, generatedAt: null };
  try {
    const parsed = JSON.parse(row.content) as InsightOutput;
    if (!Array.isArray(parsed.patterns)) return { insights: null, generatedAt: null };
    // Belt-and-suspenders: backfill new additive arrays so older v4 rows (pre-deploy
    // shape evolution) still satisfy the InsightOutput type.
    return {
      insights: {
        ...parsed,
        crossSystemInsights: parsed.crossSystemInsights ?? [],
        riskNarratives: parsed.riskNarratives ?? [],
        topRisks: parsed.topRisks ?? [],
        topProtectiveSignals: parsed.topProtectiveSignals ?? [],
        negativeFindings: parsed.negativeFindings ?? [],
      },
      generatedAt: row.generated_at,
    };
  } catch {
    return { insights: null, generatedAt: null };
  }
}
