/**
 * Normalize unit strings to their canonical form.
 * Handles case variants from LLMs/OCR (e.g. "mg/dl" → "mg/dL", "umol/L" → "μmol/L").
 * Apply before any unit comparison or conversion-rule lookup.
 */
export function canonicalizeUnit(unit: string): string {
  if (!unit) return unit;
  return unit
    .replace(/mg\/dl/gi,      "mg/dL")
    .replace(/mmol\/l/gi,     "mmol/L")
    .replace(/[uµ]mol\/l/gi,  "μmol/L")
    .replace(/pg\/ml/gi,      "pg/mL")
    .replace(/ng\/ml/gi,      "ng/mL")
    .replace(/ng\/dl/gi,      "ng/dL")
    .replace(/[uµμ]g\/ml/gi,  "ug/mL")
    .replace(/[uµμ]g\/dl/gi,  "ug/dL")
    .replace(/[uµμ]g\/l/gi,   "ug/L")
    .replace(/mcg\/ml/gi,     "ug/mL")
    .replace(/mcg\/dl/gi,     "ug/dL")
    .replace(/mcg\/l/gi,      "ug/L")
    .replace(/pmol\/l/gi,     "pmol/L")
    .replace(/nmol\/l/gi,     "nmol/L")
    .replace(/iu\/l/gi,       "IU/L")
    .replace(/miu\/l/gi,      "mIU/L")
    .replace(/miu\/ml/gi,     "mIU/ml")
    .replace(/g\/dl/gi,       "g/dL")
    .replace(/g\/l/gi,        "g/L");
}

// ── Dimensional unit parser ───────────────────────────────────────────────────
// Handles pure SI prefix + volume conversions (mmol/L → μmol/L, mg/dL → mg/L,
// IU/L → mIU/L, etc.) without needing a hardcoded entry per pair.
// Mass↔mole conversions (mg/dL → mmol/L) are NOT handled here — they need
// molecular weight and belong in BIOMARKER_CONVERSION_OVERRIDES.

const SI_PREFIX_VALUES: Record<string, number> = {
  p: 1e-12, n: 1e-9,
  μ: 1e-6,  u: 1e-6,  // 'u' appears in ug/dL after canonicalization
  m: 1e-3,
  d: 0.1,              // for dL denominator
  "": 1,
  k: 1e3,
};
// Longest-first so "mol" is tried before "g" when scanning for a base suffix.
const KNOWN_BASES = ["mol", "IU", "g", "U"] as const;

export interface ParsedSIUnit {
  numPrefix: number;
  numBase:   string;
  denPrefix: number;
}

export function parseSIUnit(unit: string): ParsedSIUnit | null {
  const parts = unit.split("/");
  if (parts.length !== 2) return null;
  const [numStr, denStr] = parts;

  let numPrefix: number | null = null;
  let numBase = "";
  for (const base of KNOWN_BASES) {
    if (numStr.endsWith(base)) {
      const pfx = numStr.slice(0, numStr.length - base.length);
      if (pfx in SI_PREFIX_VALUES) {
        numPrefix = SI_PREFIX_VALUES[pfx];
        numBase = base;
        break;
      }
    }
  }
  if (numPrefix === null) return null;

  // Denominator is always {prefix}L — normalise case so "ml" and "mL" both work.
  const denLower = denStr.toLowerCase();
  if (!denLower.endsWith("l")) return null;
  const denPfx = denLower.slice(0, denLower.length - 1);
  if (!(denPfx in SI_PREFIX_VALUES)) return null;

  return { numPrefix, numBase, denPrefix: SI_PREFIX_VALUES[denPfx] };
}

/**
 * Derive a unit conversion factor purely from SI prefix + volume arithmetic.
 * Returns null when the base units differ (mass↔mole requires molecular weight).
 *
 * Formula: factor = (fromNumPrefix × toDenPrefix) / (fromDenPrefix × toNumPrefix)
 *
 * Examples:
 *   mmol/L → μmol/L : (1e-3 × 1)   / (1   × 1e-6) = 1000
 *   mg/dL  → mg/L   : (1e-3 × 1)   / (0.1 × 1e-3) = 10
 *   IU/L   → mIU/L  : (1   × 1)    / (1   × 1e-3) = 1000
 *   mg/dL  → mmol/L : bases differ (g ≠ mol)       → null
 */
