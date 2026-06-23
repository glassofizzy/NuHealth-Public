// Canonical symptom catalog for the Female Context intake.
// Pure data module (no Node deps) — safe to import from client components and
// from lib/patterns.ts. Symptom `key` strings are the stable storage values in
// the health_symptoms table; `patterns` lists the detector ids each symptom feeds.

export interface SymptomDef {
  key: string;
  label: string;
  group: string;
  /** Pattern detector ids (see lib/patterns.ts) this symptom contributes to. */
  patterns: string[];
}

export const SYMPTOM_GROUPS = [
  "Energy & general",
  "Menstrual & pelvic",
  "Skin & hair",
  "Temperature & vasomotor",
  "Mood & sleep",
] as const;

export const SYMPTOMS: SymptomDef[] = [
  // ── Energy & general ──────────────────────────────────────────────────────
  { key: "fatigue",              label: "Fatigue / low energy",        group: "Energy & general", patterns: ["iron_depletion", "thyroid_axis", "under_fueling"] },
  { key: "exercise_intolerance", label: "Exercise feels harder",       group: "Energy & general", patterns: ["iron_depletion", "under_fueling"] },
  { key: "brain_fog",            label: "Brain fog",                    group: "Energy & general", patterns: ["thyroid_axis", "under_fueling"] },
  { key: "weight_gain",          label: "Unexplained weight gain",     group: "Energy & general", patterns: ["insulin_resistance", "thyroid_axis", "pcos_androgen"] },

  // ── Menstrual & pelvic ────────────────────────────────────────────────────
  { key: "heavy_periods",        label: "Heavy periods",               group: "Menstrual & pelvic", patterns: ["iron_depletion", "ovulatory_dysfunction"] },
  { key: "irregular_cycles",     label: "Irregular / skipped cycles",  group: "Menstrual & pelvic", patterns: ["ovulatory_dysfunction", "pcos_androgen", "perimenopause"] },
  { key: "painful_periods",      label: "Painful periods",             group: "Menstrual & pelvic", patterns: ["inflammation_burden"] },
  { key: "pelvic_pain",          label: "Pelvic pain (non-period)",    group: "Menstrual & pelvic", patterns: ["inflammation_burden"] },

  // ── Skin & hair ───────────────────────────────────────────────────────────
  { key: "hair_shedding",        label: "Hair shedding / thinning",    group: "Skin & hair", patterns: ["iron_depletion", "thyroid_axis", "pcos_androgen"] },
  { key: "acne",                 label: "Acne / oily skin",            group: "Skin & hair", patterns: ["pcos_androgen"] },
  { key: "hirsutism",            label: "Excess hair growth",          group: "Skin & hair", patterns: ["pcos_androgen"] },

  // ── Temperature & vasomotor ───────────────────────────────────────────────
  { key: "cold_intolerance",     label: "Feeling cold / cold hands",   group: "Temperature & vasomotor", patterns: ["thyroid_axis", "under_fueling"] },
  { key: "hot_flashes",          label: "Hot flushes",                 group: "Temperature & vasomotor", patterns: ["perimenopause"] },
  { key: "night_sweats",         label: "Night sweats",                group: "Temperature & vasomotor", patterns: ["perimenopause"] },

  // ── Mood & sleep ──────────────────────────────────────────────────────────
  { key: "sleep_issues",         label: "Poor / disrupted sleep",      group: "Mood & sleep", patterns: ["perimenopause", "under_fueling"] },
  { key: "mood_changes",         label: "Mood swings / low mood",      group: "Mood & sleep", patterns: ["perimenopause", "under_fueling", "thyroid_axis"] },
  { key: "low_libido",           label: "Low libido",                  group: "Mood & sleep", patterns: ["perimenopause", "under_fueling", "thyroid_axis"] },
];

const BY_KEY = new Map(SYMPTOMS.map(s => [s.key, s]));

export function symptomLabel(key: string): string {
  return BY_KEY.get(key)?.label ?? key;
}

export function isKnownSymptom(key: string): boolean {
  return BY_KEY.has(key);
}

/** Symptom keys that feed a given pattern detector. */
export function symptomsForPattern(patternId: string): string[] {
  return SYMPTOMS.filter(s => s.patterns.includes(patternId)).map(s => s.key);
}
