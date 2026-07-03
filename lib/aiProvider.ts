import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI, HarmCategory, HarmBlockThreshold } from "@google/genai";

// ── Defaults ──────────────────────────────────────────────────────────────────

const GEMINI_DEFAULT_MODEL = "gemini-2.5-flash";
const CLAUDE_DEFAULT_MODEL = "claude-sonnet-4-6";

export interface LLMMetrics {
  /** The model alias we requested (e.g. "claude-sonnet-4-6", "gemini-2.5-pro"). */
  modelUsed: string;
  /** The exact versioned model the provider actually served (Claude response.model / Gemini modelVersion). */
  resolvedModel: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  /** Reasoning/thinking tokens (Gemini thoughtsTokenCount); 0 when thinking is disabled or unavailable. */
  reasoningTokens: number;
  /** Why generation stopped: Claude stop_reason / Gemini finishReason. */
  finishReason: string;
  /** Provider request id (Claude response.id / Gemini responseId) — audit trail. */
  requestId: string | null;
  /** Compact JSON of any refusal/safety signal, else null. */
  refusalSafety: string | null;
  latencyMs: number;
  /** When Claude was used as a fallback: the provider/model first attempted. */
  fallbackFrom?: string | null;
  /** Why the primary provider failed and we fell back. */
  fallbackReason?: string | null;
}

// ── Error types ───────────────────────────────────────────────────────────────

/** Thrown when Gemini fails due to expired or missing ADC credentials. */
export class GeminiAuthError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "GeminiAuthError";
  }
}

// ── Claude ────────────────────────────────────────────────────────────────────

let _client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!_client) {
    _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return _client;
}