export function deriveDimensionalFactor(from: string, to: string): number | null {
  const f = parseSIUnit(from);
  const t = parseSIUnit(to);
  if (!f || !t || f.numBase !== t.numBase) return null;
  return (f.numPrefix * t.denPrefix) / (f.denPrefix * t.numPrefix);
}

/**
 * Unit conversion rules: array of [fromUnit, toUnit, factor] tuples.
 * This allows multiple biomarkers with the same unit pair (e.g., mg/dL ↔ mmol/L for cholesterol AND glucose).
 */
const CONVERSION_RULES: Array<[string, string, number]> = [
  // Cholesterol, LDL, HDL, triglycerides (mg/dL ↔ mmol/L)
  ["mg/dL", "mmol/L", 0.02586],  // ÷ 38.67
  ["mmol/L", "mg/dL", 38.67],

  // Glucose (mg/dL ↔ mmol/L) — same ratio as cholesterol
  // Already covered above, but documented for clarity

  // Creatinine (mg/dL ↔ μmol/L)
  ["mg/dL", "μmol/L", 88.42],
  ["μmol/L", "mg/dL", 0.01131],   // ÷ 88.42

  // Uric acid (mg/dL ↔ μmol/L)
  // Already covered above (same ratio as creatinine)

  // Estradiol (pg/mL ↔ pmol/L)
  ["pg/mL", "pmol/L", 3.671],
  ["pmol/L", "pg/mL", 0.2724],    // ÷ 3.671

  // Progesterone (ng/mL ↔ nmol/L)
  ["ng/mL", "nmol/L", 3.18],
  ["nmol/L", "ng/mL", 0.315],     // ÷ 3.18

  // Vitamin D (ng/mL ↔ nmol/L)
  // Already covered above (same ratio as progesterone for this conversion)
];

/**
 * Convert a numeric value from one unit to another.
 * Returns { converted: number, factor: number }.
 * If units are the same or either is null/empty, returns the original value with factor=1.
 */
export function convertUnit(
  value: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined
): { converted: number; factor: number } {
  if (!fromUnit || !toUnit) return { converted: value, factor: 1 };
  const from = canonicalizeUnit(fromUnit);
  const to   = canonicalizeUnit(toUnit);
  if (from === to) return { converted: value, factor: 1 };

  const rule = CONVERSION_RULES.find(r => r[0] === from && r[1] === to);
  if (rule) return { converted: value * rule[2], factor: rule[2] };

  const dimFactor = deriveDimensionalFactor(from, to);
  if (dimFactor !== null) return { converted: value * dimFactor, factor: dimFactor };

  return { converted: value, factor: 1 };
}

/**
 * Check if a conversion exists between two units.
 */
export function hasConversion(
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined
): boolean {
  if (!fromUnit || !toUnit) return false;
  const from = canonicalizeUnit(fromUnit);
  const to   = canonicalizeUnit(toUnit);
  if (from === to) return false;
  return CONVERSION_RULES.some(r => r[0] === from && r[1] === to)
    || deriveDimensionalFactor(from, to) !== null;
}

/**
 * Biomarker-specific unit conversion overrides.
 *
 * Needed when two biomarkers share the same unit pair (ng/mL ↔ nmol/L) but have
 * different molecular-weight-derived factors. CONVERSION_RULES is unit-pair keyed
 * (findFirst), so without this map the wrong factor would be used.
 *
 * Key: canonical biomarker ID (matches biomarkers.id in the DB).
 */
const BIOMARKER_CONVERSION_OVERRIDES: Record<
  string,
  Array<{ fromUnit: string; toUnit: string; factor: number }>
