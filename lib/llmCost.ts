// Per-model LLM pricing → estimated USD cost per call.
//
// Computed in the API/UI layer (not stored) so rate changes don't strand the DB.
// Rates are USD per 1M tokens. Claude rates are authoritative (per the claude-api
// reference); Gemini rates are public list prices and may need refreshing — update
// the table below when pricing changes.

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  /** Thinking/reasoning tokens. Gemini bills these at the output rate; on Gemini 3.x
   *  thinking is always on, so include them to avoid under-counting. */
  reasoningTokens?: number | null;
}

interface Rates {
  input: number;       // per 1M input tokens
  output: number;      // per 1M output tokens
  cacheRead: number;   // per 1M cache-read tokens
  cacheWrite: number;  // per 1M cache-write tokens (5-min TTL ≈ 1.25× input for Claude)
}

// Keyed by model-id prefix; longest matching prefix wins.
const PRICING: Array<{ prefix: string; rates: Rates }> = [
  { prefix: "claude-opus-4",   rates: { input: 5,    output: 25,  cacheRead: 0.5,  cacheWrite: 6.25 } },
  { prefix: "claude-sonnet-4", rates: { input: 3,    output: 15,  cacheRead: 0.3,  cacheWrite: 3.75 } },
  { prefix: "claude-haiku-4",  rates: { input: 1,    output: 5,   cacheRead: 0.1,  cacheWrite: 1.25 } },
  { prefix: "gemini-2.5-pro",   rates: { input: 1.25, output: 10,  cacheRead: 0.31, cacheWrite: 0 } },
  { prefix: "gemini-2.5-flash", rates: { input: 0.3,  output: 2.5, cacheRead: 0.075, cacheWrite: 0 } },
  // Gemini 3.5 Flash paid tier, standard (≤200K) context. Output rate includes thinking tokens.
  // (>200K context is priced higher: input 1.50 / output 9.00 — not modeled here.) Verified
  // 2026-07 at https://ai.google.dev/gemini-api/docs/pricing
  { prefix: "gemini-3.5-flash", rates: { input: 0.75, output: 4.5, cacheRead: 0.075, cacheWrite: 0 } },
];

function ratesFor(model: string | null | undefined): Rates | null {
  if (!model) return null;
  // Normalise vertex/full paths like "publishers/google/models/gemini-2.5-pro".
  const id = model.split("/").pop() ?? model;
  let best: { prefix: string; rates: Rates } | null = null;
  for (const entry of PRICING) {
    if (id.startsWith(entry.prefix) && (!best || entry.prefix.length > best.prefix.length)) best = entry;
  }
  return best?.rates ?? null;
}

/** Estimated USD cost for one call. Returns null when the model isn't priced. */
export function estimateCost(model: string | null | undefined, usage: TokenUsage): number | null {
  const rates = ratesFor(model);
  if (!rates) return null;
  const input = usage.inputTokens ?? 0;
  // Thinking tokens bill at the output rate (Gemini); usageMetadata reports them separately
  // from candidatesTokenCount, so add them to output rather than double-counting input.
  const output = (usage.outputTokens ?? 0) + (usage.reasoningTokens ?? 0);
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  return (
    (input * rates.input +
      output * rates.output +
      cacheRead * rates.cacheRead +
      cacheWrite * rates.cacheWrite) / 1_000_000
  );
}
