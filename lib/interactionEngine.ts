import "server-only";
import type {
  InteractionFlag, InteractionRule, InteractionSeverity, InteractionRelation, EntityRef,
} from "./interactionTypes";
import { edgeKey } from "./interactionTypes";
import type { ConflictHint } from "./patterns";

/**
 * Workstream A — The general interaction/contraindication engine.
 *
 * Pure over passed-in data (the DB loader assembles the inputs), so the full
 * matcher set is unit-testable without a migration. Mirrors the structure of
 * `vaxContraindications`: evaluate rules + live signals → bidirectional flags.
 *
 * Bespoke biomarker thresholds are NOT modelled here (decision: generalize via
 * patterns). `trigger_pattern` is a case-insensitive regex tested against the
 * user's joined context text AND their detected pattern ids, so nuance like
 * "ferritin not low" is expressed upstream as "pattern iron_depletion absent".
 */

export interface ActiveTreatment {
  id: string;
  label: string;
  type: string | null;
  class?: string | null;
  catalogId?: string | null;
  flags?: string[];
  /** catalog default_interactions (normalised tokens, e.g. drug classes). */
  defaultInteractions?: string[];
  /** true when this is an antibiotic (drives resistance matching). */
  isAntibiotic?: boolean;
}

export interface ChapterInput {
  id: string;
  domain: string; // condition | infection | msk | allergy | goal | reproductive
  label: string;
  allergen?: string | null;
  avoidFlags?: string[];
  sensitivities?: { antibiotic: string; sensitivityClass: string }[];
  /** false = resolved chapter: excluded from the rule-matching context text
   *  (anticipatory rules must not fire on past conditions — parity with the
   *  retired life-event path's active-only filter) but still evaluated for
   *  allergy avoid-flags and antibiotic resistance, which stay relevant. */
  isActive?: boolean;
}

export interface ExplicitLink {
  a: EntityRef;
  b: EntityRef;
  relation: InteractionRelation;
  note?: string | null;
}

export interface EvalProfile {
  sex?: string | null;
  lifeStage?: string | null;
  fertilityGoal?: string | null;
}

/** Minimal class inference so a synonym-named treatment matches a class-scoped
 *  rule when its catalog class is null (e.g. "Spatone" → iron). Pure — lives
 *  here (not the DB loader) so the spine assembly and tests share it. */
export function inferTreatmentClass(label: string): string | null {
  const l = label.toLowerCase();
  if (/iron|ferrous|ferric|spatone/.test(l)) return "iron";
  return null;
}

/** Antibiotic detection over "class label" text (drives resistance matching).
 *  Pure — shared by the spine loader and the Treatment Explorer's synthetic
 *  treatment assembly. */
export const ANTIBIOTIC_RE =
  /antibiotic|penicillin|amoxicillin|\bcef|cephalosporin|macrolide|azithro|erythro|clarithro|quinolone|floxacin|nitrofurantoin|trimethoprim|doxycyclin|tetracyclin|metronidazole|clindamycin|vancomycin|gentamicin|\bnitro/i;

export interface EvaluateArgs {
  treatments: ActiveTreatment[];
  chapters: ChapterInput[];
  rules: InteractionRule[];
  links?: ExplicitLink[];
  profile?: EvalProfile | null;
  opts?: { detectedPatternIds?: string[]; extraContextText?: string[] };
}

const SEVERITY_RANK: Record<InteractionSeverity, number> = {
  contra: 5, warning: 4, caution: 3, encourage: 2, info: 1,
};

const lc = (s: string | null | undefined) => (s ?? "").toLowerCase();

function relationForSeverity(sev: InteractionSeverity): InteractionRelation {
  if (sev === "encourage") return "encourages";
  if (sev === "contra") return "contraindicates";
  return "cautions";
}

function mkFlag(
  a: EntityRef, b: EntityRef, severity: InteractionSeverity, relation: InteractionRelation,
  title: string, message: string, source: InteractionFlag["source"], ruleId: string | null,
): InteractionFlag {
  return { id: `${source}:${edgeKey(a, b, relation)}`, severity, relation, a, b, title, message, source, ruleId };
}

/** Build the matchable context once: joined lowercased text + detected pattern ids. */
function buildContext(args: EvaluateArgs): { text: string; patternIds: string[] } {
  const text: string[] = [];
  for (const c of args.chapters) {
    if (c.isActive === false) continue; // resolved chapters don't drive rule text
    text.push(lc(c.label)); if (c.allergen) text.push(lc(c.allergen));
  }
  for (const t of args.treatments) text.push(lc(t.label));
  const p = args.profile;
  if (p?.lifeStage) text.push(lc(p.lifeStage));
  if (p?.fertilityGoal) text.push(lc(p.fertilityGoal));
  for (const x of args.opts?.extraContextText ?? []) text.push(lc(x));
  return { text: text.join(" "), patternIds: (args.opts?.detectedPatternIds ?? []).map(lc) };
}

