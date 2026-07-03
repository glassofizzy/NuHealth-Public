/**
 * extractStructured — the shared LLM-first extraction pipeline.
 * Covers: LLM-first ordering, deterministic fallback on failure/empty, Gemini auth
 * surfacing, and robust JSON parsing. The provider layer is mocked.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../aiProvider", () => {
  class GeminiAuthError extends Error {
    constructor(msg: string) { super(msg); this.name = "GeminiAuthError"; }
  }
  return {
    GeminiAuthError,
    isLLMEnabled: vi.fn(() => true),
    isClaudeEnabled: vi.fn(() => true),
    callLLM: vi.fn(),
    callLLMVision: vi.fn(),
  };
});

import { extractStructured, parseLLMJson } from "../extractDocument";
import { callLLM, GeminiAuthError } from "../aiProvider";

interface Res { results: unknown[] }
const coerce = (p: unknown): Res => p as Res;
const isEmpty = (r: Res) => r.results.length === 0;

beforeEach(() => vi.clearAllMocks());

describe("parseLLMJson", () => {
  it("parses fenced JSON, trailing prose, and arrays", () => {
    expect(parseLLMJson("```json\n{\"a\":1}\n```")).toEqual({ a: 1 });
    expect(parseLLMJson('Here you go: {"a":1} thanks')).toEqual({ a: 1 });
    expect(parseLLMJson("[1, 2, 3]")).toEqual([1, 2, 3]);
  });
});

describe("extractStructured — text path (LLM-first)", () => {
  it("uses the LLM result and does NOT call the fallback when the LLM returns data", async () => {
    vi.mocked(callLLM).mockResolvedValueOnce('{"results":[{"x":1}]}');
    const fallback = vi.fn(() => ({ results: [{ from: "fallback" }] }));

    const out = await extractStructured<Res>({
      text: "Glucose 5.1", textPrompt: "p", visionPrompt: "p", coerce, isEmpty, fallback,
    });

    expect("ok" in out && out.ok).toBe(true);
    expect((out as { result: Res }).result.results).toEqual([{ x: 1 }]);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("falls back to the deterministic parser when the LLM throws a non-auth error", async () => {
    vi.mocked(callLLM).mockRejectedValueOnce(new Error("quota exceeded"));
    const fallback = vi.fn(() => ({ results: [{ from: "fallback" }] }));

    const out = await extractStructured<Res>({
      text: "Glucose 5.1", textPrompt: "p", visionPrompt: "p", coerce, isEmpty, fallback,
    });

    expect((out as { result: Res }).result.results).toEqual([{ from: "fallback" }]);
    expect(fallback).toHaveBeenCalledOnce();
  });

  it("falls back when the LLM returns zero results", async () => {
    vi.mocked(callLLM).mockResolvedValueOnce('{"results":[]}');
    const fallback = vi.fn(() => ({ results: [{ from: "fallback" }] }));

    const out = await extractStructured<Res>({
      text: "noise", textPrompt: "p", visionPrompt: "p", coerce, isEmpty, fallback,
    });

    expect((out as { result: Res }).result.results).toEqual([{ from: "fallback" }]);
  });

  it("surfaces GeminiAuthError as a structured outcome (never throws to the route)", async () => {
    vi.mocked(callLLM).mockRejectedValueOnce(new GeminiAuthError("invalid_grant"));

    const out = await extractStructured<Res>({
      text: "Glucose 5.1", textPrompt: "p", visionPrompt: "p", coerce, isEmpty,
    });

    expect(out).toEqual({ geminiAuthError: true, claudeAvailable: true });
  });
});
