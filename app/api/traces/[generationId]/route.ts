import { NextResponse } from "next/server";
import { getTracesByGeneration, type TraceRow, type TraceInputRow } from "@/lib/db";
import { estimateCost } from "@/lib/llmCost";

export type TraceDetailRow = TraceRow & TraceInputRow & { est_cost_usd: number | null };

export async function GET(_req: Request, { params }: { params: Promise<{ generationId: string }> }) {
  const { generationId } = await params;
  const rows = getTracesByGeneration(generationId).map((t): TraceDetailRow => ({
    ...t,
    est_cost_usd: estimateCost(t.resolved_model ?? t.model_used, {
      inputTokens: t.input_tokens,
      outputTokens: t.output_tokens,
      cacheReadTokens: t.cache_read_tokens,
      cacheWriteTokens: t.cache_write_tokens,
      reasoningTokens: t.reasoning_tokens,
    }),
  }));
  return NextResponse.json(rows);
}
