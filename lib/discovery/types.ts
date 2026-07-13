// Workstream G — Tier-2 exploratory discovery types (client-safe; no server-only imports).
// The research agent PROPOSES cross-entity connections; the evaluator agent GATES them;
// survivors persist as ExploratoryInsight and blend into the unified insight cards.

import type { EntityRef, EndpointType } from "../interactionTypes";

export type EvidenceTier = "established" | "emerging" | "preliminary";
export type AssocStrength = "strong" | "moderate" | "weak" | "not_applicable";
export type DiscoveryKind =
  | "outcome_link" | "protective" | "connection" | "worth_exploring" | "interaction" | "contraindication";

/** Broader than InteractionRelation — the exploratory-only relations never collide with Tier-1. */
export type DiscoveryRelation =
  | "related" | "monitors" | "may_worsen" | "may_improve"
  | "interacts_with" | "contraindicates" | "caused_by";

/** The safety relations that dedup against the Tier-1 asserted engine. */
export const SAFETY_RELATIONS: ReadonlySet<DiscoveryRelation> = new Set([
  "interacts_with", "contraindicates", "caused_by",
]);
export const SAFETY_KINDS: ReadonlySet<DiscoveryKind> = new Set(["interaction", "contraindication"]);

// Runtime enum arrays — shared by the research/evaluator coercers + tests.
export const ENDPOINT_TYPES = ["treatment_record", "treatment_catalog", "health_chapter", "biomarker", "pattern", "action", "symptom"] as const;
export const DISCOVERY_RELATIONS = ["related", "monitors", "may_worsen", "may_improve", "interacts_with", "contraindicates", "caused_by"] as const;
export const DISCOVERY_KINDS = ["outcome_link", "protective", "connection", "worth_exploring", "interaction", "contraindication"] as const;
export const EVIDENCE_TIERS = ["established", "emerging", "preliminary"] as const;
export const ASSOC_STRENGTHS = ["strong", "moderate", "weak", "not_applicable"] as const;
export const CITATION_SOURCES = ["RxNorm", "OpenFDA", "DailyMed", "SIDER", "DDInter", "MED-RT", "guideline", "other"] as const;
export const REGISTERS = ["ok", "diagnosis", "prescription"] as const;

/** Evidence rank for "keep the strongest" collapses (higher = more established). */
export const EVIDENCE_RANK: Record<EvidenceTier, number> = { established: 2, emerging: 1, preliminary: 0 };
export const ASSOC_RANK: Record<AssocStrength, number> = { strong: 3, moderate: 2, weak: 1, not_applicable: 0 };

export interface Citation {
  source: "RxNorm" | "OpenFDA" | "DailyMed" | "SIDER" | "DDInter" | "MED-RT" | "guideline" | "other";
  detail: string;
}

export interface Association {
  strength: AssocStrength;
  note: string;
}

/** A research-agent proposal (one lens, one candidate connection). */
export interface Proposal {
  a: EntityRef;
  b: EntityRef;
  relation: DiscoveryRelation;
  kind: DiscoveryKind;
  hypothesis: string;
  evidence: EvidenceTier;
  association: Association;
  citation: Citation;
}

/** An evaluator verdict, matched back to a proposal by edgeKey. */
export interface Verdict {
  a: { type: EndpointType; id: string };
  b: { type: EndpointType; id: string };
  relation: DiscoveryRelation;
  keep: boolean;
  grounded: boolean;
  register: "ok" | "diagnosis" | "prescription";
  adjustedEvidence: EvidenceTier;
  claimKey: string;
  reason: string;
}

/**
 * A persisted / blended exploratory insight (survivor of the evaluator + dedup).
 * Rendered ONLY by <ExploratoryElement> — never as a red flag or an avoid action.
 */
export interface ExploratoryInsight {
  id: string;
  edgeKey: string;
  claimKey: string;
  a: EntityRef;
  b: EntityRef;
  relation: DiscoveryRelation;
  kind: DiscoveryKind;
  hypothesis: string;
  evidence: EvidenceTier;
  association: Association;
  citation: Citation;
  /** routeToTheme() bucket for card placement; null → the standalone "Worth exploring" band. */
  themeKey: string | null;
}

// ── Observability — the deterministic reduce's keep/drop decision log ────────
// (Workstream G tracing) Every proposal that enters the reduce produces exactly
// one terminal DiscoveryDecision, so a run's log answers "why was this kept/dropped".

/** Which layer of the reduce decided a proposal's fate. */
export type DecisionStage = "tier1_dedup" | "evaluator_gate" | "pair_dedup" | "semantic_dedup";

/** One keep/drop decision for a single proposal — the "why" behind a discovery. */
export interface DiscoveryDecision {
  edgeKey: string;
  a: { type: string; id: string; label?: string };
  b: { type: string; id: string; label?: string };
  relation: string;
  kind: string;
  stage: DecisionStage;
  disposition: "kept" | "dropped";
  /** Machine-readable reason code (e.g. "tier1_superseded", "register_diagnosis", "safety_preliminary"). */
  reason: string;
  /** The evaluator's free-text rationale (gate drops) or the winner it collapsed into (semantic dupes). */
  detail?: string;
  claimKey?: string;
  evidence?: EvidenceTier;
}

export type DiscoveryLensId = "L1" | "L2" | "L3" | "L4" | "L5";

export interface DiscoveryLens {
  id: DiscoveryLensId;
  /** The per-lens `focus` string injected into the shared RESEARCH_PROMPT's user message. */
  focus: string;
  /** true → part of the async baseline (L1–L4); false → manual deep pass only (L5). */
  baseline: boolean;
}
