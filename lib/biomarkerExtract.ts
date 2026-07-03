import { isLLMEnabled } from "./aiProvider";
import { extractStructured, parseLLMJson, type ExtractOutcome } from "./extractDocument";
import {
  TEXT_EXTRACTION_PROMPT,
  EXTRACTION_PROMPT,
  biomarkerCoerce,
  biomarkerFallback,
  runOllamaExtraction,
  type ExtractionResponse,
} from "./ollama";

/**
 * Biomarker (lab report) extraction — wires the shared extractStructured pipeline to the
 * biomarker domain (prompt + coerce + deterministic fallback). When no cloud LLM is
 * configured it falls back to local Ollama (no PII gate; nothing leaves the device).
 *
 * Returns the shared ExtractOutcome union: { ok } | { geminiAuthError } | { needsConsent }.
 */
export async function extractBiomarkers(
  input: { filePath?: string; text?: string },
  opts?: { forceClaude?: boolean; consent?: boolean },
): Promise<ExtractOutcome<ExtractionResponse>> {
  if (isLLMEnabled()) {
    return extractStructured<ExtractionResponse>({
      filePath: input.filePath,
      text: input.text,
      textPrompt: TEXT_EXTRACTION_PROMPT,
      visionPrompt: TEXT_EXTRACTION_PROMPT,
      coerce: biomarkerCoerce,
      fallback: biomarkerFallback,
      isEmpty: r => (r.results?.length ?? 0) === 0,
      forceClaude: opts?.forceClaude,
      consent: opts?.consent,
    });
  }

  // No cloud provider → local Ollama only.
  const raw = await runOllamaExtraction(
    input.text !== undefined ? { text: input.text } : { filePath: input.filePath },
    EXTRACTION_PROMPT,
    TEXT_EXTRACTION_PROMPT,
  );
  return { ok: true, result: biomarkerCoerce(parseLLMJson(raw)) };
}