// Claude is enabled whenever ANTHROPIC_API_KEY is present — no separate flag needed.
export function isClaudeEnabled(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

export async function callClaude(
  systemPrompt: string,
  userContent: string,
  model = CLAUDE_DEFAULT_MODEL,
  onMetrics?: (m: LLMMetrics) => void,
  maxTokens?: number,
  schema?: Record<string, unknown>,
): Promise<string> {
  const t0 = Date.now();
  const response = await getClient().messages.create({
    model,
    // Forward the caller's budget; default well above the old hard-coded 2048,
    // which silently truncated large structured outputs (e.g. Stage 2/3 JSON).
    max_tokens: maxTokens ?? 8192,
    system: [
      {
        type: "text",
        text: systemPrompt,
        // Cache the static system prompt — saves tokens on repeated calls
        cache_control: { type: "ephemeral" },
      } as Anthropic.TextBlockParam & { cache_control: { type: "ephemeral" } },
    ],
    messages: [{ role: "user", content: userContent }],
    // Structured output (Workstream C): constrain the whole response to a json_schema.
    // Guarantees schema-valid JSON on the Claude fallback path.
    ...(schema && { output_config: { format: { type: "json_schema" as const, schema } } }),
  });

  const block = response.content[0];
  if (block.type !== "text") throw new Error(`Unexpected Claude response type: ${block.type}`);
  // Surface truncation the same way callGemini does for MAX_TOKENS — otherwise the
  // caller receives truncated JSON, fails to parse it, and the pipeline aborts with a
  // misleading "malformed JSON" instead of the real "hit the output cap" cause.
  if (response.stop_reason === "max_tokens") {
    throw new Error("Claude response truncated (hit output token limit) — raise max_tokens for this call");
  }
  const usage = response.usage as {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  const stopReason = (response.stop_reason ?? "end_turn") as string;
  const refusalSafety = stopReason === "refusal"
    ? JSON.stringify({ provider: "claude", stopReason: "refusal", details: (response as { stop_details?: unknown }).stop_details ?? null })
    : null;
  onMetrics?.({
    modelUsed: model,
    resolvedModel: response.model ?? model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    totalTokens: usage.input_tokens + usage.output_tokens,
    reasoningTokens: 0,
    finishReason: stopReason,
    requestId: response.id ?? null,
    refusalSafety,
    latencyMs: Date.now() - t0,
  });
  return block.text;
}

// ── Gemini via Vertex AI (unified @google/genai SDK, ADC auth) ────────────────
//
// Auth: Application Default Credentials — no API key needed.
// Setup (one-time): gcloud auth application-default login
//                   gcloud auth application-default set-quota-project <project-id>
// Required env var: GOOGLE_CLOUD_PROJECT (project ID string, e.g. "sandbox-447907")
// Optional env var: GOOGLE_CLOUD_LOCATION (default: us-central1)
//
// Note: { googleSearch: {} } is the correct Vertex AI tool name for web grounding.

let _genaiClient: GoogleGenAI | null = null;

function getGenAIClient(): GoogleGenAI {
  if (!_genaiClient) {
    _genaiClient = new GoogleGenAI({
      vertexai: true,
      project: process.env.GOOGLE_CLOUD_PROJECT!,
      location: process.env.GOOGLE_CLOUD_LOCATION ?? "us-central1",
    });
  }
  return _genaiClient;
}

// Gemini is enabled when a GCP project ID is configured.
// Credentials come from ADC (gcloud auth application-default login).
export function isGeminiEnabled(): boolean {
  return !!process.env.GOOGLE_CLOUD_PROJECT;
}

// Structured outputs (json_schema) on the Gemini path use the preview
// `responseJsonSchema` config field. Default ON; set INSIGHTS_STRUCTURED_GEMINI=0
// to fall back to plain JSON mode on Gemini if a deployment hits a schema-dialect
// incompatibility (the Claude fallback path keeps output_config.format regardless).
function geminiStructuredEnabled(): boolean {
  return process.env.INSIGHTS_STRUCTURED_GEMINI !== "0";
}

const SAFETY_SETTINGS = [
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT,        threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,       threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
];

export function isAuthError(msg: string): boolean {
  const m = msg.toLowerCase();
  return m.includes("invalid_grant")
    || m.includes("could not load the default credentials")
    || m.includes("unauthenticated")
    || m.includes("unauthorized")
    || m.includes("401")
    || m.includes("permission denied")
    // Failure to even reach Google's OAuth token endpoint (transient DNS/network
    // EAI_AGAIN "reason: Try again", refused connection, etc.) also blocks Gemini auth.
    // Treat it as an auth error so the UI surfaces the re-auth / "Use Claude" CTA
    // instead of a dead-end generic error banner.
    || m.includes("oauth2.googleapis.com/token");
}

async function callGemini(
  systemPrompt: string,
  userContent: string,
  options?: { useSearch?: boolean; jsonMode?: boolean; model?: string; maxTokens?: number; schema?: Record<string, unknown>; onMetrics?: (m: LLMMetrics) => void }
): Promise<string> {
  try {
    const model = options?.model ?? GEMINI_DEFAULT_MODEL;
    const tools = options?.useSearch ? [{ googleSearch: {} }] : undefined;
    // Only the Flash family can disable thinking (thinkingBudget: 0). Gemini 2.5 Pro
    // *requires* thinking and 400s on thinkingBudget: 0 ("model does not support
    // setting thinking_budget to 0") — which previously made every Pro-backed insight
    // stage fall back to Claude. Leave thinking on its dynamic default for Pro.
    const canDisableThinking = !model.includes("pro");
    const t0 = Date.now();
    const response = await getGenAIClient().models.generateContent({
      model,
      contents: userContent,
      config: {
        systemInstruction: systemPrompt,
        // Gemini writes more verbosely than Claude; 2048 caused MAX_TOKENS truncation.
        // For structured extraction (jsonMode) a large report can blow past 8192 and
        // truncate the JSON, so default to the full flash budget. When thinking can't be
        // disabled (Pro), reasoning tokens come out of this budget too — so ignore a small
        // caller cap (those are sized for Claude's output limit) and use the full budget.
        maxOutputTokens: options?.jsonMode
          ? (canDisableThinking ? (options?.maxTokens ?? 65536) : 65536)
          : (options?.maxTokens ?? 8192),
        safetySettings: SAFETY_SETTINGS,
        // jsonMode forces valid JSON output — no code fences, no prose, no // comments, no NaN.
        // Use for structured extraction tasks; omit for free-text responses (insights, enrichment).
        // Also set when schema is provided: Gemini requires responseMimeType whenever
        // responseJsonSchema is set (INVALID_ARGUMENT otherwise).
        ...((options?.jsonMode || (options?.schema && geminiStructuredEnabled())) && { responseMimeType: "application/json" }),
        // Structured output (Workstream C): a json_schema the model must satisfy. Preview
        // field; gated by INSIGHTS_STRUCTURED_GEMINI so a schema-dialect issue can be
        // disabled without breaking the Gemini path (Claude keeps its own schema).
        ...(options?.schema && geminiStructuredEnabled() && { responseJsonSchema: options.schema }),
        // Flash deducts reasoning tokens from maxOutputTokens, so disable thinking for
        // structured extraction to give the whole budget to the JSON. Pro can't disable
        // thinking, so skip this knob there (sending 0 is a hard 400 on Pro).
        ...(options?.jsonMode && canDisableThinking && { thinkingConfig: { thinkingBudget: 0 } }),
        ...(tools && { tools }),
      },
    });
    const finishReason = response.candidates?.[0]?.finishReason;
    if (finishReason === "MAX_TOKENS") {
      throw new Error("Gemini response truncated (hit output token limit) — content too large to return in one pass");
    }
    const text = response.text;
    if (!text) throw new Error("Empty Vertex AI response");
    const um = response.usageMetadata as {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
      cachedContentTokenCount?: number;
      thoughtsTokenCount?: number;
    } | undefined;
    const inputTokens = um?.promptTokenCount ?? 0;
    const outputTokens = um?.candidatesTokenCount ?? 0;
    const blockReason = (response as { promptFeedback?: { blockReason?: string } }).promptFeedback?.blockReason;
    const refusalSafety = (blockReason || (finishReason && !["STOP", "MAX_TOKENS"].includes(finishReason)))
      ? JSON.stringify({
          provider: "gemini",
          finishReason: finishReason ?? null,
          blockReason: blockReason ?? null,
          safetyRatings: response.candidates?.[0]?.safetyRatings ?? null,
        })
      : null;
    options?.onMetrics?.({
      modelUsed: model,
      resolvedModel: (response as { modelVersion?: string }).modelVersion ?? model,
      inputTokens,
      outputTokens,
      // Gemini's equivalent of Claude cache reads is cached prompt content.
      cacheReadTokens: um?.cachedContentTokenCount ?? 0,
      cacheWriteTokens: 0,
      totalTokens: um?.totalTokenCount ?? (inputTokens + outputTokens),
      reasoningTokens: um?.thoughtsTokenCount ?? 0,
      finishReason: finishReason ?? "STOP",
      requestId: (response as { responseId?: string }).responseId ?? null,
      refusalSafety,
      latencyMs: Date.now() - t0,
    });
    return text;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isAuthError(msg)) {
      console.error("[gemini] 🔑 Auth error — run: gcloud auth application-default login");
      throw new GeminiAuthError(msg); // structured type — callers can catch specifically
    }
    throw err; // non-auth error — re-throw as-is
  }
}

/** Reset the cached Gemini client so fresh ADC credentials are picked up after reauth. */
export function resetGeminiClient(): void {
  _genaiClient = null;
}

/**
 * Call Gemini Vision with a base64-encoded image or PDF.
 * Supported mimeTypes: "image/png" | "image/jpeg" | "application/pdf"
 */
async function callGeminiVision(
  base64Data: string,
  mimeType: string,
  prompt: string,
  userInstruction = "Extract all lab results from this document.",
  onMetrics?: (m: LLMMetrics) => void,
): Promise<string> {
  try {
    const t0 = Date.now();
    const response = await getGenAIClient().models.generateContent({
      model: GEMINI_DEFAULT_MODEL,
      contents: [
        { inlineData: { mimeType, data: base64Data } },
        { text: userInstruction },
      ],
      config: {
        systemInstruction: prompt,
        // A multi-page "mixed" report (labs + imaging) can exceed 8192 output tokens
        // and truncate the JSON mid-array. Give the full flash budget to the output.
        maxOutputTokens: 65536,
        // gemini-2.5-flash is a thinking model — reasoning tokens are deducted from
        // maxOutputTokens. Disable thinking so the whole budget goes to the JSON.
        thinkingConfig: { thinkingBudget: 0 },
        safetySettings: SAFETY_SETTINGS,
        // Force clean JSON output — no code fences, no prose, no thinking preamble
        responseMimeType: "application/json",
      },
    });
    // Detect truncation: a MAX_TOKENS finish reason means the JSON is cut off mid-stream
    // and will fail to parse. Surface a clear error instead of "malformed JSON".
    const finishReason = response.candidates?.[0]?.finishReason;
    if (finishReason === "MAX_TOKENS") {
      throw new Error("Gemini Vision response truncated (hit output token limit) — report too large to extract in one pass");
    }
    const text = response.text;
    if (!text) throw new Error("Empty Vertex AI vision response");
    const um = response.usageMetadata as {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
      cachedContentTokenCount?: number;
      thoughtsTokenCount?: number;
    } | undefined;
    const inputTokens = um?.promptTokenCount ?? 0;
    const outputTokens = um?.candidatesTokenCount ?? 0;
    const blockReason = (response as { promptFeedback?: { blockReason?: string } }).promptFeedback?.blockReason;
    const refusalSafety = (blockReason || (finishReason && !["STOP", "MAX_TOKENS"].includes(finishReason)))
      ? JSON.stringify({
          provider: "gemini",
          finishReason: finishReason ?? null,
          blockReason: blockReason ?? null,
          safetyRatings: response.candidates?.[0]?.safetyRatings ?? null,
        })
      : null;
    onMetrics?.({
      modelUsed: GEMINI_DEFAULT_MODEL,
      resolvedModel: (response as { modelVersion?: string }).modelVersion ?? GEMINI_DEFAULT_MODEL,
      inputTokens,
      outputTokens,
      cacheReadTokens: um?.cachedContentTokenCount ?? 0,
      cacheWriteTokens: 0,
      totalTokens: um?.totalTokenCount ?? (inputTokens + outputTokens),
      reasoningTokens: um?.thoughtsTokenCount ?? 0,
      finishReason: finishReason ?? "STOP",
      requestId: (response as { responseId?: string }).responseId ?? null,
      refusalSafety,
      latencyMs: Date.now() - t0,
    });
    return text;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isAuthError(msg)) {
      console.error("[gemini-vision] 🔑 Auth error — run: gcloud auth application-default login");
      throw new GeminiAuthError(msg);
    }
    throw err;
  }
}

