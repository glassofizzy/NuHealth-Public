// Client-safe: no DB imports. Types + pure helpers for the Treatments pillar.
// Mirrors the catalog → record split of the vaccine vertical, generalized.
import type { LinkView } from "./entityLinkTypes";
import type { ObservationLog } from "./observationTypes";
import type { OutcomeView, RecordedOutcome } from "./outcomeTypes";
import type { InteractionFlag } from "./interactionTypes";

export const TREATMENT_TYPES = [
  "medication", "injection", "supplement", "vaccine", "procedure", "physio",
] as const;
export type TreatmentType = typeof TREATMENT_TYPES[number];

// "planned" was removed 2026-07-09 (Treatment Explorer sprint): entries are
// either ongoing treatments or Explorer candidates (treatment_explorations).
// The DB CHECK still lists 'planned' — an inert allowed value; rebuilding
// treatment_records on the live DB just to tighten it isn't worth the risk.
export const TREATMENT_STATUSES = [
  "active", "completed", "paused", "cancelled",
] as const;
export type TreatmentStatus = typeof TREATMENT_STATUSES[number];

// ── Catalog (reusable definition) ───────────────────────────────────────────
export interface TreatmentCatalog {
  id: string;
  type: TreatmentType;
  name: string;
  abbr: string | null;
  class: string | null;
  rxnorm_cui: string | null;
  about: string | null;
  formulation: string | null;
  default_side_effects: string[];
  default_interactions: string[];
  default_contraindications: string[];
  flags: string[];
  enrichment_source: string | null;
  enrichment_reviewed: number;
  sort_order: number;
}

// ── Record (a personal course / administration) ─────────────────────────────
export interface TreatmentRecord {
  id: string;
  catalog_id: string | null;
  group_id: string | null;
  type: TreatmentType;
  subtype: string | null;
  label: string;
  status: TreatmentStatus;
  start_date: string | null;
  end_date: string | null;
  dose: string | null;
  schedule: string | null;
  indication: string | null;
  provider: string | null;
  location: string | null;
  reported_side_effects: string[];
  notes: string | null;
  attributes: Record<string, unknown>;
  source_file_path: string | null;
  source_file_hash: string | null;
  created_at: string;
}

/** A record hydrated with its catalog's class/name for list + drawer display. */
export interface TreatmentView extends TreatmentRecord {
  class: string | null;
  catalog_name: string | null;
  links?: LinkView[];
  logs?: ObservationLog[];
  outcomes?: OutcomeView[];
  recordedOutcomes?: RecordedOutcome[];
  /** S5 — interaction/contraindication flags touching this treatment (either endpoint). */
  flags?: InteractionFlag[];
  /** S5/B — the drug's known reference profile from the curated catalog (only
   *  populated when the catalog enrichment is reviewed/approved). Advisory. */
  catalogProfile?: { sideEffects: string[]; interactions: string[]; contraindications: string[]; flags: string[] } | null;
}

export interface NewTreatment {
  type: TreatmentType;
  name: string;
  class?: string | null;
  status?: TreatmentStatus;
  start_date?: string | null;
  end_date?: string | null;
  dose?: string | null;
  schedule?: string | null;
  indication?: string | null;
  provider?: string | null;
  notes?: string | null;
  group_id?: string | null;
}

// ── Stacks (treatment_groups) — bundles of treatments with shared context ────
export const STACK_TYPES = ["stack", "regimen", "protocol", "course", "ivf_cycle"] as const;
export type StackType = typeof STACK_TYPES[number];

export interface TreatmentGroup {
  id: string;
  type: StackType;
  label: string;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  notes: string | null;
  created_at: string;
}

export interface NewStack {
  label: string;
  type?: StackType;
  notes?: string | null;
}

// ── UI grouping (presentation only) ─────────────────────────────────────────
export interface TreatmentCategory {
  id: string;
  label: string;
  types: TreatmentType[];
}

// Vaccines are not a Treatments category — they live in the Immunizations sub-view
// (Treatments → Immunizations) with their own table + schedule-status overlay.
export const TREATMENT_CATEGORIES: TreatmentCategory[] = [
  { id: "meds",        label: "Medications & Injections", types: ["medication", "injection"] },
  { id: "supplements", label: "Vitamins & Supplements",   types: ["supplement"] },
  { id: "therapies",   label: "Therapies",                types: ["physio"] },
  { id: "procedures",  label: "Procedures",               types: ["procedure"] },
];

