"use client";
import { useCallback, useRef, useState } from "react";

const CONSENT_KEY = "pii-cloud-consent";

export interface ExtractionFlags {
  forceClaude?: boolean;
  consent?: boolean;
}

interface BackendResponse {
  geminiAuthError?: boolean;
  claudeAvailable?: boolean;
  needsConsent?: boolean;
  piiFields?: string[];
  error?: string;
}

export interface UseDocumentExtractionOptions<T> {
  /**
   * Perform the network request for the current attempt. Merge `flags` (forceClaude /
   * consent) into the body you send to the extract endpoint. Returns the raw Response.
   */
  request: (flags: ExtractionFlags) => Promise<Response>;
  /** Called with the parsed result on success. */
  onResult: (data: T) => void;
  /** Called with a user-facing message on a non-auth, non-consent failure. */
  onError?: (msg: string) => void;
}

/**
 * Shared extraction lifecycle for every upload surface: runs the request, then handles the
 * three shared backend outcomes — `geminiAuthError` (→ re-auth / use Claude) and
 * `needsConsent` (→ PII consent gate) — with one-tap retries. Persists "don't ask again"
 * consent in localStorage so future uploads skip the gate.
 *
 * Pair with <GeminiAuthPrompt> and <PiiConsentGate>. See the contract in CLAUDE.md.
 */
export function useDocumentExtraction<T>({ request, onResult, onError }: UseDocumentExtractionOptions<T>) {
  const [busy, setBusy] = useState(false);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const [needsConsent, setNeedsConsent] = useState(false);
  const [piiFields, setPiiFields] = useState<string[]>([]);
  const lastFlags = useRef<ExtractionFlags>({});

  const run = useCallback(async (flags: ExtractionFlags) => {
    lastFlags.current = flags;
    setBusy(true);
    setGeminiAuthError(false);
    setNeedsConsent(false);
    try {
      const res = await request(flags);
      const data = (await res.json().catch(() => ({}))) as BackendResponse & Record<string, unknown>;

      if (data.geminiAuthError) {
        setGeminiAuthError(true);
        setClaudeAvailable(Boolean(data.claudeAvailable));
        return;
      }
      if (data.needsConsent) {
        setNeedsConsent(true);
        setPiiFields(Array.isArray(data.piiFields) ? data.piiFields : []);
        return;
      }
      if (!res.ok) {
        onError?.(data.error ?? `Extraction failed (${res.status})`);
        return;
      }
      onResult(data as unknown as T);
    } catch {
      onError?.("Network error during extraction");
    } finally {
      setBusy(false);
    }
  }, [request, onResult, onError]);

  /** Kick off an extraction. Applies remembered PII consent automatically. */
  const start = useCallback((flags: ExtractionFlags = {}) => {
    const remembered = typeof window !== "undefined" && window.localStorage.getItem(CONSENT_KEY) === "1";
    return run({ ...flags, consent: flags.consent || remembered });
  }, [run]);

  /** Re-authenticate Gemini (spawns gcloud browser login), then retry the last attempt. */
  const reauth = useCallback(async () => {
    setReauthing(true);
    setGeminiAuthError(false);
    try {
      const res = await fetch("/api/auth/gemini-reauth", { method: "POST" });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (data.ok) await run(lastFlags.current);
      else onError?.(data.error ?? "Re-authentication failed — try again.");
    } catch {
      onError?.("Could not reach gcloud. Is the Google Cloud SDK installed?");
    }
    setReauthing(false);
  }, [run, onError]);

  /** Retry the last attempt forcing the Claude provider. */
  const useClaude = useCallback(() => run({ ...lastFlags.current, forceClaude: true }), [run]);

  /** User consented at the gate → retry with consent. `remember` persists the choice. */
  const consentAndContinue = useCallback((remember: boolean) => {
    if (remember && typeof window !== "undefined") window.localStorage.setItem(CONSENT_KEY, "1");
    setNeedsConsent(false);
    return run({ ...lastFlags.current, consent: true });
  }, [run]);

  /** Dismiss the consent gate without sending. */
  const cancelConsent = useCallback(() => setNeedsConsent(false), []);

  return {
    busy,
    geminiAuthError,
    claudeAvailable,
    reauthing,
    needsConsent,
    piiFields,
    start,
    reauth,
    useClaude,
    consentAndContinue,
    cancelConsent,
  };
}
