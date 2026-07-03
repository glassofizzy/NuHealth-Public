// Client-safe: types + labels for the polymorphic entity_links graph (S4).

export type LinkStatus = "optimal" | "borderline" | "atrisk";

/** A linked biomarker's baseline→current display (computed from live test_results). */
export interface BiomarkerChip {
  biomarker_id: string;
  name: string;
  unit: string | null;
  baseline: number | null;   // value near the source's start date (null if only one reading)
  current: number | null;    // latest value
  baseline_status: LinkStatus | null;
  current_status: LinkStatus | null;
  direction: "up" | "down" | "flat";      // value movement
  trend: "improved" | "worse" | "flat";   // status movement (drives chip color)
}

/** One edge as seen from a given entity — resolves the "other" endpoint. */
export interface LinkView {
  id: string;
  relation: string;          // monitors | targets | treats | contraindicates | interacts_with | caused_by | related
  role: string | null;
  other_type: string;        // biomarker | health_chapter | treatment_record | ...
  other_id: string;
  other_label: string;
  chip: BiomarkerChip | null; // present when other_type === 'biomarker'
}

export const ENTITY_LINK_TYPES = [
  "treatment_record", "treatment_catalog", "treatment_group", "health_chapter", "biomarker",
] as const;

export const LINK_RELATIONS = [
  "treats", "monitors", "targets", "contraindicates", "interacts_with", "caused_by", "related",
] as const;