/** Types a user can add from the Treatments tab — vaccines are managed in the Immunizations sub-view. */
export const ADDABLE_TYPES: { type: TreatmentType; label: string }[] = [
  { type: "medication", label: "Medication" },
  { type: "injection",  label: "Injection" },
  { type: "supplement", label: "Supplement / Vitamin" },
  { type: "procedure",  label: "Procedure" },
  { type: "physio",     label: "Therapy" },
];

// ── Derived display status (non-destructive) ────────────────────────────────
// A treatment is "Past" when explicitly completed/cancelled OR its end date has
// passed — so setting a past end date moves it out of Active even if the stored
// lifecycle status is still "active". The stored `status` is never mutated; this
// only drives the section split + badge. (ATTENTION is layered on in S5.)
export interface DisplayStatus { label: string; toneClass: string; current: boolean }

export function deriveDisplay(t: { status: TreatmentStatus; end_date: string | null }): DisplayStatus {
  const today = new Date().toISOString().slice(0, 10);
  const endedByDate = !!t.end_date && t.end_date <= today;
  if (t.status === "cancelled") return { label: "Cancelled", toneClass: "status-na", current: false };
  if (t.status === "completed") return { label: "Completed", toneClass: "status-na", current: false };
  // Paused is an explicit user state — always preserved, even if an end date has passed.
  if (t.status === "paused")    return { label: "Paused",    toneClass: "status-borderline", current: true };
  if (endedByDate)              return { label: "Ended",     toneClass: "status-na", current: false };
  return { label: "Active", toneClass: "status-optimal", current: true };
}

// ── Pause tracking (attributes.pause_log) ───────────────────────────────────
// A course has ONE start_date/end_date envelope; a pause is a gap *inside* it,
// so pauses live in an append-only log rather than on the record's date columns.
// An entry with `to === null` is the currently-open pause.
export interface PauseInterval { from: string; to: string | null }

/** Read the pause_log off a record's (already-parsed) attributes bag. */
export function pauseLogOf(attributes: Record<string, unknown> | null | undefined): PauseInterval[] {
  const log = attributes?.pause_log;
  return Array.isArray(log) ? (log as PauseInterval[]) : [];
}

/** The open (unresolved) pause interval, if the treatment is currently paused. */
export function openPause(attributes: Record<string, unknown> | null | undefined): PauseInterval | null {
  return pauseLogOf(attributes).find(p => p.to === null) ?? null;
}

/**
 * Apply a status transition to a pause_log. Pure + deterministic (the caller
 * passes the dates) so it's server-owned and unit-testable. Returns the SAME
 * array reference when nothing changes.
 *  - into "paused":   append `{ from: today, to: null }` — unless one is already open.
 *  - out of "paused": close the open interval (`to = closeDate ?? today`) — unless none open.
 */
export function transitionPauseLog(
  log: PauseInterval[],
  prevStatus: TreatmentStatus,
  nextStatus: TreatmentStatus,
  today: string,
  closeDate?: string | null,
): PauseInterval[] {
  if (prevStatus === nextStatus) return log;
  const openIdx = log.findIndex(p => p.to === null);
  if (nextStatus === "paused") {
    return openIdx === -1 ? [...log, { from: today, to: null }] : log; // idempotent — never double-open
  }
  if (prevStatus === "paused" && openIdx !== -1) {
    const to = closeDate ?? today;
    return log.map((p, i) => (i === openIdx ? { ...p, to } : p));
  }
  return log;
}

/**
 * Is the treatment actively being taken *right now* — the set the interaction
 * engine (S5, `lib/interactionFlagsService.ts`) evaluates. Narrower than
 * `deriveDisplay().current`, which counts paused as "current" for UI
 * grouping: a paused, completed, or cancelled course is NOT actively
 * taken (a paused warfarin fires no DDI; a paused statin fires no pregnancy
 * contra). The end date is *inclusive* — a course is still active on its final
 * day (this is the "in the body now" cut, one day looser than deriveDisplay's
 * section split, which files an end-dated-today course under Past).
 */
export function isActivelyTaken(t: { status: TreatmentStatus; end_date: string | null }): boolean {
  if (t.status !== "active") return false;
  const today = new Date().toISOString().slice(0, 10);
  // Falsy covers NULL and the legacy "" that empty date inputs used to save —
  // an empty string must mean "no end date", not "ended before today".
  return !t.end_date || t.end_date >= today;
}

const STATUS_LABEL: Record<TreatmentStatus, string> = {
  active: "Active", paused: "Paused",
  completed: "Completed", cancelled: "Cancelled",
};
export function statusLabel(status: TreatmentStatus): string {
  return STATUS_LABEL[status] ?? status;
}