async function callClaudeVision(
  base64Data: string,
  mimeType: string,
  prompt: string,
  onMetrics?: (m: LLMMetrics) => void,
): Promise<string> {
  const client = getClient();
  const model = "claude-sonnet-4-6";
  const t0 = Date.now();
  const emit = (response: {
    usage?: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
    model?: string; id?: string; stop_reason?: string | null;
  }) => {
    const usage = response.usage ?? {};
    const inputTokens = usage.input_tokens ?? 0;
    const outputTokens = usage.output_tokens ?? 0;
    const stopReason = (response.stop_reason ?? "end_turn") as string;
    onMetrics?.({
      modelUsed: model,
      resolvedModel: response.model ?? model,
      inputTokens,
      outputTokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      totalTokens: inputTokens + outputTokens,
      reasoningTokens: 0,
      finishReason: stopReason,
      requestId: response.id ?? null,
      refusalSafety: stopReason === "refusal" ? JSON.stringify({ provider: "claude", stopReason: "refusal" }) : null,
      latencyMs: Date.now() - t0,
    });
  };
  if (mimeType === "application/pdf") {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await (client.beta.messages.create as any)({
      model,
      // Large multi-page reports can exceed 8192 and truncate the JSON mid-array.
      max_tokens: 32768,
      messages: [{ role: "user", content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64Data } },
        { type: "text", text: prompt },
      ]}],
      betas: ["pdfs-2024-09-25"],
    });
    const block = response.content[0];
    if (block.type !== "text") throw new Error("Unexpected Claude vision response type");
    emit(response);
    return block.text;
  }
  const response = await client.messages.create({
    model,
    max_tokens: 32768,
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: mimeType as "image/png" | "image/jpeg" | "image/gif" | "image/webp", data: base64Data } },
      { type: "text", text: prompt },
    ]}],
  });
  const block = response.content[0];
  if (block.type !== "text") throw new Error("Unexpected Claude vision response type");
  emit(response);
  return block.text;
}

