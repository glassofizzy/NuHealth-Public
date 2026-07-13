/**
 * Workstream G — Tier-2 exploratory discovery. Deterministic coverage (no LLM):
 * the 4-layer dedup, the evaluator post-gate, semantic (claimKey) collapse, theme
 * routing, coercion, persistence idempotency, the G3 bridge, and the read-time blend
 * (Hard Invariant: exploratory items carry no severity and never become flags).
 */

import { describe, it, expect, beforeEach } from "vitest";
import { suppressByTier1, gateAndAttach, dedupByPair, dedupSemantic, themeFor, type ScoredProposal } from "../discovery/discover";
import { subjectOf } from "../discovery/topics";
import { coerceProposals } from "../discovery/researchAgent";
import { coerceVerdicts } from "../discovery/evaluatorAgent";
import { blendExploratory } from "../discovery/blend";
import {
  upsertExploratory, getVisibleExploratory, deleteExploratoryByEdgeKeys, writeBridgeRule, getExploratoryEndpoints,
} from "../discoveryDb";
import { edgeKey, type EntityRef, type InteractionFlag, type InteractionSeverity } from "../interactionTypes";
import type { Proposal, Verdict, ExploratoryInsight, DiscoveryDecision } from "../discovery/types";
import { getDb } from "../db";
import type { InsightOutput, UnifiedInsight } from "../insights";

const ref = (type: EntityRef["type"], id: string, label = id): EntityRef => ({ type, id, label });
const flag = (a: EntityRef, b: EntityRef, relation: string, severity: InteractionSeverity = "warning"): InteractionFlag =>
  ({ id: "f", severity, relation: relation as InteractionFlag["relation"], a, b, title: "", message: "", ruleId: null, source: "rule" });
const prop = (over: Partial<Proposal> = {}): Proposal => ({
  a: ref("treatment_record", "t1", "Rosuvastatin"), b: ref("biomarker", "ldl", "LDL"),
  relation: "interacts_with", kind: "interaction", hypothesis: "h", evidence: "established",
  association: { strength: "strong", note: "" }, citation: { source: "DailyMed", detail: "d" }, ...over,
});
const verdict = (p: Proposal, over: Partial<Verdict> = {}): Verdict => ({
  a: { type: p.a.type, id: p.a.id }, b: { type: p.b.type, id: p.b.id }, relation: p.relation,
  keep: true, grounded: true, register: "ok", adjustedEvidence: "established", claimKey: "c", reason: "", ...over,
});

describe("suppressByTier1 (layers 1–2)", () => {
  it("collapses exact-edge duplicates", () => {
    expect(suppressByTier1([prop(), prop()], [])).toHaveLength(1);
  });
  it("drops a proposal whose edgeKey matches a Tier-1 flag", () => {
    const t1 = [flag(ref("treatment_record", "t1"), ref("biomarker", "ldl"), "interacts_with")];
    expect(suppressByTier1([prop()], t1)).toHaveLength(0);
  });
  it("drops any proposal on a pair with a Tier-1 contra flag, regardless of relation", () => {
    const p = prop({ relation: "related", kind: "connection", b: ref("health_chapter", "c1", "Pregnancy") });
    const t1 = [flag(ref("treatment_record", "t1"), ref("health_chapter", "c1"), "contraindicates", "contra")];
    expect(suppressByTier1([p], t1)).toHaveLength(0);
  });
  it("keeps an unrelated proposal", () => {
    const t1 = [flag(ref("treatment_record", "tX"), ref("biomarker", "hdl"), "interacts_with")];
    expect(suppressByTier1([prop()], t1)).toHaveLength(1);
  });
});

