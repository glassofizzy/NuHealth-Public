/**
 * Tests for:
 *   1. GeminiAuthError class contract
 *   2. Provider availability flags (isClaudeEnabled / isGeminiEnabled)
 *   3. callLLMVision routing with forceClaude option
 *   4. Clipboard paste file-type filter predicate
 *
 * These tests do NOT hit real APIs.  callLLMVision is exercised only through
 * paths that short-circuit before any network call (null-return when no
 * provider is configured, or when forceClaude is true but Claude is absent).
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { GeminiAuthError, isAuthError, isClaudeEnabled, isGeminiEnabled, verifyGeminiAuth } from "../aiProvider";

// verifyGeminiAuth dynamically imports google-auth-library — intercept it so the
// preflight tests below never touch the network.
const { mockGetAccessToken } = vi.hoisted(() => ({ mockGetAccessToken: vi.fn() }));
vi.mock("google-auth-library", () => ({
  GoogleAuth: class { getAccessToken = mockGetAccessToken; },
}));

// ── isAuthError classification ───────────────────────────────────────────────
//
// Determines whether a provider error surfaces the re-auth / "Use Claude" CTA
// (geminiAuthError: true) or a dead-end generic error banner.

describe("isAuthError", () => {
  it("classifies a rejected credential (invalid_grant) as auth", () => {
    expect(isAuthError('{"error":"invalid_grant"}')).toBe(true);
  });

  it("classifies a 401 / unauthorized as auth", () => {
    expect(isAuthError("Request failed with status 401 Unauthorized")).toBe(true);
  });

  it("classifies a failure to reach the OAuth token endpoint as auth", () => {
    // Transient DNS/network EAI_AGAIN — still blocks Gemini auth, so the UI
    // should offer re-auth / Claude rather than a generic error.
    expect(
      isAuthError("request to https://oauth2.googleapis.com/token failed, reason: Try again"),
    ).toBe(true);
  });

  it("does NOT classify an unrelated network/parse error as auth", () => {
    expect(isAuthError("Empty Vertex AI vision response")).toBe(false);
    expect(isAuthError("Gemini Vision response truncated (hit output token limit)")).toBe(false);
  });
});

// ── GeminiAuthError class ────────────────────────────────────────────────────

describe("GeminiAuthError", () => {
  it("is instanceof both Error and GeminiAuthError", () => {
    const err = new GeminiAuthError("invalid_grant");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(GeminiAuthError);
  });

  it("has name 'GeminiAuthError'", () => {
    expect(new GeminiAuthError("x").name).toBe("GeminiAuthError");
  });

  it("preserves the original message", () => {
    const msg = '{"error":"invalid_grant","error_description":"reauth related error (invalid_rapt)"}';
    expect(new GeminiAuthError(msg).message).toBe(msg);
  });

  it("is distinguishable from generic Error via instanceof", () => {
    const auth = new GeminiAuthError("expired");
    const generic = new Error("network error");
    expect(auth instanceof GeminiAuthError).toBe(true);
    expect(generic instanceof GeminiAuthError).toBe(false);
  });

  it("can be caught and re-thrown without losing type", () => {
    let caught: unknown;
    try {
      throw new GeminiAuthError("expired");
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof GeminiAuthError).toBe(true);
    expect((caught as GeminiAuthError).message).toBe("expired");
  });
});

// ── Provider availability flags ──────────────────────────────────────────────

describe("isClaudeEnabled", () => {
  const _orig = process.env.ANTHROPIC_API_KEY;
  afterEach(() => {
    _orig !== undefined
      ? (process.env.ANTHROPIC_API_KEY = _orig)
      : delete process.env.ANTHROPIC_API_KEY;
  });

  it("returns true when ANTHROPIC_API_KEY is set", () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-key";
    expect(isClaudeEnabled()).toBe(true);
  });

  it("returns false when ANTHROPIC_API_KEY is absent", () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(isClaudeEnabled()).toBe(false);
  });

  it("returns false for empty string", () => {
    process.env.ANTHROPIC_API_KEY = "";
    expect(isClaudeEnabled()).toBe(false);
  });
});

describe("isGeminiEnabled", () => {
  const _orig = process.env.GOOGLE_CLOUD_PROJECT;
  afterEach(() => {
    _orig !== undefined
      ? (process.env.GOOGLE_CLOUD_PROJECT = _orig)
      : delete process.env.GOOGLE_CLOUD_PROJECT;
  });

  it("returns true when GOOGLE_CLOUD_PROJECT is set", () => {
    process.env.GOOGLE_CLOUD_PROJECT = "my-gcp-project";
    expect(isGeminiEnabled()).toBe(true);
  });

  it("returns false when GOOGLE_CLOUD_PROJECT is absent", () => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    expect(isGeminiEnabled()).toBe(false);
  });

  it("returns false for empty string", () => {
    process.env.GOOGLE_CLOUD_PROJECT = "";
    expect(isGeminiEnabled()).toBe(false);
  });
});

// ── verifyGeminiAuth preflight ───────────────────────────────────────────────
//
// The ADC preflight lets a route learn "Gemini would fail on auth" BEFORE firing a
// background run (fireDiscovery on treatment add) whose GeminiAuthError nobody
// would see. "auth" → the route returns { geminiAuthError, claudeAvailable } and
// the client shows the reauth CTA; "unknown" → proceed as normal (never block a
// treatment add on a transient network hiccup).

describe("verifyGeminiAuth", () => {
  const _proj = process.env.GOOGLE_CLOUD_PROJECT;
  afterEach(() => {
    _proj !== undefined
      ? (process.env.GOOGLE_CLOUD_PROJECT = _proj)
      : delete process.env.GOOGLE_CLOUD_PROJECT;
    mockGetAccessToken.mockReset();
  });

  it("returns 'unknown' when Gemini is not configured (nothing to preflight)", async () => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    expect(await verifyGeminiAuth()).toBe("unknown");
    expect(mockGetAccessToken).not.toHaveBeenCalled();
  });

  it("returns 'ok' when a token is issued", async () => {
    process.env.GOOGLE_CLOUD_PROJECT = "test-project";
    mockGetAccessToken.mockResolvedValue("ya29.token");
    expect(await verifyGeminiAuth()).toBe("ok");
  });

  it("returns 'auth' when the grant is rejected (invalid_rapt)", async () => {
    process.env.GOOGLE_CLOUD_PROJECT = "test-project";
    mockGetAccessToken.mockRejectedValue(
      new Error('{"error":"invalid_grant","error_description":"reauth related error (invalid_rapt)"}'),
    );
    expect(await verifyGeminiAuth()).toBe("auth");
  });

  it("returns 'auth' when no token comes back", async () => {
    process.env.GOOGLE_CLOUD_PROJECT = "test-project";
    mockGetAccessToken.mockResolvedValue(null);
    expect(await verifyGeminiAuth()).toBe("auth");
  });

  it("returns 'unknown' on a non-auth failure", async () => {
    process.env.GOOGLE_CLOUD_PROJECT = "test-project";
    mockGetAccessToken.mockRejectedValue(new Error("socket hang up"));
    expect(await verifyGeminiAuth()).toBe("unknown");
  });

  it("returns 'unknown' when the token fetch exceeds the timeout", async () => {
    process.env.GOOGLE_CLOUD_PROJECT = "test-project";
    mockGetAccessToken.mockImplementation(() => new Promise(() => {})); // never settles
    expect(await verifyGeminiAuth(30)).toBe("unknown");
  });
});

// ── callLLMVision routing ────────────────────────────────────────────────────
//
// Tests that forceClaude:true bypasses Gemini.  We only exercise the null-return
// branches so no real API calls are made.

describe("callLLMVision routing", () => {
  const _key = process.env.ANTHROPIC_API_KEY;
  const _proj = process.env.GOOGLE_CLOUD_PROJECT;
  afterEach(() => {
    _key !== undefined
      ? (process.env.ANTHROPIC_API_KEY = _key)
      : delete process.env.ANTHROPIC_API_KEY;
    _proj !== undefined
      ? (process.env.GOOGLE_CLOUD_PROJECT = _proj)
      : delete process.env.GOOGLE_CLOUD_PROJECT;
  });

  it("with forceClaude:true and no ANTHROPIC_API_KEY → returns null without calling Gemini", async () => {
    // Gemini is configured but forceClaude should skip it.
    process.env.GOOGLE_CLOUD_PROJECT = "test-project";
    delete process.env.ANTHROPIC_API_KEY;

    const { callLLMVision } = await import("../aiProvider");
    // forceClaude=true → skips Gemini → isClaudeEnabled() is false → null
    const result = await callLLMVision("dGVzdA==", "image/png", "extract", { forceClaude: true });
    expect(result).toBeNull();
  });

  it("without any provider configured → returns null", async () => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.ANTHROPIC_API_KEY;

    const { callLLMVision } = await import("../aiProvider");
    const result = await callLLMVision("dGVzdA==", "image/png", "extract");
    expect(result).toBeNull();
  });

  it("with forceClaude:true and no provider → returns null for PDF too", async () => {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.ANTHROPIC_API_KEY;

    const { callLLMVision } = await import("../aiProvider");
    const result = await callLLMVision("dGVzdA==", "application/pdf", "extract", { forceClaude: true });
    expect(result).toBeNull();
  });
});

// ── Clipboard paste file-type filter predicate ───────────────────────────────
//
// Mirrors the guard used in all paste useEffect handlers across the app:
//   item.kind === "file" && (item.type.startsWith("image/") || item.type === "application/pdf")

function isUploadableClipboardItem(item: { kind: string; type: string }): boolean {
  return (
    item.kind === "file" &&
    (item.type.startsWith("image/") || item.type === "application/pdf")
  );
}

describe("clipboard paste file-type filter", () => {
  // Accepted types
  it("accepts image/png (screenshot)", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "image/png" })).toBe(true);
  });

  it("accepts image/jpeg", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "image/jpeg" })).toBe(true);
  });

  it("accepts image/gif", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "image/gif" })).toBe(true);
  });

  it("accepts image/webp", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "image/webp" })).toBe(true);
  });

  it("accepts image/heic (iOS photo)", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "image/heic" })).toBe(true);
  });

  it("accepts application/pdf", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "application/pdf" })).toBe(true);
  });

  // Rejected types
  it("rejects text/plain (kind=string — normal text paste)", () => {
    expect(isUploadableClipboardItem({ kind: "string", type: "text/plain" })).toBe(false);
  });

  it("rejects text/html (copied HTML from browser)", () => {
    expect(isUploadableClipboardItem({ kind: "string", type: "text/html" })).toBe(false);
  });

  it("rejects application/zip", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "application/zip" })).toBe(false);
  });

  it("rejects application/octet-stream", () => {
    expect(isUploadableClipboardItem({ kind: "file", type: "application/octet-stream" })).toBe(false);
  });

  it("rejects kind='string' even when type is image/* (malformed item)", () => {
    expect(isUploadableClipboardItem({ kind: "string", type: "image/png" })).toBe(false);
  });

  it("rejects kind='string' even when type is application/pdf", () => {
    expect(isUploadableClipboardItem({ kind: "string", type: "application/pdf" })).toBe(false);
  });
});

// ── Text-field active guard ─────────────────────────────────────────────────
//
// Mirrors the guard in paste handlers: don't intercept when focus is on a text
// input or textarea (user is intentionally pasting text, not a file).
//
// The production code uses `instanceof HTMLTextAreaElement / HTMLInputElement`,
// which requires a DOM.  Here we test the same predicate logic using tagName +
// type string representations (no DOM globals needed).

function shouldSuppressPaste(tagName: string | null, inputType?: string): boolean {
  if (!tagName) return false;
  if (tagName === "TEXTAREA") return true;
  if (tagName === "INPUT") {
    const t = inputType ?? "text";
    return !["checkbox", "radio", "file"].includes(t);
  }
  return false;
}

describe("text-field active guard (paste suppression)", () => {
  it("suppresses for textarea", () => {
    expect(shouldSuppressPaste("TEXTAREA")).toBe(true);
  });

  it("suppresses for text input", () => {
    expect(shouldSuppressPaste("INPUT", "text")).toBe(true);
  });

  it("suppresses for email input", () => {
    expect(shouldSuppressPaste("INPUT", "email")).toBe(true);
  });

  it("suppresses for search input", () => {
    expect(shouldSuppressPaste("INPUT", "search")).toBe(true);
  });

  it("does NOT suppress for checkbox", () => {
    expect(shouldSuppressPaste("INPUT", "checkbox")).toBe(false);
  });

  it("does NOT suppress for radio", () => {
    expect(shouldSuppressPaste("INPUT", "radio")).toBe(false);
  });

  it("does NOT suppress for file input", () => {
    expect(shouldSuppressPaste("INPUT", "file")).toBe(false);
  });

  it("does NOT suppress when no focused element (null)", () => {
    expect(shouldSuppressPaste(null)).toBe(false);
  });

  it("does NOT suppress for div (dropzone container)", () => {
    expect(shouldSuppressPaste("DIV")).toBe(false);
  });

  it("does NOT suppress for button", () => {
    expect(shouldSuppressPaste("BUTTON")).toBe(false);
  });
});
