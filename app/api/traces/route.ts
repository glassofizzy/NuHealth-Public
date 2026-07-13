import { NextResponse } from "next/server";
import { getRecentTraces, type TraceRow } from "@/lib/db";
import { estimateCost } from "@/lib/llmCost";

export type TraceListRow = TraceRow & { est_cost_usd: number | null };

function withCost(t: TraceRow): TraceListRow {
  return {
    ...t,
    est_cost_usd: estimateCost(t.resolved_model ?? t.model_used, {
      inputTokens: t.input_tokens,
      outputTokens: t.output_tokens,
      cacheReadTokens: t.cache_read_tokens,
      cacheWriteTokens: t.cache_write_tokens,
      reasoningTokens: t.reasoning_tokens,
    }),
  };
}

export async function GET() {
  const traces = getRecentTraces(300).map(withCost);
  return NextResponse.json(traces);
}
