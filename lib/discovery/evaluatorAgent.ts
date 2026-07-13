import "server-only";
import { callLLM, type LLMMetrics } from "../aiProvider";
import { parseLLMJson } from "../extractDocument";
import { EVALUATOR_SCHEMA } from "../insightSchemas";
import { makeTraceCallback, writeFailureTrace } from "../insightTracer";
import { resolveEvaluatorPrompt } from "./prompts";
import {
  ENDPOINT_TYPES, DISCOVERY_RELATIONS, EVIDENCE_TIERS, REGISTERS,
  type Proposal, type Verdict, type DiscoveryRelation, type EvidenceTier,
} from "./types";
import type { EndpointType } from "../interactionTypes";

function inSet<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(String(v)) ? (v as T) : fallback;
}

function coerceEndpointId(v: unknown): { type: EndpointType; id: string } | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const type = String(o.type);
  const id = String(o.id ?? "");
  if (!(ENDPOINT_TYPES as readonly string[]).includes(type) || !id) return null;
  return { type: type as EndpointType, id };
}

export function coerceVerdicts(parsed: unknown): Verdict[] {
  const arr = Array.isArray((parsed as { verdicts?: unknown })?.verdicts)
    ? (parsed as { verdicts: unknown[] }).verdicts : [];
  const out: Verdict[] = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const a = coerceEndpointId(o.a);
    const b = coerceEndpointId(o.b);
    if (!a || !b) continue;
    out.push({
      a, b,
      relation: inSet<DiscoveryRelation>(o.relation, DISCOVERY_RELATIONS, "related"),
      keep: o.keep === true,
      grounded: o.grounded === true,
      register: inSet(o.register, REGISTERS, "diagnosis"), // unknown → treat as unsafe (drop)
      adjustedEvidence: inSet<EvidenceTier>(o.adjustedEvidence, EVIDENCE_TIERS, "preliminary"),
      claimKey: String(o.claimKey ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80),
      reason: String(o.reason ?? "").slice(0, 200),
    });
  }
  return out;
}

const EVALUATOR_MAX_TOKENS = 16384;

/**
 * Independent evaluator gate over the merged, deduped proposal set (fresh context).
 * Returns verdicts; the caller matches them back to proposals by edgeKey and applies
 * the deterministic post-gate + semantic dedup.
 *
 * When `trace` is supplied, the call is recorded under `stage: "discovery_evaluator"`
 * so the reviewer's raw verdicts (and, when tracing is on, its input) are inspectable.
 */
export async function evaluateProposals(
  graph: Record<string, unknown>,
  proposals: Proposal[],
  trace?: { generationId: string },
  forceClaude?: boolean,
): Promise<Verdict[]> {
  if (proposals.length === 0) return [];
  const systemPrompt = resolveEvaluatorPrompt();
  const userMessage = JSON.stringify({ ...graph, proposals });
  let metrics: LLMMetrics | null = null;
  let raw: string;
  try {
    raw = await callLLM(systemPrompt, userMessage, {
      schema: EVALUATOR_SCHEMA, maxTokens: EVALUATOR_MAX_TOKENS, thinking: "low",
      forceClaude, onMetrics: m => { metrics = m; },
    });
  } catch (err) {
    if (trace) writeFailureTrace(
      { generationId: trace.generationId, reportId: null, stage: "discovery_evaluator", systemPrompt, userMessage, maxTokens: EVALUATOR_MAX_TOKENS }, err);
    throw err;
  }
  if (trace) {
    const tracer = makeTraceCallback(
      { generationId: trace.generationId, reportId: null, stage: "discovery_evaluator", systemPrompt, userMessage, maxTokens: EVALUATOR_MAX_TOKENS });
    if (metrics) tracer(Object.assign(metrics as LLMMetrics, { response: raw }));
  }
  return coerceVerdicts(parseLLMJson(raw));
}