describe("gateAndAttach (evaluator post-gate)", () => {
  it("keeps a passing proposal and attaches adjustedEvidence + claimKey", () => {
    const p = prop();
    const out = gateAndAttach([p], [verdict(p, { adjustedEvidence: "emerging", claimKey: "bone" })]);
    expect(out).toHaveLength(1);
    expect(out[0].adjustedEvidence).toBe("emerging");
    expect(out[0].claimKey).toBe("bone");
  });
  it("drops diagnosis / prescription register, ungrounded, and keep:false", () => {
    const p = prop();
    expect(gateAndAttach([p], [verdict(p, { register: "diagnosis" })])).toHaveLength(0);
    expect(gateAndAttach([p], [verdict(p, { register: "prescription" })])).toHaveLength(0);
    expect(gateAndAttach([p], [verdict(p, { grounded: false })])).toHaveLength(0);
    expect(gateAndAttach([p], [verdict(p, { keep: false })])).toHaveLength(0);
  });
  it("keeps a confident established statement (not dropped for being assertive)", () => {
    const p = prop({ kind: "outcome_link", relation: "may_improve" });
    expect(gateAndAttach([p], [verdict(p, { adjustedEvidence: "established" })])).toHaveLength(1);
  });
  it("drops a safety-kind proposal at preliminary evidence", () => {
    const p = prop({ kind: "contraindication", relation: "contraindicates" });
    expect(gateAndAttach([p], [verdict(p, { adjustedEvidence: "preliminary" })])).toHaveLength(0);
  });
  it("drops a proposal with no matching verdict (conservative)", () => {
    expect(gateAndAttach([prop()], [])).toHaveLength(0);
  });
});

describe("dedupSemantic (layer 3 — crux)", () => {
  it("collapses different endpoints/wording sharing a claimKey, keeping the strongest", () => {
    const a: ScoredProposal = { ...prop({ a: ref("biomarker", "vitd"), b: ref("pattern", "bone_mineral_axis"), relation: "related", kind: "connection", evidence: "emerging", association: { strength: "moderate", note: "" } }), adjustedEvidence: "emerging", claimKey: "bone_mineral_density_risk" };
    const b: ScoredProposal = { ...prop({ a: ref("biomarker", "ca"), b: ref("health_chapter", "osteo"), relation: "related", kind: "worth_exploring", evidence: "established", association: { strength: "strong", note: "" } }), adjustedEvidence: "established", claimKey: "bone_mineral_density_risk" };
    const out = dedupSemantic([a, b]);
    expect(out).toHaveLength(1);
    expect(out[0].adjustedEvidence).toBe("established");
  });
});

describe("dedupByPair (layer 3a — same-pair backstop)", () => {
  const scored = (over: Partial<Proposal>, adjustedEvidence: Proposal["evidence"], claimKey: string): ScoredProposal =>
    ({ ...prop(over), adjustedEvidence, claimKey });

  it("merges same-pair + same-direction items the evaluator left under different claimKeys, keeping the strongest", () => {
    const a = scored({ a: ref("treatment_record", "lup", "Depot Lupron"), b: ref("biomarker", "fib", "Fibroids"), relation: "may_improve", kind: "outcome_link", association: { strength: "moderate", note: "" } }, "emerging", "lupron_shrinks_fibroids_a");
    const b = scored({ a: ref("treatment_record", "lup", "Depot Lupron"), b: ref("biomarker", "fib", "Fibroids"), relation: "may_improve", kind: "outcome_link", association: { strength: "strong", note: "" } }, "established", "lupron_shrinks_fibroids_b");
    const out = dedupByPair([a, b]);
    expect(out).toHaveLength(1);
    expect(out[0].adjustedEvidence).toBe("established");
  });

  it("preserves distinct effects on different endpoints (different pairKey)", () => {
    const fsh = scored({ a: ref("treatment_record", "lup", "Depot Lupron"), b: ref("biomarker", "fsh", "FSH"), relation: "may_improve", kind: "outcome_link" }, "established", "k1");
    const e2 = scored({ a: ref("treatment_record", "lup", "Depot Lupron"), b: ref("biomarker", "e2", "Estradiol"), relation: "may_improve", kind: "outcome_link" }, "established", "k2");
    expect(dedupByPair([fsh, e2])).toHaveLength(2);
  });

  it("never merges opposing directions on the same pair", () => {
    const up = scored({ a: ref("treatment_record", "t", "X"), b: ref("biomarker", "m", "M"), relation: "may_improve", kind: "outcome_link" }, "established", "k1");
    const down = scored({ a: ref("treatment_record", "t", "X"), b: ref("biomarker", "m", "M"), relation: "may_worsen", kind: "connection" }, "established", "k2");
    expect(dedupByPair([up, down])).toHaveLength(2);
  });

  it("logs a pair_duplicate drop for the collapsed loser, and no kept decision (non-terminal)", () => {
    const weak = scored({ a: ref("treatment_record", "lup", "Depot Lupron"), b: ref("biomarker", "fib", "Fibroids"), relation: "may_improve", kind: "outcome_link", association: { strength: "moderate", note: "" } }, "emerging", "a");
    const strong = scored({ a: ref("treatment_record", "lup", "Depot Lupron"), b: ref("biomarker", "fib", "Fibroids"), relation: "may_improve", kind: "outcome_link", association: { strength: "strong", note: "" } }, "established", "b");
    const d: DiscoveryDecision[] = [];
    dedupByPair([weak, strong], d);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ stage: "pair_dedup", disposition: "dropped", reason: "pair_duplicate" });
    expect(d[0].detail).toContain("collapsed into");
  });
});