function triggerMatches(rule: InteractionRule, ctx: { text: string; patternIds: string[] }): boolean {
  if (!rule.trigger_pattern) return true;
  let re: RegExp;
  try { re = new RegExp(rule.trigger_pattern, "i"); } catch { return false; }
  return re.test(ctx.text) || re.test(ctx.patternIds.join(" "));
}

/** Active treatment(s) matching a rule's scope (for requires_active rules). */
function treatmentsForScope(rule: InteractionRule, treatments: ActiveTreatment[]): ActiveTreatment[] {
  const v = lc(rule.scope_value);
  if (!v) return [];
  return treatments.filter(t => {
    switch (rule.scope_type) {
      case "treatment_type": return lc(t.type) === v;
      case "treatment_class": return lc(t.class) === v || lc(t.label).includes(v);
      case "catalog_id": return lc(t.catalogId) === v;
      case "flag": return (t.flags ?? []).map(lc).includes(v);
      default: return false;
    }
  });
}

// ── Matchers ─────────────────────────────────────────────────────────────────

function allergyFlags(args: EvaluateArgs): InteractionFlag[] {
  const out: InteractionFlag[] = [];
  for (const c of args.chapters) {
    const avoid = (c.avoidFlags ?? []).map(lc);
    if (avoid.length === 0) continue;
    for (const t of args.treatments) {
      const hit = (t.flags ?? []).map(lc).filter(f => avoid.includes(f));
      if (hit.length === 0) continue;
      out.push(mkFlag(
        { type: "treatment_record", id: t.id, label: t.label },
        { type: "health_chapter", id: c.id, label: c.label },
        "contra", "contraindicates",
        `${t.label} vs ${c.allergen ?? c.label}`,
        `${t.label} carries ${hit.join(", ")} — flagged against the logged allergy "${c.allergen ?? c.label}". Discuss with your doctor.`,
        "rule", null,
      ));
    }
  }
  return out;
}

function ruleFlags(args: EvaluateArgs, ctx: { text: string; patternIds: string[] }): InteractionFlag[] {
  const out: InteractionFlag[] = [];
  const patternSet = new Set(ctx.patternIds);
  for (const rule of args.rules) {
    if (rule.reviewed !== 1) continue; // only curated rules evaluate at runtime
    if (!triggerMatches(rule, ctx)) continue;
    // Pattern exclusions (e.g. "exclude_pattern:iron_depletion" → don't warn about
    // iron overload when iron stores are actually low). Robust, order-independent.
    const excluded = rule.flags
      .filter(f => f.startsWith("exclude_pattern:"))
      .map(f => f.slice("exclude_pattern:".length).toLowerCase());
    if (excluded.some(p => patternSet.has(p))) continue;
    const rel = relationForSeverity(rule.severity);
    const title = rule.description?.slice(0, 60) ?? "Interaction";
    const message = rule.description ?? "Flagged interaction — discuss with your doctor.";

    if (rule.requires_active === 0) {
      // Anticipatory: pattern/condition present → warn about advisory_subject.
      const subject = rule.advisory_subject;
      if (!subject) continue;
      const scopeHit =
        (rule.scope_type === "pattern" && ctx.patternIds.includes(lc(rule.scope_value)))
        || (rule.scope_type === "condition_pattern" && rule.scope_value
            && new RegExp(rule.scope_value, "i").test(ctx.text));
      if (!scopeHit) continue;
      out.push(mkFlag(
        { type: "action", id: `action:${lc(subject).replace(/\s+/g, "_")}`, label: subject },
        { type: "pattern", id: lc(rule.scope_value), label: rule.scope_value ?? "context" },
        rule.severity, rel, title, message, "pattern", rule.id,
      ));
    } else {
      // Active-entity: the scoped treatment must be present. Counterpart is the
      // matching condition (if the trigger names one), else the biomarker pattern
      // the trigger matched (a meaningful edge), else a generic context node.
      const safeTest = (pat: string, s: string) => { try { return new RegExp(pat, "i").test(s); } catch { return false; } };
      const matchedPattern = rule.trigger_pattern
        ? ctx.patternIds.find(pid => safeTest(rule.trigger_pattern!, pid))
        : undefined;
      for (const t of treatmentsForScope(rule, args.treatments)) {
        const cond = args.chapters.find(c => rule.trigger_pattern && safeTest(rule.trigger_pattern, lc(c.label)));
        const b: EntityRef = cond
          ? { type: "health_chapter", id: cond.id, label: cond.label }
          : matchedPattern
            ? { type: "pattern", id: matchedPattern, label: matchedPattern }
            : { type: "pattern", id: lc(rule.scope_value) || "context", label: rule.description ?? "context" };
        out.push(mkFlag(
          { type: "treatment_record", id: t.id, label: t.label }, b,
          rule.severity, rel, title, message, "rule", rule.id,
        ));
      }
    }
  }
  return out;
}

