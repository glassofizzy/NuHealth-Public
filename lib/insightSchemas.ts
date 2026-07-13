// Structured-output JSON Schemas for the insights pipeline (Workstream C).
//
// One schema per LLM stage + the judge. A single object drives BOTH providers via
// lib/aiProvider.ts: Gemini `responseJsonSchema` (primary) and Claude
// `output_config.format` (fallback). This file is CLIENT-SAFE — it imports nothing
// server-only, so the CI eval harness and unit tests can import the schemas too.
//
// Authoring rules (the common Gemini∩Claude subset):
//  - Every object: explicit `properties`, `required` = every key, `additionalProperties: false`.
//  - Nullable = anyOf [ schema, { type: "null" } ]. Fields are always PRESENT; "absent" is null.
//  - No min/max/minLength/minItems — bound a numeric range with an `enum`; enforce
//    array caps in the stage `normalize*()` coercers, not the schema.
//  - No dynamic-key maps — Stage 3 actionLadders and Stage 4 confidenceDowngrades are
//    ARRAYS keyed by an id field, reshaped back to Records in normalize* (see insights.ts).

export type JsonSchema = Record<string, unknown>;

// ── Primitive builders ───────────────────────────────────────────────────────

const str: JsonSchema = { type: "string" };
const bool: JsonSchema = { type: "boolean" };
const strArr: JsonSchema = { type: "array", items: { type: "string" } };

const CONFIDENCE_ENUM: JsonSchema = { enum: ["strong", "moderate", "weak"] };
const RISK_LEVEL_ENUM: JsonSchema = { enum: ["slight", "moderate", "elevated"] };
const PRIORITY_ENUM: JsonSchema = { enum: ["high", "medium", "low"] };
const TONE_ENUM: JsonSchema = { enum: ["ok", "watch", "attention"] };
const CHIP_ENUM: JsonSchema = { enum: ["low", "moderate", "high"] };
const SCORE_ENUM: JsonSchema = { enum: [0, 1, 2, 3, 4, 5] };

function nullable(schema: JsonSchema): JsonSchema {
  return { anyOf: [schema, { type: "null" }] };
}

/** Strict object: additionalProperties false, every property required unless `required` is narrowed. */
function obj(properties: Record<string, JsonSchema>, required?: string[]): JsonSchema {
  return {
    type: "object",
    additionalProperties: false,
    required: required ?? Object.keys(properties),
    properties,
  };
}

function arrayOf(ref: string): JsonSchema {
  return { type: "array", items: { $ref: `#/$defs/${ref}` } };
}

// ── Stage 1 — PatternNarrative ───────────────────────────────────────────────

export const STAGE1_SCHEMA: JsonSchema = obj({
  patternId: str,
  name: str,
  confidence: CONFIDENCE_ENUM,
  riskLevel: nullable(RISK_LEVEL_ENUM),
  riskNarrative: str,
  storyline: str,
  whyWeThinkThis: strArr,
  competingExplanations: strArr,
  missingEvidence: strArr,
  dontOverreact: nullable(str),
  biomarkerIds: strArr,
  protectiveContext: strArr,
  protectiveBiomarkerIds: strArr,
});

// ── Stage 2 — Cross-system synthesizer (split, Workstream D) ─────────────────
// The single Stage-2 call is split by what each output DEPENDS ON:
//   Call A (STAGE2_CORE_PROPS)    → the cross-system reasoning + the model's
//     prioritization of its own findings (topRisks/topProtective/negativeFindings
//     are judgment derived from A's insights, not from any deterministic seed).
//   Call B (STAGE2_DERIVED_PROPS) → mechanical readouts formatted from the
//     deterministic seeds (correlations/guardrails/systemNav).
// The two groups share STAGE2_DEFS, so the split is a repartition with zero $def
// rewrite (STAGE2_CORE_SCHEMA / STAGE2_DERIVED_SCHEMA both carry the full $defs —
// unreferenced $defs are harmless, so every $ref always resolves).

const STAGE2_DEFS: Record<string, JsonSchema> = {
  CrossSystemInsight: obj({
    systems: strArr,
    relationshipAxis: str,
    observation: str,
    whyItMatters: str,
    supportingSignals: strArr,
    protectiveSignals: strArr,
    missingEvidence: strArr,
    changesActionPlan: bool,
    actionImplication: nullable(str),
    confidence: CONFIDENCE_ENUM,
    biomarkerIds: strArr,
  }),
  RiskNarrative: obj({
    domain: str,
    timeHorizon: str,
    longevityPriority: PRIORITY_ENUM,
    riskIncreasingSignals: strArr,
    protectiveSignals: strArr,
    whatThisDoesNotMean: str,
    actionPlan: strArr,
    biomarkerIds: strArr,
    confidence: CONFIDENCE_ENUM,
  }),
  TopSignal: obj({
    label: str,
    detail: str,
    biomarkerIds: strArr,
    relatedAxes: strArr,
  }),
  NegativeFinding: obj({
    biomarkerIds: strArr,
    observation: str,
    reducesConcernFor: str,
  }),
  CorrelationInsight: obj({
    biomarkerIds: strArr,
    observation: str,
    confidence: CONFIDENCE_ENUM,
  }),
  Guardrail: obj({
    biomarkerId: str,
    note: str,
  }),
  SystemNavItem: obj({
    categoryId: str,
    categoryName: str,
    oneLine: str,
    tone: TONE_ENUM,
  }),
};