describe("subjectOf (band grouping)", () => {
  const ins = (over: Partial<Proposal>): ExploratoryInsight =>
    ({ id: "x", edgeKey: "e", claimKey: "c", themeKey: null, ...prop(over) });

  it("groups a treatment endpoint under the medication name (rank 0)", () => {
    const s = subjectOf(ins({ a: ref("treatment_record", "lup", "Depot Lupron"), b: ref("biomarker", "fib", "Fibroids") }));
    expect(s.label).toBe("Depot Lupron");
    expect(s.rank).toBe(0);
  });

  it("routes biomarker endpoints to a coarse clinical topic (rank 1)", () => {
    expect(subjectOf(ins({ a: ref("biomarker", "afc", "AFC"), b: ref("pattern", "ovarian_reserve", "reserve") })).key).toBe("ovarian_reserve");
    expect(subjectOf(ins({ a: ref("biomarker", "utv", "Uterine volume"), b: ref("biomarker", "fib", "Fibroids") })).key).toBe("uterus_adenomyosis_fibroids");
    expect(subjectOf(ins({ a: ref("biomarker", "ldl", "LDL cholesterol"), b: ref("biomarker", "apob", "apoB") })).key).toBe("lipids_cardiovascular");
  });

  it("falls back to an endpoint label when no topic matches (rank 2)", () => {
    const s = subjectOf(ins({ a: ref("biomarker", "zzz", "Zonulin"), b: ref("symptom", "sx", "bloating") }));
    expect(s.rank).toBe(2);
  });
});

