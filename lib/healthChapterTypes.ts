// Client-safe: no DB imports. Types + pure helpers for the Health Chapters pillar.
// Chapters are instance-only (a future condition_catalog is additive — see plan).
import type { LinkStatus, LinkView } from "./entityLinkTypes";
import type { ObservationLog } from "./observationTypes";
import type { InteractionFlag } from "./interactionTypes";

export const CHAPTER_DOMAINS = ["condition", "infection", "msk", "allergy", "goal", "reproductive"] as const;
export type ChapterDomain = typeof CHAPTER_DOMAINS[number];

export const CHAPTER_STATUSES = ["active", "monitoring", "in_remission", "resolved"] as const;
export type ChapterStatus = typeof CHAPTER_STATUSES[number];

export interface HealthChapter {
  id: string;
  domain: ChapterDomain;
  subtype: string | null;
  parent_id: string | null;
  label: string;
  status: ChapterStatus;
  start_date: string | null;   // onset
  end_date: string | null;     // resolution
  severity: string | null;
  provider: string | null;
  notes: string | null;
  attributes: Record<string, unknown>;
  created_at: string;
}

export interface AllergyExt {
  health_chapter_id: string;
  allergen: string | null;
  reaction_type: "IgE" | "intolerance" | null;
  severity: string | null;
  confirmed: number;
  avoid_flags: string[];
  notes: string | null;
}

// Microbiology culture + antibiotic sensitivity (the "resistance report") for an
// infection chapter — read from the linked infection episode (S3 backfill bridge).
export interface CultureInfo {
  organism_name: string | null;
  specimen_type: string;
  growth_result: string;
  viable_count: number | null;
  viable_count_unit: string;
  notes: string | null;
}
export interface SensitivityInfo { antibiotic: string; sensitivity_class: "S" | "I" | "R" }
export interface InfectionInfo { culture: CultureInfo | null; sensitivities: SensitivityInfo[] }

// Summary of the IVF cycles owned by a reproductive (Fertility) chapter (S6).
// The chapter routes to the full-page /ivf; this only powers the list card.
export interface ReproductiveInfo { cycle_count: number; latest_status: string | null; latest_name: string | null }

export interface BiomarkerTrackMarker {
  label: string;
  type: string;
  dose: string | null;
  date: string;
}
export interface BiomarkerTrackPoint { value: number; date: string; status: LinkStatus }
export interface BiomarkerTrackView {
  biomarker_id: string;
  name: string;
  unit: string | null;
  baseline: BiomarkerTrackPoint;
  now: BiomarkerTrackPoint;
  markers: BiomarkerTrackMarker[];
  pending: boolean;
  reading_count: number;
}

/** A chapter hydrated with its allergy extension (when domain = allergy) and child episodes. */
export interface ChapterView extends HealthChapter {
  allergy: AllergyExt | null;
  episodes: HealthChapter[];
  links?: LinkView[];
  infection?: InfectionInfo | null;
  reproductive?: ReproductiveInfo | null;
  logs?: ObservationLog[];
  biomarkerTracks?: BiomarkerTrackView[];
  /** S5 — interaction/contraindication flags touching this chapter (either endpoint). */
  flags?: InteractionFlag[];
}

export interface NewChapter {
  domain: ChapterDomain;
  label: string;
  subtype?: string | null;
  status?: ChapterStatus;
  start_date?: string | null;
  end_date?: string | null;
  severity?: string | null;
  provider?: string | null;
  notes?: string | null;
  parent_id?: string | null;
  // allergy-only
  allergen?: string | null;
  reaction_type?: "IgE" | "intolerance" | null;
}

// ── UI grouping ──────────────────────────────────────────────────────────────
export interface ChapterCategory { domain: ChapterDomain; label: string }
export const CHAPTER_CATEGORIES: ChapterCategory[] = [
  { domain: "condition", label: "Conditions" },
  { domain: "infection", label: "Infections" },
  { domain: "msk",       label: "Musculoskeletal" },
  { domain: "allergy",   label: "Allergies & Intolerances" },
  { domain: "goal",      label: "Goals" },
  { domain: "reproductive", label: "Reproductive" },
];

const STATUS_LABEL: Record<ChapterStatus, string> = {
  active: "Active", monitoring: "Monitoring", in_remission: "In remission", resolved: "Resolved",
};
export function chapterStatusLabel(s: ChapterStatus): string { return STATUS_LABEL[s] ?? s; }

export interface ChapterDisplay { label: string; toneClass: string; current: boolean }

/** Active/Resolved derivation — explicit states win; a passed resolution date resolves it. */
export function deriveChapterDisplay(c: { status: ChapterStatus; end_date: string | null }): ChapterDisplay {
  const today = new Date().toISOString().slice(0, 10);
  const resolvedByDate = !!c.end_date && c.end_date <= today;
  if (c.status === "resolved")     return { label: "Resolved",     toneClass: "status-na", current: false };
  if (c.status === "in_remission") return { label: "In remission", toneClass: "status-borderline", current: true };
  if (c.status === "monitoring")   return { label: "Monitoring",   toneClass: "status-borderline", current: true };
  if (resolvedByDate)              return { label: "Resolved",     toneClass: "status-na", current: false };
  return { label: "Active", toneClass: "tx-active", current: true };
}
