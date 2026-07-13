/**
 * Workstream A — Client-safe types for the general interaction/contraindication
 * engine. No server-only imports here: these shapes cross to the browser (rows,
 * drawers, banners) and are shared by the Tier-2 exploratory layer (Workstream
 * G) so Tier-1 asserted flags and Tier-2 hypotheses dedup on the SAME edge key.
 */

export type InteractionSeverity = "contra" | "warning" | "caution" | "encourage" | "info";

export type InteractionRelation =
  | "contraindicates"
  | "interacts_with"
  | "caused_by"
  | "cautions"
  | "encourages";

/** Where a flag's endpoint lives. `action` is a synthetic, non-stored subject
 *  (e.g. "statins") used by anticipatory rules that warn about a treatment the
 *  user is not currently taking. */
export type EndpointType =
  | "treatment_record"
  | "treatment_catalog"
  | "health_chapter"
  | "biomarker"
  | "pattern"
  | "action"
  | "symptom"; // NEW (Workstream G): Tier-2 exploratory endpoints; Tier-1 never emits these.

export interface EntityRef {
  type: EndpointType;
  id: string;
  label: string;
}

export type FlagSource = "rule" | "resistance" | "ddi" | "link" | "pattern";

/**
 * A bidirectional, two-endpoint edge. Renders on BOTH endpoints; the UI labels
 * the *other* side as the counterpart. `a`/`b` ordering is normalised by
 * `edgeKey` so duplicates (and Tier-1↔Tier-2 overlaps) collapse deterministically.
 */
export interface InteractionFlag {
  id: string;
  severity: InteractionSeverity;
  relation: InteractionRelation;
  a: EntityRef;
  b: EntityRef;
  title: string;
  message: string;
  ruleId: string | null;
  source: FlagSource;
  /** Presentation-only: set true when the user has dismissed this flag as
   *  not-applicable (see lib/dismissedFlags.ts). The engine never sets this. */
  dismissed?: boolean;
}

/**
 * A data-driven rule. Bespoke biomarker-threshold logic is intentionally NOT
 * modelled here (decision: generalize via patterns) — `trigger_pattern` is
 * matched against the user's context *and* their detected biomarker-pattern ids,
 * so "ferritin not low" is expressed as "pattern iron_depletion absent" upstream.
 */
export interface InteractionRule {
  id: string;
  scope_type:
    | "treatment_type"
    | "treatment_class"
    | "catalog_id"
    | "allergen"
    | "condition_pattern"
    | "flag"
    | "pattern"; // NEW (migration 47): fires on a detected biomarker-pattern id
  scope_value: string | null;
  /** Case-insensitive regex tested against joined context text + detected pattern ids. */
  trigger_pattern: string | null;
  severity: InteractionSeverity;
  flags: string[];
  description: string | null;
  /** NEW (migration 47): the treatment/action warned about when it is NOT an
   *  active entity (anticipatory rules, e.g. "statins" on a fertility context). */
  advisory_subject: string | null;
  /** NEW (migration 47): 1 = fires only if the scoped entity is active;
   *  0 = anticipatory (fires on pattern + context without the entity present). */
  requires_active: 0 | 1;
  source: "llm" | "user" | "system";
  reviewed: 0 | 1;
}

// ── Severity helpers (shared by UI + adapter) ────────────────────────────────

/** Does a severity warrant the row "!" + ATTENTION pill / a red banner. */
export function isAttentionSeverity(s: InteractionSeverity): boolean {
  return s === "contra" || s === "warning";
}

/** Severity → tone class (reuses the vaccine banner palette). */
export function severityTone(s: InteractionSeverity): "atrisk" | "borderline" | "optimal" | "muted" {
  switch (s) {
    case "contra":
    case "warning": return "atrisk";
    case "caution": return "borderline";
    case "encourage": return "optimal";
    default: return "muted";
  }
}

/**
 * Order-independent key for an edge: the two endpoints (type:id) sorted, plus
 * the relation. Tier-1 and Tier-2 producers share this so a hypothesis that
 * duplicates an asserted flag can be suppressed (Tier 1 wins). `relation` is a
 * plain `string` (not just `InteractionRelation`) so the Tier-2 discovery layer
 * can key its broader relation set (`related`/`may_improve`/…) with the SAME
 * algorithm; only safety relations ever overlap Tier-1, and those keys match.
 */
export function edgeKey(a: EntityRef, b: EntityRef, relation: string): string {
  const ends = [`${a.type}:${a.id}`, `${b.type}:${b.id}`].sort();
  return `${ends[0]}|${ends[1]}|${relation}`;
}

/** Order-independent pair key ignoring relation — for the pair-level safety guard
 *  (an asserted contra/warning on a pair suppresses ANY Tier-2 hypothesis on it). */
export function pairKey(a: EntityRef, b: EntityRef): string {
  return [`${a.type}:${a.id}`, `${b.type}:${b.id}`].sort().join("|");
}