describe("decision log (observability — why a hypothesis was kept/dropped)", () => {
  it("suppressByTier1 records the precise drop reason and omits survivors", () => {
    const d1: DiscoveryDecision[] = [];
    expect(suppressByTier1([prop(), prop()], [], d1)).toHaveLength(1); // second is an exact dup
    expect(d1).toHaveLength(1);                                        // only the dropped dup is logged
    expect(d1[0]).toMatchObject({ stage: "tier1_dedup", disposition: "dropped", reason: "exact_duplicate" });

    const d2: DiscoveryDecision[] = [];
    suppressByTier1([prop()], [flag(ref("treatment_record", "t1"), ref("biomarker", "ldl"), "interacts_with")], d2);
    expect(d2[0].reason).toBe("tier1_superseded");

    const d3: DiscoveryDecision[] = [];
    const pairProp = prop({ relation: "related", kind: "connection", b: ref("health_chapter", "c1", "Pregnancy") });
    suppressByTier1([pairProp], [flag(ref("treatment_record", "t1"), ref("health_chapter", "c1"), "contraindicates", "contra")], d3);
    expect(d3[0].reason).toBe("tier1_contra_pair");
  });

  it("gateAndAttach records the specific gate reason and carries the evaluator's rationale", () => {
    const p = prop();
    const cases: Array<[Partial<Verdict>, string]> = [
      [{ register: "diagnosis", reason: "names a disease" }, "register_diagnosis"],
      [{ register: "prescription" }, "register_prescription"],
      [{ grounded: false }, "ungrounded"],
      [{ keep: false }, "evaluator_rejected"],
    ];
    for (const [over, reason] of cases) {
      const d: DiscoveryDecision[] = [];
      gateAndAttach([p], [verdict(p, over)], d);
      expect(d[0]).toMatchObject({ stage: "evaluator_gate", disposition: "dropped", reason });
    }
    const dSafety: DiscoveryDecision[] = [];
    const safety = prop({ kind: "contraindication", relation: "contraindicates" });
    gateAndAttach([safety], [verdict(safety, { adjustedEvidence: "preliminary" })], dSafety);
    expect(dSafety[0].reason).toBe("safety_preliminary");

    const dNone: DiscoveryDecision[] = [];
    gateAndAttach([p], [], dNone);
    expect(dNone[0].reason).toBe("not_evaluated");

    const dDetail: DiscoveryDecision[] = [];
    gateAndAttach([p], [verdict(p, { register: "diagnosis", reason: "names a disease" })], dDetail);
    expect(dDetail[0].detail).toBe("names a disease");
  });

  it("dedupSemantic logs the winner (persisted) and the collapsed dupes (claimkey_duplicate)", () => {
    const weak: ScoredProposal = { ...prop({ a: ref("biomarker", "vitd"), b: ref("pattern", "bone_axis"), relation: "related", kind: "connection", association: { strength: "moderate", note: "" } }), adjustedEvidence: "emerging", claimKey: "bone" };
    const strong: ScoredProposal = { ...prop({ a: ref("biomarker", "ca"), b: ref("health_chapter", "osteo"), relation: "related", kind: "worth_exploring", association: { strength: "strong", note: "" } }), adjustedEvidence: "established", claimKey: "bone" };
    const d: DiscoveryDecision[] = [];
    expect(dedupSemantic([weak, strong], d)).toHaveLength(1);
    const kept = d.filter(x => x.disposition === "kept");
    const dropped = d.filter(x => x.disposition === "dropped");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ reason: "persisted", evidence: "established" });
    expect(dropped[0]).toMatchObject({ stage: "semantic_dedup", reason: "claimkey_duplicate" });
    expect(dropped[0].detail).toContain("collapsed into");
  });

  it("every proposal entering the reduce yields exactly one terminal decision", () => {
    const killed = prop({ b: ref("biomarker", "ldl"), relation: "interacts_with", kind: "interaction" });
    const survivor = prop({ b: ref("biomarker", "hdl"), relation: "may_improve", kind: "outcome_link", evidence: "established" });
    const t1 = [flag(ref("treatment_record", "t1"), ref("biomarker", "ldl"), "interacts_with")]; // supersedes `killed`
    const decisions: DiscoveryDecision[] = [];
    const survivors = suppressByTier1([killed, survivor], t1, decisions);
    const verdicts = [verdict(survivor, { claimKey: "hdl_up", adjustedEvidence: "established" })];
    dedupSemantic(gateAndAttach(survivors, verdicts, decisions), decisions);
    expect(decisions).toHaveLength(2);
    expect(decisions.filter(d => d.disposition === "kept")).toHaveLength(1);
    expect(decisions.filter(d => d.disposition === "dropped")).toHaveLength(1);
  });
});

describe("themeFor (card routing)", () => {
  const markers = new Map([["ldl", { categoryId: "heart" }]]);
  it("routes a tested biomarker by its category", () => {
    expect(themeFor(ref("treatment_record", "t1"), ref("biomarker", "ldl"), markers)).toBe("heart_circulation");
  });
  it("routes a pattern endpoint by its id", () => {
    expect(themeFor(ref("pattern", "iron_depletion"), ref("symptom", "fatigue"), markers)).toBe("blood_iron_oxygen");
  });
  it("returns null for an untested marker with no themeable endpoint (→ band)", () => {
    expect(themeFor(ref("treatment_record", "t1"), ref("biomarker", "untested:ck", "Creatine kinase"), markers)).toBeNull();
  });
});