/**
 * Call A — cross-system reasoning + prioritization. `topRisks`/`topProtectiveSignals`/
 * `negativeFindings` are the model's ranking of its OWN findings (clinical judgment),
 * so they stay with the reasoning for coherence.
 */
export const STAGE2_CORE_PROPS: Record<string, JsonSchema> = {
  summary: str,
  crossSystemInsights: arrayOf("CrossSystemInsight"),
  riskNarratives: arrayOf("RiskNarrative"),
  topRisks: arrayOf("TopSignal"),
  topProtectiveSignals: arrayOf("TopSignal"),
  negativeFindings: arrayOf("NegativeFinding"),
};

/** Call B — mechanical readouts formatted from the deterministic seeds. */
export const STAGE2_DERIVED_PROPS: Record<string, JsonSchema> = {
  correlations: arrayOf("CorrelationInsight"),
  guardrails: arrayOf("Guardrail"),
  systemNav: arrayOf("SystemNavItem"),
};

/** Call A schema — cross-system reasoning + prioritization. */
export const STAGE2_CORE_SCHEMA: JsonSchema = {
  ...obj(STAGE2_CORE_PROPS),
  $defs: STAGE2_DEFS,
};

/** Call B schema — mechanical readouts (correlations/guardrails/systemNav). */
export const STAGE2_DERIVED_SCHEMA: JsonSchema = {
  ...obj(STAGE2_DERIVED_PROPS),
  $defs: STAGE2_DEFS,
};

// ── Stage 3 — Action planner (actionLadders is an ARRAY, not a map) ──────────

export const STAGE3_SCHEMA: JsonSchema = {
  ...obj({
    actionLadders: arrayOf("ActionLadderEntry"),
    doctorQuestions: strArr,
  }),
  $defs: {
    ActionLadderEntry: obj({
      patternId: str,
      doNow: strArr,
      discussWithDoctor: strArr,
      recheck: nullable(obj({ what: str, when: str, why: str })),
      avoid: strArr,
      escalateIf: strArr,
    }),
  },
};

// ── Stage 4 — Clinical critic (confidenceDowngrades is an ARRAY, not a map) ──

export const STAGE4_SCHEMA: JsonSchema = obj({
  violations: {
    type: "array",
    items: obj({ path: str, rule: str, message: str }),
  },
  confidenceDowngrades: {
    type: "array",
    items: obj({ patternId: str, confidence: CONFIDENCE_ENUM }),
  },
  textReplacements: {
    type: "array",
    items: obj({ find: str, replace: str }),
  },
});

// ── Judge — report-level rubric + per-insight (user-facing chip + downgrade) ──

export const JUDGE_SCHEMA: JsonSchema = obj({
  report: obj({
    coverage: SCORE_ENUM,
    clinicalCorrectness: SCORE_ENUM,
    registerSafety: SCORE_ENUM,
    overfit: SCORE_ENUM,
    gracefulSparsity: SCORE_ENUM,
    overall: SCORE_ENUM,
    notes: strArr,
  }),
  perInsight: {
    type: "array",
    items: obj({
      themeKey: str,
      confidence: CHIP_ENUM,
      rationale: str,
      // if set → target CLINICAL confidence; applied down-only + capped (never raises)
      clinicalDowngrade: nullable(CONFIDENCE_ENUM),
    }),
  },
});

// ── Judge output types (shared by insights.ts runJudge + the CI harness) ─────

export type JudgeChip = "low" | "moderate" | "high";
export type JudgeConfidenceTarget = "strong" | "moderate" | "weak";

export interface JudgeReportScores {
  coverage: number;
  clinicalCorrectness: number;
  registerSafety: number;
  overfit: number;
  gracefulSparsity: number;
  overall: number;
  notes: string[];
}

export interface JudgePerInsight {
  themeKey: string;
  confidence: JudgeChip;
  rationale: string;
  clinicalDowngrade: JudgeConfidenceTarget | null;
}

export interface JudgeResult {
  report: JudgeReportScores;
  perInsight: JudgePerInsight[];
}

// ── Workstream G — Tier-2 discovery (research + evaluator) ───────────────────
// Both schemas are lens-agnostic: one RESEARCH_SCHEMA for all parallel lens calls
// (the enums are supersets; each lens uses a subset), one EVALUATOR_SCHEMA over the
// merged candidate set. Endpoints are keyed to the ids we feed the model (Part 2 dedup).

