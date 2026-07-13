// Client-side shapes of the supplement-library + dosage-insight API responses,
// shared by the treatment drawer (cards) and the list row's insight dot.

export interface DosageInsight {
  alert_level: "ok" | "info" | "caution" | "warning";
  summary: string;
  explanation: string;
  absorption_note: string | null;
  form_note: string | null;
  factors_considered: string[];
  generated_at: string;
  dose_snapshot: string;
  schedule_snapshot: string;
  context_hash?: string;
}

export interface DosageAlert {
  level: "ok" | "info" | "caution" | "warning";
  reason: string;
  context_hash: string;
  computed_at: string;
}

export type InsightResult =
  | { type: "insight"; data: DosageInsight }
  | { type: "rx" }
  | { type: "pending" }
  | { type: "no_lm" }
  | { type: "error"; message: string };

export interface LibraryEntry {
  id: string;
  compound: string;
  rda_display: string | null;
  ul_display: string | null;
  ul_mg: number | null;
  absorption_window_mg: number | null;
  forms: string;
  form_recommendation: string | null;
  use_cases: string;
  intake_guidance: string;
  synergies: string;
  antagonists: string;
  contraindications: string;
  brand_alerts: string;
  enrichment_reviewed: number;
}

export interface DoseGuideline {
  label: string | null;
  kind: "rda" | "ai" | "general" | "repletion" | "maintenance" | "therapeutic" | "performance";
  evidence: "strong" | "moderate" | "weak" | "emerging";
  dose_min: number | null;
  dose_max: number | null;
  dose_per_kg: number | null;
  unit: "mg" | "mcg" | "IU" | "g";
  ul: number | null;
  protocol_phase: "loading" | "maintenance" | null;
  protocol_note: string | null;
  rationale: string | null;
}

export interface MatchedDosing {
  baseline: DoseGuideline | null;
  situational: DoseGuideline[];
  protocol: DoseGuideline[];
  suppressedLowConfidence: number;
}

/** Columns stored as JSON strings server-side arrive as strings or arrays. */
export function parseArr<T>(v: string | T[] | null | undefined): T[] {
  if (Array.isArray(v)) return v;
  if (v == null) return [];
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
}