> = {
  // Vitamin D / 25-OH cholecalciferol — MW ~400.6 g/mol → factor 2.496
  // Progesterone also uses ng/mL ↔ nmol/L but with factor 3.18 (MW ~314.5).
  // Without this override, Vitamin D would use Progesterone's factor (wrong by ~27%).
  vitd: [
    { fromUnit: "ng/mL",  toUnit: "nmol/L", factor: 2.496  },
    { fromUnit: "nmol/L", toUnit: "ng/mL",  factor: 0.4006 },
  ],

  // Triglycerides — MW ~885.7 g/mol → 0.01129
  // CONVERSION_RULES has mg/dL → mmol/L = 0.02586 (cholesterol). Triglycerides is ~2.3× lower.
  trig: [
    { fromUnit: "mg/dL",  toUnit: "mmol/L", factor: 0.01129 },
    { fromUnit: "mmol/L", toUnit: "mg/dL",  factor: 88.57   },
  ],

  // Glucose — MW 180.16 g/mol → 0.05551
  glu: [
    { fromUnit: "mg/dL",  toUnit: "mmol/L", factor: 0.05551 },
    { fromUnit: "mmol/L", toUnit: "mg/dL",  factor: 18.016  },
  ],

  // Calcium — MW 40.078 g/mol (divalent, /2) → 0.2495
  ca: [
    { fromUnit: "mg/dL",  toUnit: "mmol/L", factor: 0.2495 },
    { fromUnit: "mmol/L", toUnit: "mg/dL",  factor: 4.008  },
  ],

  // Uric Acid — MW 168.11 g/mol → 59.485 μmol/L per mg/dL
  // CONVERSION_RULES has mg/dL → μmol/L = 88.42 (creatinine, MW ~113). Uric Acid is different.
  ua: [
    { fromUnit: "mg/dL",  toUnit: "μmol/L", factor: 59.485  },
    { fromUnit: "μmol/L", toUnit: "mg/dL",  factor: 0.01681 },
  ],

  // Bilirubin — MW 584.66 g/mol → 17.1 μmol/L per mg/dL
  // CONVERSION_RULES has mg/dL → μmol/L = 88.42 (creatinine). Bilirubin is ~5× lower.
  bili: [
    { fromUnit: "mg/dL",  toUnit: "μmol/L", factor: 17.1    },
    { fromUnit: "μmol/L", toUnit: "mg/dL",  factor: 0.05848 },
  ],

  // Urea — MW 60.06 g/mol (BUN × 2.14 convention omitted; raw urea reported in mmol/L)
  urea: [
    { fromUnit: "mg/dL",  toUnit: "mmol/L", factor: 0.357 },
    { fromUnit: "mmol/L", toUnit: "mg/dL",  factor: 2.801 },
  ],

  // Phosphate — MW 30.97 g/mol (as phosphorus element, valence 3) → 0.3229
  phos: [
    { fromUnit: "mg/dL",  toUnit: "mmol/L", factor: 0.3229 },
    { fromUnit: "mmol/L", toUnit: "mg/dL",  factor: 3.097  },
  ],

  // Testosterone — MW ~288.42 g/mol. Generic ng/mL→nmol/L is progesterone
  // and would overstate total testosterone by ~9%.
  testo: [
    { fromUnit: "ng/mL",  toUnit: "nmol/L", factor: 3.467  },
    { fromUnit: "nmol/L", toUnit: "ng/mL",  factor: 0.2884 },
  ],

  // DHEA-S — commonly reported as ug/dL by labs; app canonical is μmol/L.
  dheas: [
    { fromUnit: "ug/dL",  toUnit: "μmol/L", factor: 0.02714 },
    { fromUnit: "μmol/L", toUnit: "ug/dL",  factor: 36.85   },
  ],
};

/**
 * Normalize a biomarker value to the canonical SI unit if a conversion exists.
 *
 * Returns { value, labUnit }:
 *   value   — converted to canonicalUnit when a rule exists, otherwise unchanged
 *   labUnit — set to the original fromUnit when a conversion was applied, null otherwise
 *             (null means "already canonical — no provenance note needed")
 *
 * Pass biomarkerId when available so biomarker-specific overrides are checked first
 * (e.g. Vitamin D uses 2.496, not the generic ng/mL→nmol/L rule of 3.18).
 *
 * Examples:
 *   normalizeToCanonical(993.8,  "pg/mL",  "pmol/L")       → { value: 3649.4, labUnit: "pg/mL" }
 *   normalizeToCanonical(3649.6, "pmol/L", "pmol/L")        → { value: 3649.6, labUnit: null }
 *   normalizeToCanonical(25.0,   "ng/mL",  "nmol/L", "vitd") → { value: 62.4,  labUnit: "ng/mL" }
 *   normalizeToCanonical(25.0,   "ng/mL",  null)            → { value: 25.0,   labUnit: null }
 */
