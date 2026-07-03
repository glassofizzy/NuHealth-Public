// Theme mapping for unified insight cards.
//
// Patterns (Stage 1), CrossSystemInsights (Stage 2), and RiskNarratives (Stage 2)
// all carry their own identifiers. To dedupe them into one card per body system,
// we map each source's identifier to a coarse `themeKey`. The merge step in
// lib/insights.ts groups by this key and produces a single UnifiedInsight per theme.

import type { PatternInsight, CrossSystemInsight, RiskNarrative } from "./insights";

export type ThemeKey =
  | "heart_circulation"
  | "metabolic_health"
  | "liver_detox_safety"
  | "kidney_hydration"
  | "blood_iron_oxygen"
  | "fertility"
  | "hormones"
  | "bone_muscle_longevity"
  | "inflammation_immune"
  | "nutrients_recovery"
  | "cancer_screening"
  | "brain_prevention"
  | "medication_supplement_safety";

interface ThemeRule {
  key: ThemeKey;
  title: string;
  patternPrefixes: string[];   // matched against PatternInsight.id by startsWith
  patternIds: string[];        // exact pattern id matches
  crossAxes: string[];         // CrossSystemInsight.relationshipAxis exact match
  riskDomains: string[];       // RiskNarrative.domain exact match
}

// IMPORTANT: Array order matters for routing. medication_supplement_safety must appear
// before liver_detox_safety so that liver_medication_safety matches its exact patternId
// before the liver_ prefix in liver_detox_safety can catch it.
const THEMES: ThemeRule[] = [
  {
    key: "medication_supplement_safety",
    title: "Medication and supplement safety",
    patternPrefixes: [],
    patternIds: ["liver_medication_safety"],
    crossAxes: ["liver_medication_supplement_safety"],
    riskDomains: [],
  },
  {
    key: "heart_circulation",
    title: "Heart and circulation",
    patternPrefixes: ["ldl_", "lipid_"],
    patternIds: [
      "atherogenic_lipid_burden",
      "inherited_lipid_risk",
      "blood_pressure_vascular_load",
    ],
    crossAxes: ["cardio_metabolic"],
    riskDomains: ["cardiovascular_longevity"],
  },
  {
    key: "metabolic_health",
    title: "Metabolic health",
    patternPrefixes: ["metabolic_syndrome", "cardio_metabolic"],
    patternIds: [
      "insulin_resistance",
      "hyperinsulinemia_pattern",
      "prediabetes_glycemic_drift",
      "triglyceride_metabolic_pattern",
      "uric_acid_metabolic_pattern",
    ],
    crossAxes: ["metabolic_liver", "metabolic_kidney"],
    riskDomains: ["metabolic_longevity"],
  },
  {
    key: "liver_detox_safety",
    title: "Liver and detoxification safety",
    patternPrefixes: ["liver_"],
    patternIds: ["fatty_liver_risk_pattern", "cholestatic_biliary_pattern"],
    crossAxes: [],
    riskDomains: ["liver_longevity"],
  },
  {
    key: "kidney_hydration",
    title: "Kidney and hydration",
    patternPrefixes: ["kidney_"],
    patternIds: ["cardio_renal_risk", "electrolyte_hydration_pattern"],
    crossAxes: ["urine_kidney_metabolic"],
    riskDomains: ["kidney_longevity"],
  },
  {
    key: "blood_iron_oxygen",
    title: "Blood, iron, and oxygen",
    patternPrefixes: ["iron_", "anemia_", "b12_", "folate_"],
    patternIds: ["microcytic_anemia_pattern", "macrocytic_anemia_pattern"],
    crossAxes: ["blood_iron_energy", "blood_b12_folate"],
    riskDomains: ["energy_performance"],
  },
  {
    key: "fertility",
    title: "Fertility",
    patternPrefixes: ["fertility_", "reproductive_"],
    patternIds: [
      "ovarian_reserve",
      "ovulatory_dysfunction",
      "pcos_androgen",
      "luteal_phase_progesterone_pattern",
      "prolactin_reproductive_axis",
      "perimenopause",
      "under_fueling",
      "estrogen_deficiency_bone_vascular_pattern",
    ],
    crossAxes: ["hormonal_fertility"],
    riskDomains: ["fertility_reproductive_timing"],
  },
  {
    key: "hormones",
    title: "Hormones",
    patternPrefixes: ["hormonal_", "thyroid_"],
    patternIds: [
      "thyroid_axis",
      "subclinical_hypothyroid_pattern",
      "hyperthyroid_pattern",
      "adrenal_stress_cortisol_pattern",
      "androgen_excess_pattern",
      "low_androgen_energy_pattern",
    ],
    crossAxes: ["thyroid_reproductive", "thyroid_metabolic"],
    riskDomains: [],
  },
  {
    key: "bone_muscle_longevity",
    title: "Bone and muscle longevity",
    patternPrefixes: ["bone_", "vitamin_d_bone"],
    patternIds: ["vitamin_d_bone_axis", "magnesium_mineral_pattern", "sarcopenia_frailty_proxy"],
    crossAxes: ["nutrient_bone", "hormonal_bone"],
    riskDomains: ["bone_longevity"],
  },
  {
    key: "inflammation_immune",
    title: "Inflammation and immune activity",
    patternPrefixes: ["inflammation_", "crp_"],
    patternIds: [
      "white_cell_immune_pattern",
      "platelet_clotting_inflammation_pattern",
      "acute_inflammation_or_infection",
      "chronic_low_grade_inflammation",
      "allergy_eosinophil_pattern",
    ],
    crossAxes: ["inflammation_immune", "inflammation_cardio"],
    riskDomains: ["inflammation_immune_burden"],
  },
  {
    key: "nutrients_recovery",
    title: "Nutrients and recovery",
    patternPrefixes: [],
    patternIds: [
      "functional_b_vitamin",
      "protein_nutrition_pattern",
      "recovery_stress_load_pattern",
      "oxidative_stress_proxy",
    ],
    crossAxes: [],
    riskDomains: [],
  },
  {
    key: "cancer_screening",
    title: "Cancer-screening context",
    patternPrefixes: [],
    patternIds: ["tumor_marker_context_guardrail", "psa_prostate_context"],
    crossAxes: ["cancer_screening_context"],
    riskDomains: ["cancer_screening_context"],
  },
  {
    key: "brain_prevention",
    title: "Brain and long-term prevention",
    patternPrefixes: ["brain_", "cognitive_"],
    patternIds: ["dementia_prevention_risk"],
    crossAxes: ["cardio_brain"],
    riskDomains: ["brain_longevity"],
  },
];

