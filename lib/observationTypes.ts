// Client-safe: types + constants for observation_logs (S7) — polymorphic, time-stamped
// symptom / side-effect / note entries attached to a treatment_record or health_chapter.
// Distinct from the global health_symptoms list (which feeds the insights pipeline).

export const OBSERVATION_KINDS = ["symptom", "side_effect", "note"] as const;
export type ObservationKind = typeof OBSERVATION_KINDS[number];

export const OBSERVATION_SEVERITIES = ["mild", "moderate", "severe"] as const;
export type ObservationSeverity = typeof OBSERVATION_SEVERITIES[number];

export type ObservationSubjectType = "treatment_record" | "health_chapter";

export interface ObservationLog {
  id: string;
  subject_type: ObservationSubjectType;
  subject_id: string;
  kind: ObservationKind;
  text: string;
  severity: ObservationSeverity | null;
  logged_at: string;        // YYYY-MM-DD — when the observation occurred
  duration: string | null;  // free text, e.g. "3 days", "ongoing"
  created_at: string;
}

/** Aggregate-view row: carries the subject's display label for the dashboard card. */
export interface ObservationLogView extends ObservationLog {
  subject_label: string;
}

export const OBSERVATION_KIND_LABEL: Record<ObservationKind, string> = {
  symptom: "Symptom", side_effect: "Side effect", note: "Note",
};

/** Severity → status-pill tone class (reuses the global oklch status tokens). */
export function severityTone(s: ObservationSeverity | null): string {
  if (s === "severe") return "status-atrisk";
  if (s === "moderate") return "status-borderline";
  if (s === "mild") return "status-optimal";
  return "status-na";
}