/**
 * Vision extraction via cloud LLM (Gemini preferred, Claude fallback).
 * Returns null if no vision-capable provider is configured.
 * Pass `forceClaude: true` to skip Gemini and use Claude directly.
 */
export async function callLLMVision(
  base64Data: string,
  mimeType: string,
  prompt: string,
  opts?: { forceClaude?: boolean; userInstruction?: string; onMetrics?: (m: LLMMetrics) => void }
): Promise<string | null> {
  if (!opts?.forceClaude && isGeminiEnabled()) return callGeminiVision(base64Data, mimeType, prompt, opts?.userInstruction, opts?.onMetrics);
  if (isClaudeEnabled()) return callClaudeVision(base64Data, mimeType, prompt, opts?.onMetrics);
  return null;
}

// ── Unified provider (Gemini preferred, Claude fallback) ──────────────────────

/** Returns true if any LLM provider is configured. */
export function isLLMEnabled(): boolean {
  return isGeminiEnabled() || isClaudeEnabled();
}

/**
 * Returns the model name that will be used by callLLM() — for DB logging.
 * Pass the same `geminiModel` you used in the call to record per-stage choices.
 */
export function activeLLMModel(geminiModel?: string): string {
  if (isGeminiEnabled()) return geminiModel ?? GEMINI_DEFAULT_MODEL;
  return CLAUDE_DEFAULT_MODEL;
}

