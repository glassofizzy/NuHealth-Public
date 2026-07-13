import "server-only";
import { v4 as uuid } from "uuid";
import { isLLMEnabled, GeminiAuthError } from "../aiProvider";
import { buildClinicalContext, detectPatterns } from "../patterns";
import { getTreatments } from "../treatmentDb";
import { isActivelyTaken } from "../treatmentTypes";
import { getChapters } from "../healthChapterDb";
import { getActiveSymptoms, isInsightTracingEnabled } from "../db";
import { computeEntityFlags } from "../interactionFlagsService";
import { edgeKey, pairKey, isAttentionSeverity, type EntityRef, type InteractionFlag } from "../interactionTypes";
import { themeForCategory, themeForPatternId } from "../insightThemes";
import { writeDiscoveryDecisionTrace } from "../insightTracer";
import { lensesFor } from "./lenses";
import { researchOneLens } from "./researchAgent";
import { evaluateProposals } from "./evaluatorAgent";
import { upsertExploratory, getExploratoryEndpoints, deleteExploratoryByEdgeKeys, writeBridgeRule } from "../discoveryDb";
import {
  SAFETY_KINDS, EVIDENCE_RANK, ASSOC_RANK,
  type Proposal, type Verdict, type ExploratoryInsight, type EvidenceTier,
  type DiscoveryDecision, type DecisionStage,
} from "./types";

export type ScoredProposal = Proposal & { adjustedEvidence: EvidenceTier; claimKey: string };

// ── Pure helpers (exported for deterministic tests — no LLM) ─────────────────
//
// Each helper accepts an optional `decisions` sink; when supplied it records ONE
// terminal DiscoveryDecision per proposal it disposes of (dropped here, or — in the
// last layer — kept). Together the three layers account for every proposal exactly
// once, so the log answers "why was each hypothesis kept or dropped". Omitting the
// sink leaves behaviour untouched (the deterministic-test call sites pass nothing).

function decisionOf(
  p: { a: EntityRef; b: EntityRef; relation: Proposal["relation"]; kind: Proposal["kind"] },
  stage: DecisionStage,
  disposition: "kept" | "dropped",
  reason: string,
  extra?: { detail?: string; claimKey?: string; evidence?: EvidenceTier },
): DiscoveryDecision {
  return {
    edgeKey: edgeKey(p.a, p.b, p.relation),
    a: { type: p.a.type, id: p.a.id, label: p.a.label },
    b: { type: p.b.type, id: p.b.id, label: p.b.label },
    relation: p.relation, kind: p.kind, stage, disposition, reason, ...extra,
  };
}

/** Layers 1–2: collapse exact edge dupes, then drop anything Tier-1 already asserts. */
export function suppressByTier1(proposals: Proposal[], tier1: InteractionFlag[], decisions?: DiscoveryDecision[]): Proposal[] {
  const tier1Keys = new Set(tier1.map(f => edgeKey(f.a, f.b, f.relation)));
  const tier1ContraPairs = new Set(tier1.filter(f => isAttentionSeverity(f.severity)).map(f => pairKey(f.a, f.b)));
  const seen = new Set<string>();
  const out: Proposal[] = [];
  for (const p of proposals) {
    const k = edgeKey(p.a, p.b, p.relation);
    if (seen.has(k)) { decisions?.push(decisionOf(p, "tier1_dedup", "dropped", "exact_duplicate")); continue; }
    if (tier1Keys.has(k)) { decisions?.push(decisionOf(p, "tier1_dedup", "dropped", "tier1_superseded")); continue; }
    if (tier1ContraPairs.has(pairKey(p.a, p.b))) { decisions?.push(decisionOf(p, "tier1_dedup", "dropped", "tier1_contra_pair")); continue; }
    seen.add(k);
    out.push(p);                                     // survivor → decided in a later layer
  }
  return out;
}

