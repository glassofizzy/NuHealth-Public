import { createHash, randomUUID } from "crypto";
import { insertTrace, insertTraceInput, isInsightTracingEnabled } from "./db";
import type { LLMMetrics } from "./aiProvider";

export function promptHash(systemPrompt: string): string {
  return createHash("sha256").update(systemPrompt).digest("hex").slice(0, 16);
}

export function newGenerationId(): string {
  return randomUUID();
}

export interface TraceOptions {
  generationId: string;
  reportId: string | null;
  /** Insights pipeline stages are numeric (1–4); other LLM calls use a string label
   *  (e.g. "vaccine_extraction" — Sprint 24-V; "judge" — Stage 6, Workstream C;
   *  "discovery_research"/"discovery_evaluator" — Tier-2 discovery agents, Workstream G;
   *  "treatment_explorer_research"/"treatment_explorer_evaluator" — Treatment Explorer)
   *  stored in the same `stage` column. */
  stage: 1 | 2 | 3 | 4 | "vaccine_extraction" | "judge" | "discovery_research" | "discovery_evaluator"
    | "treatment_explorer_research" | "treatment_explorer_evaluator"
    | "drug_library_enrich" | "procedure_library_enrich";
  patternId?: string;
  systemPrompt: string;
  userMessage: string;
  /** Output budget requested for this call (null = provider default). */
  maxTokens?: number | null;
  /** CMS prompt version, when the prompt store exposes one (else prompt_hash is the version key). */
  promptVersion?: number | null;
}

/** A trace callback that also exposes the trace id it will write to (for later flagging). */
export type TraceRecorder = ((metrics: LLMMetrics & { response?: string }) => void) & { traceId: string };

/**
 * Returns a callback that writes a trace row when called with LLM metrics.
 * Pass `response` alongside the metrics to store the LLM output text.
 * The returned function carries `.traceId` so the caller can later flag a
 * parse failure on the same row. Best-effort: never throws.
 */
export function makeTraceCallback(opts: TraceOptions): TraceRecorder {
  const traceId = randomUUID();
  const hash = promptHash(opts.systemPrompt);
  const record = (metrics: LLMMetrics & { response?: string }) => {
    try {
      insertTrace({
        id: traceId,
        generation_id: opts.generationId,
        report_id: opts.reportId,
        stage: opts.stage,
        pattern_id: opts.patternId ?? null,
        model_used: metrics.modelUsed,
        prompt_hash: hash,
        input_tokens: metrics.inputTokens,
        output_tokens: metrics.outputTokens,
        cache_read_tokens: metrics.cacheReadTokens,
        latency_ms: metrics.latencyMs,
        success: 1,
        error_message: null,
        response: metrics.response ?? null,
        finish_reason: metrics.finishReason,
        cache_write_tokens: metrics.cacheWriteTokens,
        total_tokens: metrics.totalTokens,
        reasoning_tokens: metrics.reasoningTokens,
        prompt_version: opts.promptVersion ?? null,
        max_tokens: opts.maxTokens ?? null,
        resolved_model: metrics.resolvedModel,
        request_id: metrics.requestId,
        refusal_safety: metrics.refusalSafety,
        fallback_from: metrics.fallbackFrom ?? null,
        fallback_reason: metrics.fallbackReason ?? null,
      });
      if (isInsightTracingEnabled()) {
        insertTraceInput(traceId, opts.systemPrompt, opts.userMessage);
      }
    } catch { /* best-effort — never block insight generation */ }
  };
  return Object.assign(record, { traceId });
}

/**
 * Write the Tier-2 discovery reduce's keep/drop decision log as a trace row
 * (Workstream G). This is NOT an LLM call — there are no metrics; the decision
 * JSON rides in `response`, so `getTracesByGeneration()` surfaces it in the
 * Traces viewer next to the discovery_research / discovery_evaluator calls.
 * Best-effort: never throws.
 */
export function writeDiscoveryDecisionTrace(opts: {
  generationId: string;
  /** Short human summary (kept/dropped counts + reason breakdown). */
  summary: string;
  /** Total proposals that entered the reduce (before dedup). */
  proposed: number;
  /** The full per-proposal decision log (serialised into `response`). */
  decisions: unknown;
}): void {
  try {
    insertTrace({
      id: randomUUID(),
      generation_id: opts.generationId,
      report_id: null,
      stage: "discovery_decision",
      pattern_id: null,
      model_used: null,
      prompt_hash: promptHash("discovery_decision"),
      input_tokens: null,
      output_tokens: null,
      cache_read_tokens: null,
      latency_ms: 0,
      success: 1,
      error_message: null,
      response: JSON.stringify({ summary: opts.summary, proposed: opts.proposed, decisions: opts.decisions }),
      finish_reason: null,
      cache_write_tokens: null,
      total_tokens: null,
      reasoning_tokens: null,
      prompt_version: null,
      max_tokens: null,
      resolved_model: null,
      request_id: null,
      refusal_safety: null,
      fallback_from: null,
      fallback_reason: null,
    });
  } catch { /* best-effort — never block discovery */ }
}

/**
 * Write a failure trace row when callLLM throws.
 * Best-effort: never throws.
 */
export function writeFailureTrace(opts: TraceOptions, error: unknown): void {
  try {
    insertTrace({
      id: randomUUID(),
      generation_id: opts.generationId,
      report_id: opts.reportId,
      stage: opts.stage,
      pattern_id: opts.patternId ?? null,
      model_used: null,
      prompt_hash: promptHash(opts.systemPrompt),
      input_tokens: null,
      output_tokens: null,
      cache_read_tokens: null,
      latency_ms: 0,
      success: 0,
      error_message: error instanceof Error ? error.message : String(error),
      response: null,
      finish_reason: null,
      cache_write_tokens: null,
      total_tokens: null,
      reasoning_tokens: null,
      prompt_version: opts.promptVersion ?? null,
      max_tokens: opts.maxTokens ?? null,
      resolved_model: null,
      request_id: null,
      refusal_safety: null,
      fallback_from: null,
      fallback_reason: null,
    });
  } catch { /* ignore */ }
}
