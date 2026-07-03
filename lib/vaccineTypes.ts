// Client-safe: no DB imports. Types and pure helpers only.

export interface Vaccine {
  id: string;
  name: string;
  abbr: string | null;
  type: "live" | "inactivated" | "mrna" | "subunit" | "toxoid" | "unknown";
  diseases: string[];
  about: string | null;
  formulation: string | null;
  side_effects: string[];
  interactions: string[];
  contraindications: string[];
  flags_contraindicated: string[];
  sort_order: number;
}

export interface VaccineGuideline {
  id: string;
  name: string;
  full_name: string | null;
  blurb: string | null;
}

export interface VaccineSchedule {
  id: string;
  vaccine_id: string;
  guideline_id: string;
  doses: number | null;
  booster_months: number | null;
  age_min: number | null;
  age_max: number | null;
  note: string | null;
}

export interface VaccineDose {
  id: string;
  vaccine_id: string;
  dose_num: number | null;
  date: string;
  brand: string | null;
  location: string | null;
  provider: string | null;
  lot_number: string | null;
  file_path: string | null;
  file_hash: string | null;
  effects: string[];
  flagged: string[];
  created_at: string;
}

export interface VaccineBiomarkerLink {
  id: string;
  vaccine_id: string;
  biomarker_id: string;
  role: "immunity" | "active" | "exposure" | "screening";
  note: string | null;
}

export interface VaccineConditionRule {
  id: string;
  life_event_kind: string | null;
  label_pattern: string | null;
  flags: string[];
  description: string | null;
}

export type NewDose = Omit<VaccineDose, "id" | "created_at">;

export interface VaccineDoseExtraction {
  vaccineName: string;
  vaccineId: string | null;
  doseNum: number | null;
  date: string | null;
  brand: string | null;
  lotNumber: string | null;
  provider: string | null;
  site: string | null;
  confidence: number;
  flagged: string[];
}

const COUNTRY_TO_GUIDELINE: Record<string, string> = {
  SG: "sg", MY: "sg",
};

export function getUserGuidelineId(profile: { country_code?: string | null } | null): string {
  return COUNTRY_TO_GUIDELINE[profile?.country_code ?? ""] ?? "who";
}