/** Match verdicts back by edgeKey; apply the deterministic post-gate; attach evidence + claimKey. */
export function gateAndAttach(proposals: Proposal[], verdicts: Verdict[], decisions?: DiscoveryDecision[]): ScoredProposal[] {
  const byEdge = new Map(verdicts.map(v => [edgeKey(v.a as EntityRef, v.b as EntityRef, v.relation), v]));
  const out: ScoredProposal[] = [];
  for (const p of proposals) {
    const v = byEdge.get(edgeKey(p.a, p.b, p.relation));
    // Checks split (vs. the original combined guard) so each drop records its precise reason.
    if (!v) { decisions?.push(decisionOf(p, "evaluator_gate", "dropped", "not_evaluated")); continue; }
    if (!v.keep) { decisions?.push(decisionOf(p, "evaluator_gate", "dropped", "evaluator_rejected", { detail: v.reason })); continue; }
    if (!v.grounded) { decisions?.push(decisionOf(p, "evaluator_gate", "dropped", "ungrounded", { detail: v.reason })); continue; }
    if (v.register !== "ok") { decisions?.push(decisionOf(p, "evaluator_gate", "dropped", `register_${v.register}`, { detail: v.reason })); continue; }
    if (SAFETY_KINDS.has(p.kind) && v.adjustedEvidence === "preliminary") {
      decisions?.push(decisionOf(p, "evaluator_gate", "dropped", "safety_preliminary", { detail: v.reason, evidence: v.adjustedEvidence })); continue;
    }
    out.push({ ...p, adjustedEvidence: v.adjustedEvidence, claimKey: v.claimKey || edgeKey(p.a, p.b, p.relation) }); // → decided in dedup
  }
  return out;
}

/** Coarse direction of a relation — so the pair-collapse never merges an "improves"
 *  claim with a "worsens" one on the same entity pair. */
type Direction = "beneficial" | "adverse" | "neutral";
function directionBucket(relation: Proposal["relation"]): Direction {
  if (relation === "may_improve") return "beneficial";
  if (relation === "may_worsen" || relation === "interacts_with" || relation === "contraindicates" || relation === "caused_by") return "adverse";
  return "neutral"; // related | monitors
}

/**
 * Layer 3a (backstop): collapse items on the same entity-pair + direction bucket that the
 * evaluator failed to unify under one claimKey (e.g. three Lupron→fibroid-shrinkage cards
 * with different citations), keeping the strongest evidence/association. Distinct effects on
 * different endpoints (Lupron→FSH vs →E2) have different pairKeys and are untouched. Runs
 * BEFORE dedupSemantic, so it is non-terminal: it logs only its drops — survivors are given
 * their terminal kept/dropped decision by the claimKey layer.
 */
export function dedupByPair(items: ScoredProposal[], decisions?: DiscoveryDecision[]): ScoredProposal[] {
  const rank = (i: ScoredProposal) => EVIDENCE_RANK[i.adjustedEvidence] * 10 + ASSOC_RANK[i.association.strength];
  const keyOf = (i: ScoredProposal) => `${pairKey(i.a, i.b)}#${directionBucket(i.relation)}`;
  const best = new Map<string, ScoredProposal>();
  for (const i of items) {
    const k = keyOf(i);
    const cur = best.get(k);
    if (!cur || rank(i) > rank(cur)) best.set(k, i);
  }
  if (decisions) {
    const winners = new Set(best.values());        // reference identity — one winner per key
    for (const i of items) {
      if (winners.has(i)) continue;                // survivor → decided by the later claimKey layer
      const w = best.get(keyOf(i))!;
      decisions.push(decisionOf(i, "pair_dedup", "dropped", "pair_duplicate",
        { claimKey: i.claimKey, evidence: i.adjustedEvidence, detail: `collapsed into ${edgeKey(w.a, w.b, w.relation)}` }));
    }
  }
  return [...best.values()];
}

/** Layer 3: collapse by claimKey (semantic crux), keeping the strongest evidence/association. */
export function dedupSemantic(items: ScoredProposal[], decisions?: DiscoveryDecision[]): ScoredProposal[] {
  const best = new Map<string, ScoredProposal>();
  const rank = (i: ScoredProposal) => EVIDENCE_RANK[i.adjustedEvidence] * 10 + ASSOC_RANK[i.association.strength];
  for (const i of items) {
    const cur = best.get(i.claimKey);
    if (!cur || rank(i) > rank(cur)) best.set(i.claimKey, i);
  }
  if (decisions) {
    const winners = new Set(best.values());          // reference identity — one winner per claimKey
    for (const i of items) {
      if (winners.has(i)) {
        decisions.push(decisionOf(i, "semantic_dedup", "kept", "persisted", { claimKey: i.claimKey, evidence: i.adjustedEvidence }));
      } else {
        const w = best.get(i.claimKey)!;
        decisions.push(decisionOf(i, "semantic_dedup", "dropped", "claimkey_duplicate",
          { claimKey: i.claimKey, evidence: i.adjustedEvidence, detail: `collapsed into ${edgeKey(w.a, w.b, w.relation)}` }));
      }
    }
  }
  return [...best.values()];
}

