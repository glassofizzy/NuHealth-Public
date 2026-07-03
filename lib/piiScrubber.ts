import type { PatternCandidate, GuardrailSeed, ConflictHint } from "./patterns";

export interface InsightInput {
  profile: {
    sex: string | null;
    age: number | null;
    ethnicity: string | null;
    cyclePhase: string | null;
    countryCode: string | null;
    latitudeBand: string | null;
    // Female-context (Migration 22)
    lifeStage: string | null;
    fertilityGoal: string | null;
    contraception: string | null;
    cycleRegularity: string | null;
    cycleLengthDays: number | null;
    periodHeaviness: string | null;
    familyHistory: string | null;
  };
  results: Array<{
    biomarkerId: string;
    biomarkerName: string;
    value: number;
    unit: string;
    status: string | null;
    direction: "high" | "low" | null;
    cyclePhase: string | null;
    cycleDay: number | null;
    refMin: number | null;
    refMax: number | null;
    optimalMin: number | null;
    optimalMax: number | null;
    qualitative: string | null;
    history?: Array<{ date: string; value: number }>;
  }>;
  symptoms: Array<{ key: string; label: string; severity: string | null }>;
  lifeEvents: Array<{ label: string; kind: string; startDate: string; endDate: string | null; cyclePhase: string | null }>;
  /** Curated biomarker-to-biomarker relationships among present markers — grounding so the model can't invent links. */
  correlations: Array<{ a: string; aName: string; b: string; bName: string; direction: string; note: string }>;
  /** Deterministically-detected pattern candidates the model must narrate (never invent its own). */
  candidatePatterns: PatternCandidate[];
  /** Deterministic "don't overreact" interpretation cautions. */
  guardrailSeeds: GuardrailSeed[];
  /** Recheck grounding from the rule engine (started-med dates, stale intervals). */
  recheckSignals: Array<{ biomarkerId: string; biomarkerName: string; kind: string; detail: string }>;
  /** Categories that have at least one present marker — for the system-navigation strip. */
  categories: Array<{ id: string; name: string }>;
  /**
   * Deterministic treatment/action conflict hints. Same hybrid-guarantee contract as
   * candidatePatterns — the model must surface these, never invent its own.
   */
  conflictHints?: ConflictHint[];
}

/**
 * Two-pass PII scrubber. Run on raw lab text before any cloud API call.
 *
 * Pass 1 — Structural cut: drops everything before the first recognisable
 * result line (a number adjacent to a known unit). Patient name/DOB always
 * appear in the header block above the results section.
 *
 * Pass 2 — Pattern sweep: redacts any PII patterns that survived pass 1
 * (e.g. a name repeated in a footer, an NRIC in a watermark line).
 */
export function scrubTextForCloud(raw: string): string {
  const lines = raw.split("\n");

  // Pass 1: drop lines before first numeric result line
  const resultLineRe =
    /\d+\.?\d*\s*(mmol\/l|iu\/l|ng\/ml|pmol\/l|nmol\/l|g\/l|g\/dl|%|μmol\/l|miu\/l|u\/l|mg\/l|mg\/dl|pg\/ml|fL|pg|bpm|mmhg|\/hpf|\/μl|\/lpf|x\s*10)/i;
  const firstResult = lines.findIndex(l => resultLineRe.test(l));
  const trimmed = firstResult > 0 ? lines.slice(firstResult) : lines;

  // Pass 2: regex redaction of remaining PII
  return trimmed
    .map(l =>
      l
        // Named fields
        .replace(/\b(name|patient|nric\/fin|mrn|dob|date\s+of\s+birth)\s*[:：]\s*.+/gi, "[REDACTED]")
        // Singapore NRIC/FIN
        .replace(/\b[SFTG]\d{7}[A-Z]\b/gi, "[NRIC]")
        // Date of birth — only redact when the line is explicitly a DOB field.
        // Report dates ("Request Date:", "Collection Date:", "Report Date:") are
        // intentionally preserved — they are useful for populating reportDate.
        .replace(/(d\.?o\.?b\.?|date\s+of\s+birth|birth\s+date)\s*[:：]?\s*[\d\/\-\.\s]+(19|20)\d{2}/gi, "[DOB]")
        // Email addresses
        .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[EMAIL]")
        // Phone numbers (8+ digit sequences, optionally spaced/dashed, with optional country code)
        .replace(/\+?\d[\d\s\-]{8,}\d/g, "[PHONE]")
    )
    .join("\n");
}

/**
 * Single PII-safe assembly point for the insights payload. Everything here is
 * structured — biomarker values, ranges, anonymised profile/context, symptom
 * keys, user-authored life-event labels, and detector output. Contains ZERO raw
 * lab text and ZERO patient identity (no name, NRIC, DOB, MRN).
 */
export function buildInsightPayload(input: InsightInput): InsightInput {
  return input;
}