function ddiFlags(args: EvaluateArgs): InteractionFlag[] {
  const out: InteractionFlag[] = [];
  const ts = args.treatments;
  for (let i = 0; i < ts.length; i++) {
    for (let j = i + 1; j < ts.length; j++) {
      const a = ts[i], b = ts[j];
      const aInt = (a.defaultInteractions ?? []).map(lc);
      const bInt = (b.defaultInteractions ?? []).map(lc);
      const aHitsB = aInt.some(tok => tok && (tok === lc(b.class) || lc(b.label).includes(tok)));
      const bHitsA = bInt.some(tok => tok && (tok === lc(a.class) || lc(a.label).includes(tok)));
      if (!aHitsB && !bHitsA) continue;
      out.push(mkFlag(
        { type: "treatment_record", id: a.id, label: a.label },
        { type: "treatment_record", id: b.id, label: b.label },
        "warning", "interacts_with",
        `${a.label} + ${b.label}`,
        `${a.label} and ${b.label} may interact — worth confirming with your doctor or pharmacist.`,
        "ddi", null,
      ));
    }
  }
  return out;
}

function resistanceFlags(args: EvaluateArgs): InteractionFlag[] {
  const out: InteractionFlag[] = [];
  for (const c of args.chapters) {
    for (const s of c.sensitivities ?? []) {
      if (lc(s.sensitivityClass) !== "r") continue;
      for (const t of args.treatments) {
        if (!t.isAntibiotic) continue;
        if (!lc(t.label).includes(lc(s.antibiotic)) && lc(t.class) !== lc(s.antibiotic)) continue;
        out.push(mkFlag(
          { type: "treatment_record", id: t.id, label: t.label },
          { type: "health_chapter", id: c.id, label: c.label },
          "contra", "contraindicates",
          `${t.label} resistant in ${c.label}`,
          `The organism in "${c.label}" tested resistant (R) to ${s.antibiotic} — ${t.label} may not be effective. Discuss with your doctor.`,
          "resistance", null,
        ));
      }
    }
  }
  return out;
}

function linkFlags(args: EvaluateArgs): InteractionFlag[] {
  const map: Record<string, InteractionSeverity> = {
    contraindicates: "contra", interacts_with: "warning", caused_by: "caution",
    cautions: "caution", encourages: "encourage",
  };
  return (args.links ?? []).map(l => mkFlag(
    l.a, l.b, map[l.relation] ?? "info", l.relation,
    `${l.a.label} ↔ ${l.b.label}`,
    l.note ?? `${l.a.label} and ${l.b.label} are linked (${l.relation.replace(/_/g, " ")}).`,
    "link", null,
  ));
}

// ── Entry point ──────────────────────────────────────────────────────────────

export function evaluateInteractions(args: EvaluateArgs): InteractionFlag[] {
  const ctx = buildContext(args);
  const all = [
    ...allergyFlags(args),
    ...ruleFlags(args, ctx),
    ...ddiFlags(args),
    ...resistanceFlags(args),
    ...linkFlags(args),
  ];
  // Dedup by edge key, keeping the highest-severity flag.
  const best = new Map<string, InteractionFlag>();
  for (const f of all) {
    const k = edgeKey(f.a, f.b, f.relation);
    const cur = best.get(k);
    if (!cur || SEVERITY_RANK[f.severity] > SEVERITY_RANK[cur.severity]) best.set(k, f);
  }
  return [...best.values()];
}

// ── Insights seam adapter (Workstream E) ─────────────────────────────────────

const SEVERITY_TO_CONFLICT: Record<InteractionSeverity, ConflictHint["severity"] | null> = {
  contra: "avoid", warning: "discuss", caution: "caution", encourage: null, info: null,
};

/**
 * Map flags → ConflictHint for the existing Stage-3/Critic seam. A flag whose
 * endpoint is a `pattern` carries its `patternId`; pattern-less safety hints get
 * `patternId` undefined (Workstream E makes the field optional).
 */
export function interactionFlagsToConflictHints(flags: InteractionFlag[]): ConflictHint[] {
  const hints: ConflictHint[] = [];
  for (const f of flags) {
    const severity = SEVERITY_TO_CONFLICT[f.severity];
    if (!severity) continue; // encourage/info are not conflicts
    const patternEnd = f.a.type === "pattern" ? f.a : f.b.type === "pattern" ? f.b : null;
    const action = f.a.type === "pattern" ? f.b : f.a;
    hints.push({
      patternId: patternEnd?.id,
      conflictType: f.relation === "interacts_with" ? "supplement_interaction" : "treatment_contraindication",
      treatmentOrAction: action.label,
      contraindication: f.message,
      evidence: [patternEnd ? patternEnd.label : (f.a.type === "pattern" ? f.a.label : f.b.label)],
      severity,
    });
  }
  return hints;
}
