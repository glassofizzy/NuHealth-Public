import "server-only";
import { callLLM, type LLMMetrics } from "../aiProvider";
import { parseLLMJson } from "../extractDocument";
import { RESEARCH_SCHEMA } from "../insightSchemas";
import { makeTraceCallback, writeFailureTrace } from "../insightTracer";
import { resolveResearchPrompt } from "./prompts";
import {
  ENDPOINT_TYPES, DISCOVERY_RELATIONS, DISCOVERY_KINDS, EVIDENCE_TIERS, ASSOC_STRENGTHS, CITATION_SOURCES,
  type DiscoveryLens, type Proposal, type DiscoveryRelation, type DiscoveryKind,
  type EvidenceTier, type AssocStrength, type Citation,
} from "./types";
import type { EndpointType, EntityRef } from "../interactionTypes";

const MAX_PER_LENS = 12;

function inSet<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(String(v)) ? (v as T) : fallback;
}

function coerceEndpoint(v: unknown): EntityRef | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const type = String(o.type);
  const id = String(o.id ?? "");
  if (!(ENDPOINT_TYPES as readonly string[]).includes(type) || !id) return null;
  return { type: type as EndpointType, id, label: String(o.label ?? id) };
}

/** Validate + clamp the model's proposals; drop malformed ones. */
export function coerceProposals(parsed: unknown): Proposal[] {
  const arr = Array.isArray((parsed as { proposals?: unknown })?.proposals)
    ? (parsed as { proposals: unknown[] }).proposals : [];
  const out: Proposal[] = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const a = coerceEndpoint(o.a);
    const b = coerceEndpoint(o.b);
    if (!a || !b) continue;
    if (a.type === b.type && a.id === b.id) continue; // self-edge
    const cit = (o.citation && typeof o.citation === "object" ? o.citation : {}) as Record<string, unknown>;
    const assoc = (o.association && typeof o.association === "object" ? o.association : {}) as Record<string, unknown>;
    const citation: Citation = {
      source: inSet(cit.source, CITATION_SOURCES, "other"),
      detail: String(cit.detail ?? ""),
    };
    out.push({
      a, b,
      relation: inSet<DiscoveryRelation>(o.relation, DISCOVERY_RELATIONS, "related"),
      kind: inSet<DiscoveryKind>(o.kind, DISCOVERY_KINDS, "connection"),
      hypothesis: String(o.hypothesis ?? "").slice(0, 600),
      evidence: inSet<EvidenceTier>(o.evidence, EVIDENCE_TIERS, "preliminary"),
      association: {
        strength: inSet<AssocStrength>(assoc.strength, ASSOC_STRENGTHS, "not_applicable"),
        note: String(assoc.note ?? "").slice(0, 200),
      },
      citation,
    });
    if (out.length >= MAX_PER_LENS) break;
  }
  return out;
}

const RESEARCH_MAX_TOKENS = 16384;

/**
 * One grounded research pass for a single lens. The shared RESEARCH_PROMPT is the
 * system prompt; the lens `focus` rides in the user message alongside the graph.
 * Best-effort: a throw/empty is handled by the caller (Promise.allSettled).
 *
 * When `trace` is supplied (discovery tracing enabled), the call is recorded under
 * `stage: "discovery_research"` with the lens id as pattern_id — mirroring the
 * 6-stage pipeline so the lens prompt/response/metrics show up in the Traces viewer.
 */
export async function researchOneLens(
  graph: Record<string, unknown>,
  lens: DiscoveryLens,
  trace?: { generationId: string },
  forceClaude?: boolean,
): Promise<Proposal[]> {
  const systemPrompt = resolveResearchPrompt();
  const userMessage = JSON.stringify({ focus: lens.focus, ...graph });
  let metrics: LLMMetrics | null = null;
  let raw: string;
  try {
    raw = await callLLM(systemPrompt, userMessage, {
      useSearch: true, schema: RESEARCH_SCHEMA, maxTokens: RESEARCH_MAX_TOKENS, thinking: "low",
      forceClaude, onMetrics: m => { metrics = m; },
    });
  } catch (err) {
    if (trace) writeFailureTrace(
      { generationId: trace.generationId, reportId: null, stage: "discovery_research", patternId: lens.id, systemPrompt, userMessage, maxTokens: RESEARCH_MAX_TOKENS }, err);
    throw err;
  }
  if (trace) {
    const tracer = makeTraceCallback(
      { generationId: trace.generationId, reportId: null, stage: "discovery_research", patternId: lens.id, systemPrompt, userMessage, maxTokens: RESEARCH_MAX_TOKENS });
    if (metrics) tracer(Object.assign(metrics as LLMMetrics, { response: raw }));
  }
  return coerceProposals(parseLLMJson(raw));
}