/** One-line rollup of a decision log: kept N, dropped M (reason:count, …). */
function summarizeDecisions(decisions: DiscoveryDecision[]): string {
  const kept = decisions.filter(d => d.disposition === "kept").length;
  const byReason: Record<string, number> = {};
  for (const d of decisions) if (d.disposition === "dropped") byReason[d.reason] = (byReason[d.reason] ?? 0) + 1;
  const reasons = Object.entries(byReason).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r}:${n}`).join(", ");
  return `kept ${kept}, dropped ${decisions.length - kept}${reasons ? ` (${reasons})` : ""}`;
}

/** Route an exploratory item to a card theme: a tested biomarker's category, else a pattern endpoint. */
export function themeFor(a: EntityRef, b: EntityRef, markers: Map<string, { categoryId: string }>): string | null {
  for (const ep of [a, b]) {
    if (ep.type === "biomarker" && !ep.id.startsWith("untested:")) {
      const m = markers.get(ep.id);
      const t = m ? themeForCategory(m.categoryId) : null;
      if (t) return t;
    }
  }
  for (const ep of [a, b]) {
    if (ep.type === "pattern") { const t = themeForPatternId(ep.id); if (t) return t; }
  }
  return null;
}

function toExploratory(i: ScoredProposal, themeKey: string | null): ExploratoryInsight {
  return {
    id: uuid(),
    edgeKey: edgeKey(i.a, i.b, i.relation),
    claimKey: i.claimKey,
    a: i.a, b: i.b, relation: i.relation, kind: i.kind,
    hypothesis: i.hypothesis, evidence: i.adjustedEvidence,
    association: i.association, citation: i.citation, themeKey,
  };
}

// ── Orchestration ────────────────────────────────────────────────────────────

export interface DiscoveryRunResult {
  ok: boolean;
  reason?: string;
  /** Ties this run's rows to its traces — open /api/traces/<generationId> to inspect. */
  generationId: string;
  proposed: number;
  kept: number;
  /** Proposals dropped across the three reduce layers (dedup + evaluator gate). */
  dropped: number;
  pruned: number;
  bridged: number;
}

export async function runDiscovery(opts?: { mode?: "baseline" | "deep"; forceClaude?: boolean }): Promise<DiscoveryRunResult> {
  const mode = opts?.mode ?? "baseline";
  // "Use Claude Instead" path of the Gemini reauth CTA — skip Gemini for every call in the run.
  const forceClaude = opts?.forceClaude === true;
  const generationId = uuid();
  if (!isLLMEnabled()) return { ok: false, reason: "No LLM provider configured", generationId, proposed: 0, kept: 0, dropped: 0, pruned: 0, bridged: 0 };

  // Tracing is opt-in via the same "Insight tracing" toggle as the 6-stage pipeline.
  // When on, the research lenses + evaluator + the keep/drop decision log are persisted
  // under this generationId; the decision log is ALSO summarised to the server log always.
  const trace = isInsightTracingEnabled() ? { generationId } : undefined;
  const decisions: DiscoveryDecision[] = [];

  const ctx = buildClinicalContext();
  const patterns = detectPatterns(ctx);
  const patternIds = patterns.map(p => p.id);
  const tier1 = computeEntityFlags(patternIds);

  const treatments = getTreatments().filter(isActivelyTaken);
  const chapters = getChapters();
  const symptoms = getActiveSymptoms();

  // De-identified projection (ids/values/labels only — no notes/provider/contact fields).
  const treatmentProj = treatments.map(t => ({
    type: "treatment_record", id: t.id, label: t.label ?? t.catalog_name ?? "treatment",
    kind: t.type, class: t.class ?? null, catalogId: t.catalog_id ?? null,
  }));
  const graph = {
    profile: { sex: ctx.profile?.sex ?? null, age: ctx.age, lifeStage: ctx.profile?.life_stage ?? null },
    treatments: treatmentProj,
    chapters: chapters.map(c => ({ type: "health_chapter", id: c.id, label: c.label, domain: c.domain, allergen: c.allergy?.allergen ?? null })),
    symptoms: symptoms.map(s => ({ type: "symptom", id: s.symptom, label: s.symptom })),
    biomarkers: [...ctx.markers.values()].map(m => ({ type: "biomarker", id: m.id, name: m.name, value: m.value, unit: m.unit, status: m.status, direction: m.direction, categoryId: m.categoryId })),
    patterns: patterns.map(p => ({ type: "pattern", id: p.id, name: p.name })),
    alreadyKnown: tier1.map(f => ({ a: f.a, b: f.b, relation: f.relation })),
  };

  // MAP — parallel grounded research; a failed/empty lens is tolerated.
  const settled = await Promise.allSettled(lensesFor(mode).map(l => researchOneLens(graph, l, trace, forceClaude)));
  const proposals: Proposal[] = [];
  let authError: GeminiAuthError | null = null;
  for (const s of settled) {
    if (s.status === "fulfilled") proposals.push(...s.value);
    else {
      if (s.reason instanceof GeminiAuthError && !authError) authError = s.reason;
      console.warn("[discovery] lens failed:", s.reason);
    }
  }
  // If every lens failed on auth (nothing produced), surface it so the manual route
  // can prompt re-auth rather than silently reporting zero.
  if (proposals.length === 0 && authError) throw authError;

  let kept = 0;
  let bridged = 0;
  if (proposals.length > 0) {
    const survivors = suppressByTier1(proposals, tier1, decisions);
    const verdicts = survivors.length > 0 ? await evaluateProposals(graph, survivors, trace, forceClaude) : [];
    const deduped = dedupSemantic(dedupByPair(gateAndAttach(survivors, verdicts, decisions), decisions), decisions);

    const catalogById = new Map(treatmentProj.map(t => [t.id, t.catalogId] as const));
    for (const item of deduped) {
      const themeKey = themeFor(item.a, item.b, ctx.markers);
      upsertExploratory(toExploratory(item, themeKey), generationId);
      if (maybeBridge(item, catalogById)) bridged++;
    }
    kept = deduped.length;
  }

  // PRUNE — drop persisted rows now covered by Tier-1 or referencing a vanished entity.
  const tier1Keys = new Set(tier1.map(f => edgeKey(f.a, f.b, f.relation)));
  const tier1ContraPairs = new Set(tier1.filter(f => isAttentionSeverity(f.severity)).map(f => pairKey(f.a, f.b)));
  const validTreatment = new Set(treatments.map(t => t.id));
  const validChapter = new Set(chapters.map(c => c.id));
  const endpointGone = (type: string, id: string) =>
    (type === "treatment_record" && !validTreatment.has(id)) ||
    (type === "health_chapter" && !validChapter.has(id));
  const toDelete: string[] = [];
  for (const r of getExploratoryEndpoints()) {
    const a: EntityRef = { type: r.aType as EntityRef["type"], id: r.aId, label: "" };
    const b: EntityRef = { type: r.bType as EntityRef["type"], id: r.bId, label: "" };
    if (tier1Keys.has(r.edgeKey) || tier1ContraPairs.has(pairKey(a, b)) ||
        endpointGone(r.aType, r.aId) || endpointGone(r.bType, r.bId)) {
      toDelete.push(r.edgeKey);
    }
  }
  const pruned = deleteExploratoryByEdgeKeys(toDelete);

  // OBSERVABILITY — always log a one-line rollup; persist the full keep/drop log
  // (+ per-lens research and evaluator calls) only when tracing is enabled.
  const dropped = decisions.filter(d => d.disposition === "dropped").length;
  const summary = summarizeDecisions(decisions);
  console.log(`[discovery] gen=${generationId.slice(0, 8)} mode=${mode} proposed=${proposals.length} — ${summary}`);
  if (trace) writeDiscoveryDecisionTrace({ generationId, summary, proposed: proposals.length, decisions });

  return { ok: true, generationId, proposed: proposals.length, kept, dropped, pruned, bridged };
}

/** Fire-and-forget background discovery for triggers (report/treatment/symptom arrival). */
export function fireDiscovery(mode: "baseline" | "deep" = "baseline"): void {
  runDiscovery({ mode }).catch(err => console.error("[discovery] background run threw:", err));
}

/** G3 — write an established safety discovery to interaction_rules (reviewed=0) if a treatment maps to a catalog. */
function maybeBridge(item: ScoredProposal, catalogById: Map<string, string | null>): boolean {
  if (!SAFETY_KINDS.has(item.kind) || item.adjustedEvidence !== "established") return false;
  const tEnd = item.a.type === "treatment_record" ? item.a : item.b.type === "treatment_record" ? item.b : null;
  const other = tEnd === item.a ? item.b : item.a;
  if (!tEnd) return false;
  const catalogId = catalogById.get(tEnd.id);
  if (!catalogId) return false; // no catalog mapping → display-only
  const severity = item.relation === "contraindicates" ? "contra" : item.relation === "interacts_with" ? "warning" : "caution";
  const id = writeBridgeRule({ catalogId, triggerPattern: other.label, severity, description: item.hypothesis });
  return id !== null;
}