function patternTheme(p: PatternInsight): string {
  for (const t of THEMES) {
    if (t.patternIds.includes(p.id)) return t.key;
    if (t.patternPrefixes.some(prefix => p.id.startsWith(prefix))) return t.key;
  }
  return p.id;
}

function crossTheme(c: CrossSystemInsight): string {
  for (const t of THEMES) {
    if (t.crossAxes.includes(c.relationshipAxis)) return t.key;
  }
  return c.relationshipAxis || "";
}

function riskTheme(r: RiskNarrative): string {
  for (const t of THEMES) {
    if (t.riskDomains.includes(r.domain)) return t.key;
  }
  return r.domain || "";
}

/** Return the canonical themeKey for any insight source. */
export function themeOf(source: PatternInsight | CrossSystemInsight | RiskNarrative): string {
  if ("id" in source && "name" in source) return patternTheme(source as PatternInsight);
  if ("relationshipAxis" in source) return crossTheme(source as CrossSystemInsight);
  return riskTheme(source as RiskNarrative);
}

/**
 * Explicit routing function with source provenance. Returns both the theme key
 * and the source-kind that drove it. Pure — does not mutate the source.
 */
export type ThemeSourceKind = "pattern" | "cross" | "risk";
export interface ThemeRouting {
  themeKey: string;
  sourceKind: ThemeSourceKind;
}
export function routeToTheme(source: PatternInsight | CrossSystemInsight | RiskNarrative): ThemeRouting {
  if ("id" in source && "name" in source) return { themeKey: patternTheme(source as PatternInsight), sourceKind: "pattern" };
  if ("relationshipAxis" in source) return { themeKey: crossTheme(source as CrossSystemInsight), sourceKind: "cross" };
  return { themeKey: riskTheme(source as RiskNarrative), sourceKind: "risk" };
}

/**
 * Routing-table snapshot — read-only view of the THEMES rules. Exported for
 * tests and any future Settings → Insights debug surface.
 */
export const themeRoutingTable: ReadonlyArray<{
  key: ThemeKey;
  title: string;
  patternPrefixes: readonly string[];
  patternIds: readonly string[];
  crossAxes: readonly string[];
  riskDomains: readonly string[];
}> = THEMES;

/** Themeable pattern id → themeKey (Workstream G: route a Tier-2 `pattern` endpoint). */
export function themeForPatternId(id: string): string | null {
  for (const t of THEMES) {
    if (t.patternIds.includes(id)) return t.key;
    if (t.patternPrefixes.some(prefix => id.startsWith(prefix))) return t.key;
  }
  return null;
}

/** Biomarker category id → themeKey (Workstream G: route a Tier-2 `biomarker` endpoint by its category). */
const CATEGORY_THEME: Record<string, ThemeKey> = {
  heart: "heart_circulation",
  metabolic: "metabolic_health",
  blood: "blood_iron_oxygen",
  inflammation: "inflammation_immune",
  liver: "liver_detox_safety",
  kidney: "kidney_hydration",
  urine: "kidney_hydration",
  vitamins: "nutrients_recovery",
  hormones: "hormones",
  cancer: "cancer_screening",
};
export function themeForCategory(categoryId: string): string | null {
  return CATEGORY_THEME[categoryId] ?? null;
}

/** Human-readable title for a themeKey (used when no pattern name is available). */
export function themeTitle(themeKey: string): string {
  const known = THEMES.find(t => t.key === themeKey);
  if (known) return known.title;
  return themeKey.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}