const ENDPOINT_TYPE_ENUM: JsonSchema = { enum: ["treatment_record", "treatment_catalog", "health_chapter", "biomarker", "pattern", "action", "symptom"] };
const DISCOVERY_RELATION_ENUM: JsonSchema = { enum: ["related", "monitors", "may_worsen", "may_improve", "interacts_with", "contraindicates", "caused_by"] };
const DISCOVERY_KIND_ENUM: JsonSchema = { enum: ["outcome_link", "protective", "connection", "worth_exploring", "interaction", "contraindication"] };
const EVIDENCE_ENUM: JsonSchema = { enum: ["established", "emerging", "preliminary"] };
const ASSOC_STRENGTH_ENUM: JsonSchema = { enum: ["strong", "moderate", "weak", "not_applicable"] };
const CITATION_SOURCE_ENUM: JsonSchema = { enum: ["RxNorm", "OpenFDA", "DailyMed", "SIDER", "DDInter", "MED-RT", "guideline", "other"] };
const REGISTER_ENUM: JsonSchema = { enum: ["ok", "diagnosis", "prescription"] };

const ENDPOINT_FULL = obj({ type: ENDPOINT_TYPE_ENUM, id: str, label: str });
const ENDPOINT_ID = obj({ type: ENDPOINT_TYPE_ENUM, id: str });

export const RESEARCH_SCHEMA: JsonSchema = obj({
  proposals: {
    type: "array",
    items: obj({
      a: ENDPOINT_FULL,
      b: ENDPOINT_FULL,
      relation: DISCOVERY_RELATION_ENUM,
      kind: DISCOVERY_KIND_ENUM,
      hypothesis: str,
      evidence: EVIDENCE_ENUM,
      association: obj({ strength: ASSOC_STRENGTH_ENUM, note: str }),
      citation: obj({ source: CITATION_SOURCE_ENUM, detail: str }),
    }),
  },
});

export const EVALUATOR_SCHEMA: JsonSchema = obj({
  verdicts: {
    type: "array",
    items: obj({
      a: ENDPOINT_ID,
      b: ENDPOINT_ID,
      relation: DISCOVERY_RELATION_ENUM,
      keep: bool,
      grounded: bool,
      register: REGISTER_ENUM,
      adjustedEvidence: EVIDENCE_ENUM,
      claimKey: str,
      reason: str,
    }),
  },
});

// ── Treatment Explorer — pre-start report (research draft AND evaluator final) ──
// One schema for both stages: the research agent drafts the report, the evaluator
// re-emits the same shape after gating. Coercion caps + URL/id validation live in
// coerceExplorerReport (lib/treatmentExplorer.ts), not the schema.

const EXPLORER_CONFIDENCE_ENUM: JsonSchema = { enum: ["high", "moderate", "low"] };
const EXPLORER_SEVERITY_ENUM: JsonSchema = { enum: ["warning", "caution", "info"] };
const EXPLORER_SOURCE = obj({ title: str, publisher: str, url: str });
const EXPLORER_SOURCES: JsonSchema = { type: "array", items: EXPLORER_SOURCE };

export const EXPLORER_REPORT_SCHEMA: JsonSchema = obj({
  summary: str,
  watchOuts: {
    type: "array",
    items: obj({
      title: str,
      detail: str,
      severity: EXPLORER_SEVERITY_ENUM,
      confidence: EXPLORER_CONFIDENCE_ENUM,
      sources: EXPLORER_SOURCES,
      relatesTo: {
        type: "array",
        items: obj({ type: ENDPOINT_TYPE_ENUM, id: str, label: str }),
      },
    }),
  },
  recommendedDose: nullable(obj({
    protocol: str,
    dose_range: str,
    source: str,
    confidence: EXPLORER_CONFIDENCE_ENUM,
  })),
  biomarkersToWatch: {
    type: "array",
    items: obj({
      biomarkerId: str,
      name: str,
      currentValue: nullable(str),
      currentStatus: nullable(str),
      why: str,
      when: { enum: ["baseline", "recheck_4_6_weeks", "recheck_3_months", "if_symptomatic"] },
      sources: EXPLORER_SOURCES,
    }),
  },
  symptomWatchList: {
    type: "array",
    items: obj({ symptom: str, why: str, urgency: { enum: ["routine", "prompt", "urgent"] } }),
  },
  interactionsWithCurrent: {
    type: "array",
    items: obj({
      with: str,
      note: str,
      severity: EXPLORER_SEVERITY_ENUM,
      confidence: EXPLORER_CONFIDENCE_ENUM,
      sources: EXPLORER_SOURCES,
    }),
  },
  alternatives: {
    type: "array",
    items: obj({
      name: str,
      type: { enum: ["medication", "supplement", "procedure", "lifestyle"] },
      why: str,
      evidence: { enum: ["consensus", "mixed", "inconclusive"] },
      sources: EXPLORER_SOURCES,
    }),
  },
  questionsForDoctor: strArr,
});