/**
 * Call the preferred LLM provider.
 * Prefers Gemini via Vertex AI (GOOGLE_CLOUD_PROJECT) over Claude (ANTHROPIC_API_KEY).
 *
 * - Auth failures (GeminiAuthError) are re-thrown — the caller should prompt the user
 *   to re-authenticate or switch to Claude. Pass `forceClaude: true` to skip Gemini entirely.
 * - Non-auth Gemini failures (quota, network, parse) fall through silently to Claude.
 * - Pass `{ useSearch: true }` to enable Google Search grounding on Gemini
 *   (no-op when falling back to Claude, which does not support web search).
 * - Pass `geminiModel` / `claudeModel` to override the default per stage
 *   (e.g. "gemini-2.5-pro" for cross-system synthesis).
 */
export async function callLLM(
  systemPrompt: string,
  userContent: string,
  options?: {
    useSearch?: boolean;
    jsonMode?: boolean;
    forceClaude?: boolean;
    geminiModel?: string;
    claudeModel?: string;
    maxTokens?: number;
    /** json_schema the response must satisfy — Gemini responseJsonSchema + Claude output_config.format. */
    schema?: Record<string, unknown>;
    onMetrics?: (m: LLMMetrics) => void;
  }
): Promise<string> {
  // Effective Claude output budget: callers pass maxTokens for structured stages
  // (16384). For JSON without an explicit budget, default high so the Claude path
  // doesn't truncate; free-text falls back to callClaude's own default.
  const claudeMaxTokens = options?.maxTokens ?? (options?.jsonMode ? 16384 : undefined);
  let fallback: { from: string; reason: string } | undefined;

  if (!options?.forceClaude && isGeminiEnabled()) {
    try {
      return await callGemini(systemPrompt, userContent, {
        useSearch: options?.useSearch,
        jsonMode: options?.jsonMode,
        model: options?.geminiModel,
        maxTokens: options?.maxTokens,
        schema: options?.schema,
        onMetrics: options?.onMetrics,
      });
    } catch (err) {
      if (err instanceof GeminiAuthError) throw err; // surface to caller — needs user action
      const reason = err instanceof Error ? err.message : String(err);
      console.warn("[aiProvider] Gemini failed (non-auth), falling back to Claude:", reason);
      // Record the attempted provider + reason so the trace explains *why* Claude ran.
      fallback = { from: options?.geminiModel ?? GEMINI_DEFAULT_MODEL, reason };
      // fall through to Claude for quota / network / parse errors
    }
  }
  if (isClaudeEnabled()) {
    const onMetrics = options?.onMetrics;
    const wrapped = onMetrics
      ? (m: LLMMetrics) => onMetrics(fallback ? { ...m, fallbackFrom: fallback.from, fallbackReason: fallback.reason } : m)
      : undefined;
    return callClaude(systemPrompt, userContent, options?.claudeModel, wrapped, claudeMaxTokens, options?.schema);
  }
  throw new Error("No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)");
}