export function normalizeToCanonical(
  value: number,
  fromUnit: string,
  canonicalUnit: string | null | undefined,
  biomarkerId?: string
): { value: number; labUnit: string | null } {
  const from = canonicalizeUnit(fromUnit);
  const to   = canonicalUnit ? canonicalizeUnit(canonicalUnit) : null;
  if (!to || from === to) return { value, labUnit: null };

  // Check biomarker-specific override first
  if (biomarkerId) {
    const overrides = BIOMARKER_CONVERSION_OVERRIDES[biomarkerId] ?? [];
    const override = overrides.find(
      r => canonicalizeUnit(r.fromUnit) === from && canonicalizeUnit(r.toUnit) === to
    );
    if (override) {
      return { value: value * override.factor, labUnit: fromUnit };
    }
  }

  const { converted, factor } = convertUnit(value, from, to);
  if (factor === 1) {
    console.warn("[units] no conversion rule found", { from, to, biomarkerId: biomarkerId ?? null, value });
    return { value, labUnit: null };
  }
  return { value: converted, labUnit: fromUnit };
}

/**
 * Get a human-readable description of a conversion if it exists.
 */
export function getConversionLabel(fromUnit: string, toUnit: string): string {
  const rule = CONVERSION_RULES.find(r => r[0] === fromUnit && r[1] === toUnit);
  if (!rule) return "";
  const factor = rule[2];
  if (factor === 1) return "";
  // Show with reasonable precision
  const rounded = Math.round(factor * 10000) / 10000;
  return `× ${rounded}`;
}

// ── SI unit preference order (lower index = more preferred) ──────────────────
// Used to pick which representation to keep when deduplicating.
const SI_PRIORITY = [
  "mmol/L", "pmol/L", "nmol/L", "μmol/L", "µmol/L",
  "IU/L", "mIU/L", "IU/mL", "kU/L",
  "g/L", "g/dL",
  "ug/L", "ug/dL", "ug/mL",
  "ng/dL",
  "pg/mL", "ng/mL",
  "mg/dL", "mg/L",
];

function unitPriority(unit: string): number {
  const idx = SI_PRIORITY.indexOf(unit);
  return idx === -1 ? 999 : idx;
}

/**
 * Remove unit-conversion duplicates from a list of extracted results.
 *
 * Same-name dedup: if the same biomarker name appears multiple times with different
 * units, keep the most-preferred (SI) unit version.
 *
 * Handles the Eurofins two-column layout where e.g. Estradiol appears as
 * 3649.6 pmol/L (left) and 992.69 pg/mL (right) — both under the same name.
 *
 * Cross-name comparison is intentionally NOT performed: different biomarkers can have
 * numerically coincident values via shared conversion factors (e.g. Lipoprotein (a)
 * 90 mg/dL ≈ HDL 2.33 mmol/L × 38.67), causing false-positive deduplication.
 */
export function deduplicateByUnitConversion<T extends { biomarkerName: string; value: number; unit: string }>(
  results: T[]
): T[] {
  const removed = new Set<number>();

  // Same-name, different unit — keep most-preferred unit among survivors
  const byName = new Map<string, number[]>();
  for (let i = 0; i < results.length; i++) {
    if (removed.has(i)) continue;
    const key = results[i].biomarkerName.toLowerCase().trim();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key)!.push(i);
  }

  for (const [, indices] of byName) {
    if (indices.length <= 1) continue;
    // Sort by unit preference
    const sorted = [...indices].sort((ai, bi) => unitPriority(results[ai].unit) - unitPriority(results[bi].unit));
    // Remove all but the most-preferred-unit occurrence
    for (let k = 1; k < sorted.length; k++) {
      removed.add(sorted[k]);
    }
  }

  return results.filter((_, i) => !removed.has(i));
}
