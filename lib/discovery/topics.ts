// Client-safe topic classifier for the standalone "Worth exploring" band. The band
// holds only themeless Tier-2 items (their endpoints never mapped to a unified-card
// theme — see themeFor/CATEGORY_THEME), so it needs its own coarse grouping to stay
// skimmable. Pure — no server-only imports; grouped in the browser over persisted rows.

import type { ExploratoryInsight } from "./types";
import type { EntityRef } from "../interactionTypes";

export interface Subject {
  /** Stable grouping key. */
  key: string;
  /** Human sub-header label. */
  label: string;
  /** Group sort order: medications first (0), mapped clinical topics next (1), else last (2). */
  rank: number;
}

const TREATMENT_TYPES: ReadonlySet<EntityRef["type"]> = new Set(["treatment_record", "treatment_catalog"]);

// Coarse clinical topics for the biomarker/pattern/symptom side. Order matters — the
// first rule whose patterns hit an endpoint's label or id wins, so list specific
// topics before generic ones. Patterns are lowercase substrings.
interface TopicRule { key: string; label: string; patterns: string[]; }
const TOPIC_RULES: readonly TopicRule[] = [
  { key: "ovarian_reserve", label: "Ovarian reserve", patterns: ["afc", "antral follicle", "fsh", "follicle-stimulating", " lh", "luteinizing", "amh", "anti-mullerian", "anti-müllerian", "ovarian reserve"] },
  { key: "uterus_adenomyosis_fibroids", label: "Uterus — adenomyosis & fibroids", patterns: ["uterine", "uterus", "adenomyosis", "fibroid", "leiomyoma", "endometri", "lining", "ca 125", "ca-125", "ca125"] },
  { key: "lipids_cardiovascular", label: "Lipids & cardiovascular", patterns: ["ldl", "apob", "apo b", "apolipoprotein", "lp(a)", "lpa", "cholesterol", "hdl", "triglyceride", "lipid", "homocysteine"] },
  { key: "glucose_metabolic", label: "Glucose & metabolic", patterns: ["glucose", "hba1c", "a1c", "insulin"] },
  { key: "urine_uti", label: "Urine & UTI", patterns: ["urine", "urinary", "crystal", "hpf", "uti", "bacteria", "clarity", "turbid", "nitrite", "leucocyte", "leukocyte"] },
  { key: "kidney_renal", label: "Kidney & renal function", patterns: ["creatinine", "egfr", "cystatin", "uric acid", "urate"] },
  { key: "bone_mineral", label: "Bone & mineral", patterns: ["bone", "bmd", "dxa", "calcium", "phosphate", "vitamin d", "vit d", "vitamin-d"] },
  { key: "thyroid", label: "Thyroid", patterns: ["tsh", "thyroid", "thyroxine", "t4", "t3"] },
  { key: "iron_blood", label: "Iron & blood", patterns: ["ferritin", "iron", "b12", "folate", "haemoglobin", "hemoglobin"] },
  { key: "inflammation", label: "Inflammation", patterns: ["crp", "c-reactive"] },
];

function normalizeKey(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "other";
}

function topicFor(ep: EntityRef): TopicRule | null {
  const hay = `${ep.label} ${ep.id}`.toLowerCase();
  for (const rule of TOPIC_RULES) {
    if (rule.patterns.some(p => hay.includes(p))) return rule;
  }
  return null;
}

/**
 * Group key + label for one band item. A medication/supplement endpoint wins (it clusters
 * the most repetition — every effect of e.g. Depot Lupron lands together); otherwise the
 * item routes to a coarse clinical topic, then to its endpoint label, then "Other".
 */
export function subjectOf(item: ExploratoryInsight): Subject {
  const med = TREATMENT_TYPES.has(item.a.type) ? item.a : TREATMENT_TYPES.has(item.b.type) ? item.b : null;
  if (med) return { key: `med_${normalizeKey(med.label)}`, label: med.label, rank: 0 };

  for (const ep of [item.a, item.b]) {
    const t = topicFor(ep);
    if (t) return { key: t.key, label: t.label, rank: 1 };
  }

  // No mapped topic — fall back to the (non-treatment) endpoint label so at least
  // same-subject items still cluster; last resort is a single "Other" bucket.
  const label = item.a.label || item.b.label;
  if (label) return { key: `label_${normalizeKey(label)}`, label, rank: 2 };
  return { key: "other", label: "Other", rank: 3 };
}