describe("coercion", () => {
  it("coerceProposals drops malformed, clamps bad enums, rejects self-edges", () => {
    const out = coerceProposals({ proposals: [
      prop(),                                                        // valid
      { ...prop(), a: null },                                        // bad endpoint → drop
      { ...prop(), relation: "nonsense", evidence: "??" },           // clamp → related/preliminary
      { ...prop(), b: ref("treatment_record", "t1") },               // self-edge → drop
    ] });
    expect(out).toHaveLength(2);
    const clamped = out[1];
    expect(clamped.relation).toBe("related");
    expect(clamped.evidence).toBe("preliminary");
  });
  it("coerceVerdicts drops keyless and defaults an unknown register to a dropped one", () => {
    const p = prop();
    const out = coerceVerdicts({ verdicts: [verdict(p, { register: "weird" as unknown as Verdict["register"] }), { a: null }] });
    expect(out).toHaveLength(1);
    expect(out[0].register).toBe("diagnosis"); // unknown → unsafe default → gate drops it
  });
});

// ── DB-backed (shared test DB, migrated to v49) ──────────────────────────────

const expl = (over: Partial<ExploratoryInsight> = {}): ExploratoryInsight => ({
  id: "x", edgeKey: "k1", claimKey: "c1",
  a: ref("treatment_record", "t1", "Rosuvastatin"), b: ref("biomarker", "ldl", "LDL"),
  relation: "may_improve", kind: "outcome_link", hypothesis: "LDL fell 47%",
  evidence: "established", association: { strength: "strong", note: "" },
  citation: { source: "DailyMed", detail: "SPL" }, themeKey: null, ...over,
});

describe("discoveryDb + blend (persistence, idempotency, invariant)", () => {
  beforeEach(() => {
    const db = getDb();
    db.prepare("DELETE FROM exploratory_insights").run();
    db.prepare("DELETE FROM interaction_rules WHERE id LIKE 'disc_%'").run();
  });

  it("upserts by edge_key — a re-run does not duplicate", () => {
    upsertExploratory(expl(), "gen1");
    upsertExploratory(expl({ hypothesis: "updated" }), "gen2");
    const rows = getVisibleExploratory();
    expect(rows).toHaveLength(1);
    expect(rows[0].hypothesis).toBe("updated");
  });

  it("deleteExploratoryByEdgeKeys prunes", () => {
    upsertExploratory(expl(), "gen");
    expect(deleteExploratoryByEdgeKeys(["k1"])).toBe(1);
    expect(getExploratoryEndpoints()).toHaveLength(0);
  });

  it("G3 bridge writes a reviewed=0 llm rule and is idempotent", () => {
    const id = writeBridgeRule({ catalogId: "cat_ros", triggerPattern: "Pregnancy", severity: "contra", description: "avoid in pregnancy — discuss with your doctor" });
    expect(id).toBeTruthy();
    const again = writeBridgeRule({ catalogId: "cat_ros", triggerPattern: "Pregnancy", severity: "contra", description: "x" });
    expect(again).toBe(id);
    const rows = getDb().prepare("SELECT severity, reviewed, source FROM interaction_rules WHERE id = ?").all(id) as Array<{ severity: string; reviewed: number; source: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ severity: "contra", reviewed: 0, source: "llm" });
  });

  it("blendExploratory routes to the band / card and never introduces a severity (Hard Invariant)", () => {
    upsertExploratory(expl({ edgeKey: "band1", themeKey: null }), "gen");
    upsertExploratory(expl({ edgeKey: "card1", themeKey: "heart_circulation" }), "gen");

    const heartCard = { themeKey: "heart_circulation" } as UnifiedInsight;
    const base = {
      summary: "", patterns: [], correlations: [], guardrails: [], systemNav: [],
      doctorQuestions: [], disclaimer: "", crossSystemInsights: [], riskNarratives: [],
      topRisks: [], topProtectiveSignals: [], negativeFindings: [], unifiedInsights: [heartCard],
    } as InsightOutput;

    const out = blendExploratory(base);
    expect(out.exploratoryInsights).toHaveLength(1);           // the themeless one → band
    expect(out.unifiedInsights[0].exploratory).toHaveLength(1); // the heart one → card
    // Invariant: exploratory items carry no severity / flag fields.
    const all = [...(out.exploratoryInsights ?? []), ...(out.unifiedInsights[0].exploratory ?? [])];
    for (const it of all) expect("severity" in it).toBe(false);
  });
});
