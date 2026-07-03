import { describe, it, expect, vi, afterEach } from "vitest";
import { convertUnit, hasConversion, deduplicateByUnitConversion, normalizeToCanonical, canonicalizeUnit, parseSIUnit, deriveDimensionalFactor } from "../units";

// ─────────────────────────────────────────────────────────────────────────────
// canonicalizeUnit — case/variant normalization
// ─────────────────────────────────────────────────────────────────────────────
describe("canonicalizeUnit", () => {
  it("normalizes mg/dl → mg/dL", () => expect(canonicalizeUnit("mg/dl")).toBe("mg/dL"));
  it("normalizes mg/dL unchanged", () => expect(canonicalizeUnit("mg/dL")).toBe("mg/dL"));
  it("normalizes mmol/l → mmol/L", () => expect(canonicalizeUnit("mmol/l")).toBe("mmol/L"));
  it("normalizes umol/L → μmol/L", () => expect(canonicalizeUnit("umol/L")).toBe("μmol/L"));
  it("normalizes pg/ml → pg/mL", () => expect(canonicalizeUnit("pg/ml")).toBe("pg/mL"));
  it("normalizes ng/ml → ng/mL", () => expect(canonicalizeUnit("ng/ml")).toBe("ng/mL"));
  it("normalizes pmol/l → pmol/L", () => expect(canonicalizeUnit("pmol/l")).toBe("pmol/L"));
  it("normalizes g/dl → g/dL",   () => expect(canonicalizeUnit("g/dl")).toBe("g/dL"));
  it("normalizes iu/L → IU/L",   () => expect(canonicalizeUnit("iu/L")).toBe("IU/L"));
  it("leaves already-canonical units unchanged", () => {
    expect(canonicalizeUnit("mmol/L")).toBe("mmol/L");
    expect(canonicalizeUnit("μmol/L")).toBe("μmol/L");
    expect(canonicalizeUnit("pg/mL")).toBe("pg/mL");
  });
});

describe("convertUnit", () => {
  it("converts mg/dl (lowercase) → mmol/L using cholesterol factor", () => {
    // Regression: Gemini returns mg/dl (lowercase), conversion must still work
    const { converted, factor } = convertUnit(139, "mg/dl", "mmol/L");
    expect(converted).toBeCloseTo(139 * 0.02586, 3);
    expect(factor).toBe(0.02586);
  });

  it("converts mg/dL → mmol/L (cholesterol factor 0.02586)", () => {
    const { converted, factor } = convertUnit(200, "mg/dL", "mmol/L");
    expect(converted).toBeCloseTo(200 * 0.02586, 4);
    expect(factor).toBe(0.02586);
  });

  it("converts pg/mL → pmol/L (Estradiol factor 3.671)", () => {
    const { converted } = convertUnit(100, "pg/mL", "pmol/L");
    expect(converted).toBeCloseTo(367.1, 1);
  });

  it("returns original value when units match", () => {
    const { converted, factor } = convertUnit(5.5, "mmol/L", "mmol/L");
    expect(converted).toBe(5.5);
    expect(factor).toBe(1);
  });

  it("returns original value for unknown unit pair", () => {
    const { converted, factor } = convertUnit(5.5, "mmol/L", "ng/dL");
    expect(converted).toBe(5.5);
    expect(factor).toBe(1);
  });

  it("returns original value when fromUnit is null", () => {
    const { converted, factor } = convertUnit(42, null, "mmol/L");
    expect(converted).toBe(42);
    expect(factor).toBe(1);
  });
});

describe("hasConversion", () => {
  it("returns true for pg/mL → pmol/L", () => expect(hasConversion("pg/mL", "pmol/L")).toBe(true));
  it("returns true for pmol/L → pg/mL", () => expect(hasConversion("pmol/L", "pg/mL")).toBe(true));
  it("returns false for same units",     () => expect(hasConversion("mmol/L", "mmol/L")).toBe(false));
  it("returns false for unknown pair",   () => expect(hasConversion("mmol/L", "ng/dL")).toBe(false));
  // Regression: Gemini returns lowercase units — must still find conversion rules
  it("returns true for mg/dl → mmol/L (case-insensitive)", () => expect(hasConversion("mg/dl", "mmol/L")).toBe(true));
  it("returns true for mg/dl → mmol/l (both lowercase)",   () => expect(hasConversion("mg/dl", "mmol/l")).toBe(true));
});

describe("deduplicateByUnitConversion", () => {
  // ── Unit-conversion duplicate (same measurement, two units) ─────────────
  it("removes pg/mL duplicate when pmol/L is also present (E2 two-column layout)", () => {
    const results = [
      { biomarkerName: "Estradiol (E2)", value: 3649.6, unit: "pmol/L" },
      { biomarkerName: "Estradiol (E2)", value: 993.8,  unit: "pg/mL" },  // 3649.6 * 0.2724 ≈ 993.8
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].unit).toBe("pmol/L");  // SI unit kept
  });

  it("removes mg/dL duplicate when mmol/L is also present (cholesterol two-column)", () => {
    const results = [
      { biomarkerName: "Cholesterol", value: 5.2,   unit: "mmol/L" },
      { biomarkerName: "Cholesterol", value: 201.0, unit: "mg/dL" },  // 5.2 * 38.67 ≈ 201
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].unit).toBe("mmol/L");
  });

  // ── Percentage variants are genuinely different — both kept ──────────────
  it("keeps BOTH absolute and percentage WBC differential rows", () => {
    const results = [
      { biomarkerName: "Neutrophils",   value: 3.5,  unit: "×10⁹/L" },
      { biomarkerName: "Neutrophils %", value: 62.0, unit: "%" },
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(2);
  });

  it("keeps BOTH Monocytes absolute and Monocytes % rows", () => {
    const results = [
      { biomarkerName: "Monocytes",   value: 0.5, unit: "×10⁹/L" },
      { biomarkerName: "Monocytes %", value: 4.2, unit: "%" },
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(2);
  });

  // ── Different biomarkers with same unit — both kept ──────────────────────
  it("keeps distinct biomarkers that happen to share a unit", () => {
    const results = [
      { biomarkerName: "LDL", value: 3.2, unit: "mmol/L" },
      { biomarkerName: "HDL", value: 1.5, unit: "mmol/L" },
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(2);
  });

  // ── Cross-name dedup is NOT performed — different biomarkers are always kept ──
  it("keeps Estradiol and Progesterone even when values happen to be unit-convertible", () => {
    // Cross-name comparison was removed: numeric coincidence via shared conversion factors
    // (e.g. Lp(a) 90 mg/dL ≈ HDL 2.33 mmol/L × 38.67) caused false-positive deduplication.
    // Same-name dedup handles the genuine two-column case; cross-name is never safe.
    const results = [
      { biomarkerName: "Estradiol (E2)", value: 3649.6, unit: "pmol/L" },
      { biomarkerName: "Progesterone",   value: 993.8,  unit: "pg/mL" },
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(2);  // both kept — no cross-name dedup
  });

  // ── Regression: Lp(a) must survive when HDL value coincidentally converts to ~90 ──
  it("keeps Lipoprotein (a) 90 mg/dL when HDL 2.33 mmol/L × 38.67 ≈ 90 (false-positive guard)", () => {
    const results = [
      { biomarkerName: "HDL Cholesterol", value: 2.33, unit: "mmol/L" },
      { biomarkerName: "Lipoprotein (a)", value: 90,   unit: "mg/dL"  },
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(2);
    expect(deduped.find(r => r.biomarkerName === "Lipoprotein (a)")).toBeDefined();
  });

  // ── No duplicates — all rows kept ────────────────────────────────────────
  it("returns all rows unchanged when no duplicates exist", () => {
    const results = [
      { biomarkerName: "Glucose",    value: 5.1, unit: "mmol/L" },
      { biomarkerName: "HbA1c",      value: 5.6, unit: "%" },
      { biomarkerName: "Creatinine", value: 68,  unit: "μmol/L" },
    ];
    expect(deduplicateByUnitConversion(results)).toHaveLength(3);
  });

  // ── Progesterone two-column layout ──────────────────────────────────────
  it("removes ng/mL duplicate when nmol/L Progesterone is also present", () => {
    const results = [
      { biomarkerName: "Progesterone", value: 42.4,   unit: "nmol/L" },
      { biomarkerName: "Progesterone", value: 13.356, unit: "ng/mL" }, // 42.4 × 0.315 ≈ 13.356
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].unit).toBe("nmol/L");
    expect(deduped[0].value).toBeCloseTo(42.4);
  });

  // ── Single-unit non-SI lab (no two-column) — kept as-is, save pipeline normalizes ──
  it("keeps Progesterone ng/mL result unchanged when no nmol/L counterpart exists", () => {
    // Simulates a lab that reports only in ng/mL — dedup is a no-op here.
    // normalizeToCanonical() in the save route will convert 13.356 → 42.5 nmol/L at ingest.
    const results = [
      { biomarkerName: "Progesterone", value: 13.356, unit: "ng/mL" },
    ];
    const deduped = deduplicateByUnitConversion(results);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].unit).toBe("ng/mL"); // save pipeline will normalize, not dedup
  });

  // ── Empty input ───────────────────────────────────────────────────────────
  it("handles empty array", () => {
    expect(deduplicateByUnitConversion([])).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// normalizeToCanonical
// ─────────────────────────────────────────────────────────────────────────────

describe("normalizeToCanonical", () => {
  // ── Estradiol: pg/mL → pmol/L ────────────────────────────────────────────
  it("converts Estradiol 993.8 pg/mL → ~3649 pmol/L, sets labUnit to pg/mL", () => {
    const { value, labUnit } = normalizeToCanonical(993.8, "pg/mL", "pmol/L");
    expect(value).toBeCloseTo(993.8 * 3.671, 1); // ≈ 3649.4
    expect(labUnit).toBe("pg/mL");
  });

  // ── Progesterone: ng/mL → nmol/L ─────────────────────────────────────────
  it("converts Progesterone 13.356 ng/mL → ~42.5 nmol/L, sets labUnit to ng/mL", () => {
    const { value, labUnit } = normalizeToCanonical(13.356, "ng/mL", "nmol/L");
    expect(value).toBeCloseTo(13.356 * 3.18, 1); // ≈ 42.5
    expect(labUnit).toBe("ng/mL");
  });

  // ── Vitamin D: ng/mL → nmol/L with biomarker-specific factor ────────────
  it("uses Vitamin D override factor 2.496 (not generic 3.18) when biomarkerId='vitd'", () => {
    const { value, labUnit } = normalizeToCanonical(25.0, "ng/mL", "nmol/L", "vitd");
    expect(value).toBeCloseTo(25.0 * 2.496, 2); // ≈ 62.4
    expect(labUnit).toBe("ng/mL");
  });

  it("Vitamin D without biomarkerId uses generic ng/mL→nmol/L factor (3.18)", () => {
    // Without the override, the generic Progesterone factor fires — demonstrating why
    // passing biomarkerId is important for Vitamin D specifically.
    const { value } = normalizeToCanonical(25.0, "ng/mL", "nmol/L");
    expect(value).toBeCloseTo(25.0 * 3.18, 1); // ≈ 79.5 — WRONG for Vit D, correct for Prog
  });

  // ── Already canonical — no conversion needed ──────────────────────────────
  it("returns value unchanged and labUnit null when unit already matches canonical", () => {
    const { value, labUnit } = normalizeToCanonical(3649.6, "pmol/L", "pmol/L");
    expect(value).toBe(3649.6);
    expect(labUnit).toBeNull();
  });

  // ── No canonical unit known (new biomarker) ───────────────────────────────
  it("returns value unchanged when canonicalUnit is null", () => {
    const { value, labUnit } = normalizeToCanonical(25.0, "ng/mL", null);
    expect(value).toBe(25.0);
    expect(labUnit).toBeNull();
  });

  it("returns value unchanged when canonicalUnit is undefined", () => {
    const { value, labUnit } = normalizeToCanonical(25.0, "ng/mL", undefined);
    expect(value).toBe(25.0);
    expect(labUnit).toBeNull();
  });

  // ── No conversion rule exists for the unit pair ───────────────────────────
  it("returns value unchanged when no conversion rule exists for the unit pair", () => {
    const { value, labUnit } = normalizeToCanonical(42, "mIU/L", "somethingOdd");
    expect(value).toBe(42);
    expect(labUnit).toBeNull();
  });

  // ── Cross-report scenario ─────────────────────────────────────────────────
  // Lab A (January): Estradiol 993.8 pg/mL — different lab, different unit
  // Lab B (March):   Estradiol 3649.6 pmol/L — canonical unit
  // After normalization both values are on the same scale → trend chart is meaningful.
  it("cross-report: Lab A pg/mL and Lab B pmol/L converge to the same scale", () => {
    // 993.8 pg/mL × 3.671 = 3648.24 pmol/L — use a Lab B value close to this
    const labA = normalizeToCanonical(993.8,  "pg/mL",  "pmol/L"); // → 3648.2 pmol/L
    const labB = normalizeToCanonical(3648.0, "pmol/L", "pmol/L"); // → 3648.0 pmol/L (no-op)

    // Both values are now on the same scale — small residual difference is just measurement noise
    expect(Math.abs(labA.value - labB.value)).toBeLessThan(5); // within 5 pmol/L (~0.1%)
    expect(labA.labUnit).toBe("pg/mL");             // Lab A provenance recorded
    expect(labB.labUnit).toBeNull();                 // Lab B already canonical
  });

  // ── Cross-report Vitamin D: ng/mL from one lab vs nmol/L from another ────
  it("cross-report: Vitamin D Lab A ng/mL and Lab B nmol/L converge with biomarker override", () => {
    const labA = normalizeToCanonical(25.0,  "ng/mL",  "nmol/L", "vitd"); // → 62.4 nmol/L
    const labB = normalizeToCanonical(62.4,  "nmol/L", "nmol/L", "vitd"); // → 62.4 nmol/L (no-op)

    expect(labA.value).toBeCloseTo(labB.value, 1);
    expect(labA.labUnit).toBe("ng/mL");
    expect(labB.labUnit).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// normalizeToCanonical — biomarker-specific overrides
// ─────────────────────────────────────────────────────────────────────────────

describe("normalizeToCanonical — biomarker-specific overrides", () => {
  it("Triglycerides 150 mg/dL → ~1.69 mmol/L (override 0.01129, not generic 0.02586)", () => {
    const { value, labUnit } = normalizeToCanonical(150, "mg/dL", "mmol/L", "trig");
    expect(value).toBeCloseTo(150 * 0.01129, 2); // ≈ 1.694
    expect(labUnit).toBe("mg/dL");
  });

  it("Glucose 90 mg/dL → ~5.0 mmol/L (override 0.05551, not generic 0.02586)", () => {
    const { value, labUnit } = normalizeToCanonical(90, "mg/dL", "mmol/L", "glu");
    expect(value).toBeCloseTo(90 * 0.05551, 2); // ≈ 4.996
    expect(labUnit).toBe("mg/dL");
  });

  it("Calcium 10.0 mg/dL → ~2.5 mmol/L (override 0.2495)", () => {
    const { value } = normalizeToCanonical(10.0, "mg/dL", "mmol/L", "ca");
    expect(value).toBeCloseTo(10.0 * 0.2495, 2); // ≈ 2.495
  });

  it("Uric Acid 6.0 mg/dL → ~357 μmol/L (override 59.485, not creatinine 88.42)", () => {
    const { value, labUnit } = normalizeToCanonical(6.0, "mg/dL", "μmol/L", "ua");
    expect(value).toBeCloseTo(6.0 * 59.485, 1); // ≈ 356.9
    expect(labUnit).toBe("mg/dL");
  });

  it("Bilirubin 1.2 mg/dL → ~20.5 μmol/L (override 17.1, not creatinine 88.42)", () => {
    const { value, labUnit } = normalizeToCanonical(1.2, "mg/dL", "μmol/L", "bili");
    expect(value).toBeCloseTo(1.2 * 17.1, 1); // ≈ 20.52
    expect(labUnit).toBe("mg/dL");
  });

  it("Urea 14.0 mg/dL → ~5.0 mmol/L (override 0.357)", () => {
    const { value } = normalizeToCanonical(14.0, "mg/dL", "mmol/L", "urea");
    expect(value).toBeCloseTo(14.0 * 0.357, 2); // ≈ 4.998
  });

  it("Phosphate 3.5 mg/dL → ~1.13 mmol/L (override 0.3229)", () => {
    const { value } = normalizeToCanonical(3.5, "mg/dL", "mmol/L", "phos");
    expect(value).toBeCloseTo(3.5 * 0.3229, 2); // ≈ 1.130
  });

  it("Total Testosterone 0.406 ng/mL → ~1.408 nmol/L (override 3.467, not progesterone 3.18)", () => {
    const { value, labUnit } = normalizeToCanonical(0.406, "ng/mL", "nmol/L", "testo");
    expect(value).toBeCloseTo(0.406 * 3.467, 3);
    expect(labUnit).toBe("ng/mL");
  });

  it("DHEA-S 157 ug/dL → ~4.260 μmol/L", () => {
    const { value, labUnit } = normalizeToCanonical(157, "ug/dL", "μmol/L", "dheas");
    expect(value).toBeCloseTo(157 * 0.02714, 3);
    expect(labUnit).toBe("ug/dL");
  });

  it("canonicalizes microgram unit variants before DHEA-S conversion", () => {
    expect(canonicalizeUnit("µg/dl")).toBe("ug/dL");
    expect(canonicalizeUnit("mcg/L")).toBe("ug/L");

    const { value } = normalizeToCanonical(157, "µg/dl", "umol/L", "dheas");
    expect(value).toBeCloseTo(157 * 0.02714, 3);
  });

  // ── Generic fallback: biomarkers with no override use CONVERSION_RULES ─────────
  // This is the "standard conversion" guarantee: if no biomarker-specific override
  // exists, normalizeToCanonical falls through to convertUnit → CONVERSION_RULES.

  it("Total Cholesterol (tc) 200 mg/dL → ~5.172 mmol/L via generic 0.02586", () => {
    const { value, labUnit } = normalizeToCanonical(200, "mg/dL", "mmol/L", "tc");
    expect(value).toBeCloseTo(200 * 0.02586, 3); // ≈ 5.172
    expect(labUnit).toBe("mg/dL"); // provenance recorded — conversion WAS applied
  });

  it("HDL Cholesterol (hdl) 75 mg/dL → ~1.940 mmol/L via generic 0.02586", () => {
    const { value, labUnit } = normalizeToCanonical(75, "mg/dL", "mmol/L", "hdl");
    expect(value).toBeCloseTo(75 * 0.02586, 3); // ≈ 1.940
    expect(labUnit).toBe("mg/dL");
  });

  it("LDL Cholesterol (ldl) 139 mg/dL → ~3.595 mmol/L via generic 0.02586", () => {
    const { value, labUnit } = normalizeToCanonical(139, "mg/dL", "mmol/L", "ldl");
    expect(value).toBeCloseTo(139 * 0.02586, 3); // ≈ 3.595
    expect(labUnit).toBe("mg/dL");
  });

  it("Creatinine (creat) 0.9 mg/dL → ~79.6 μmol/L via generic 88.42", () => {
    const { value, labUnit } = normalizeToCanonical(0.9, "mg/dL", "μmol/L", "creat");
    expect(value).toBeCloseTo(0.9 * 88.42, 1); // ≈ 79.6
    expect(labUnit).toBe("mg/dL");
  });

  it("No biomarkerId — still converts via generic rule", () => {
    const { value } = normalizeToCanonical(200, "mg/dL", "mmol/L");
    expect(value).toBeCloseTo(200 * 0.02586, 3); // ≈ 5.172
  });

  // Reverse directions
  it("Triglycerides 1.69 mmol/L → ~150 mg/dL (reverse override 88.57)", () => {
    const { value } = normalizeToCanonical(1.694, "mmol/L", "mg/dL", "trig");
    expect(value).toBeCloseTo(1.694 * 88.57, 0); // ≈ 150
  });

  it("Glucose 5.0 mmol/L → ~90 mg/dL (reverse override 18.016)", () => {
    const { value } = normalizeToCanonical(5.0, "mmol/L", "mg/dL", "glu");
    expect(value).toBeCloseTo(5.0 * 18.016, 1); // ≈ 90.08
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// parseSIUnit — dimensional parser
// ─────────────────────────────────────────────────────────────────────────────
describe("parseSIUnit", () => {
  it("parses mmol/L", () => {
    expect(parseSIUnit("mmol/L")).toEqual({ numPrefix: 1e-3, numBase: "mol", denPrefix: 1 });
  });
  it("parses μmol/L", () => {
    expect(parseSIUnit("μmol/L")).toEqual({ numPrefix: 1e-6, numBase: "mol", denPrefix: 1 });
  });
  it("parses mg/dL", () => {
    expect(parseSIUnit("mg/dL")).toEqual({ numPrefix: 1e-3, numBase: "g", denPrefix: 0.1 });
  });
  it("parses mg/L", () => {
    expect(parseSIUnit("mg/L")).toEqual({ numPrefix: 1e-3, numBase: "g", denPrefix: 1 });
  });
  it("parses ng/mL", () => {
    expect(parseSIUnit("ng/mL")).toEqual({ numPrefix: 1e-9, numBase: "g", denPrefix: 1e-3 });
  });
  it("parses pg/mL", () => {
    expect(parseSIUnit("pg/mL")).toEqual({ numPrefix: 1e-12, numBase: "g", denPrefix: 1e-3 });
  });
  it("parses IU/L (empty prefix)", () => {
    expect(parseSIUnit("IU/L")).toEqual({ numPrefix: 1, numBase: "IU", denPrefix: 1 });
  });
  it("parses mIU/L", () => {
    expect(parseSIUnit("mIU/L")).toEqual({ numPrefix: 1e-3, numBase: "IU", denPrefix: 1 });
  });
  it("parses mIU/ml (lowercase denominator)", () => {
    expect(parseSIUnit("mIU/ml")).toEqual({ numPrefix: 1e-3, numBase: "IU", denPrefix: 1e-3 });
  });
  it("parses ug/dL (canonicalized micro-gram)", () => {
    expect(parseSIUnit("ug/dL")).toEqual({ numPrefix: 1e-6, numBase: "g", denPrefix: 0.1 });
  });
  it("parses pmol/L", () => {
    expect(parseSIUnit("pmol/L")).toEqual({ numPrefix: 1e-12, numBase: "mol", denPrefix: 1 });
  });
  it("returns null for % (no slash)", () => {
    expect(parseSIUnit("%")).toBeNull();
  });
  it("returns null for ×10⁹/L (unknown base)", () => {
    expect(parseSIUnit("×10⁹/L")).toBeNull();
  });
  it("returns null for mmol/X (denominator not *L)", () => {
    expect(parseSIUnit("mmol/X")).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// deriveDimensionalFactor — algebraic factor derivation
// ─────────────────────────────────────────────────────────────────────────────
describe("deriveDimensionalFactor", () => {
  it("mmol/L → μmol/L = 1000 (SI prefix ×1000)", () => {
    expect(deriveDimensionalFactor("mmol/L", "μmol/L")).toBeCloseTo(1000, 6);
  });
  it("μmol/L → mmol/L = 0.001 (SI prefix ÷1000)", () => {
    expect(deriveDimensionalFactor("μmol/L", "mmol/L")).toBeCloseTo(0.001, 9);
  });
  it("mg/dL → mg/L = 10 (volume dL→L)", () => {
    expect(deriveDimensionalFactor("mg/dL", "mg/L")).toBeCloseTo(10, 6);
  });
  it("mg/L → mg/dL = 0.1 (volume L→dL)", () => {
    expect(deriveDimensionalFactor("mg/L", "mg/dL")).toBeCloseTo(0.1, 6);
  });
  it("IU/L → mIU/L = 1000 (SI prefix)", () => {
    expect(deriveDimensionalFactor("IU/L", "mIU/L")).toBeCloseTo(1000, 6);
  });
  it("mIU/L → IU/L = 0.001", () => {
    expect(deriveDimensionalFactor("mIU/L", "IU/L")).toBeCloseTo(0.001, 9);
  });
  it("pmol/L → nmol/L = 0.001", () => {
    expect(deriveDimensionalFactor("pmol/L", "nmol/L")).toBeCloseTo(0.001, 9);
  });
  it("ng/mL → pg/mL = 1000 (nano→pico in same volume)", () => {
    expect(deriveDimensionalFactor("ng/mL", "pg/mL")).toBeCloseTo(1000, 6);
  });
  it("mg/dL → mmol/L = null (mass↔mole, needs molecular weight)", () => {
    expect(deriveDimensionalFactor("mg/dL", "mmol/L")).toBeNull();
  });
  it("pg/mL → pmol/L = null (mass↔mole)", () => {
    expect(deriveDimensionalFactor("pg/mL", "pmol/L")).toBeNull();
  });
  it("ng/mL → nmol/L = null (mass↔mole)", () => {
    expect(deriveDimensionalFactor("ng/mL", "nmol/L")).toBeNull();
  });
  it("% → null (unparseable)", () => {
    expect(deriveDimensionalFactor("%", "mmol/L")).toBeNull();
  });
  it("mmol/L → ng/dL = null (mol vs g — bases differ)", () => {
    expect(deriveDimensionalFactor("mmol/L", "ng/dL")).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// convertUnit — dimensional engine fires as automatic fallback
// ─────────────────────────────────────────────────────────────────────────────
describe("convertUnit — dimensional engine fallback", () => {
  it("0.27 mmol/L → 270 μmol/L (motivating bug — Uric Acid)", () => {
    const { converted, factor } = convertUnit(0.27, "mmol/L", "μmol/L");
    expect(converted).toBeCloseTo(270, 4);
    expect(factor).toBeCloseTo(1000, 0);
  });
  it("270 μmol/L → 0.27 mmol/L (reverse)", () => {
    const { converted } = convertUnit(270, "μmol/L", "mmol/L");
    expect(converted).toBeCloseTo(0.27, 6);
  });
  it("5.0 mg/dL → 50 mg/L (volume unit change)", () => {
    const { converted } = convertUnit(5.0, "mg/dL", "mg/L");
    expect(converted).toBeCloseTo(50, 4);
  });
  it("2.5 IU/L → 2500 mIU/L", () => {
    const { converted } = convertUnit(2.5, "IU/L", "mIU/L");
    expect(converted).toBeCloseTo(2500, 0);
  });
  it("mg/dL → mmol/L still uses CONVERSION_RULES (mass↔mole, not dimensional)", () => {
    const { factor } = convertUnit(200, "mg/dL", "mmol/L");
    expect(factor).toBe(0.02586); // exact CONVERSION_RULES cholesterol factor
  });
  it("truly unknown pair (mmol/L → ng/dL) returns factor 1", () => {
    const { converted, factor } = convertUnit(5.5, "mmol/L", "ng/dL");
    expect(converted).toBe(5.5);
    expect(factor).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// hasConversion — dimensional engine pairs are now recognised
// ─────────────────────────────────────────────────────────────────────────────
describe("hasConversion — dimensional engine pairs", () => {
  it("returns true for mmol/L → μmol/L", () => expect(hasConversion("mmol/L", "μmol/L")).toBe(true));
  it("returns true for μmol/L → mmol/L", () => expect(hasConversion("μmol/L", "mmol/L")).toBe(true));
  it("returns true for IU/L → mIU/L",    () => expect(hasConversion("IU/L", "mIU/L")).toBe(true));
  it("returns true for mg/dL → mg/L",    () => expect(hasConversion("mg/dL", "mg/L")).toBe(true));
  it("returns false for truly unknown pair", () => expect(hasConversion("mg/dL", "somethingOdd")).toBe(false));
});

// ─────────────────────────────────────────────────────────────────────────────
// normalizeToCanonical — regression + warning behaviour
// ─────────────────────────────────────────────────────────────────────────────
describe("normalizeToCanonical — dimensional engine + console.warn", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("Uric Acid 0.27 mmol/L → 270 μmol/L (regression: was stored as 0.27 μmol/L)", () => {
    const { value, labUnit } = normalizeToCanonical(0.27, "mmol/L", "μmol/L");
    expect(value).toBeCloseTo(270, 4);
    expect(labUnit).toBe("mmol/L");
  });

  it("warns exactly once with structured context for an unresolvable unit pair", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { value, labUnit } = normalizeToCanonical(42, "mIU/L", "somethingOdd");
    expect(value).toBe(42);
    expect(labUnit).toBeNull();
    expect(warnSpy).toHaveBeenCalledOnce();
    expect(warnSpy.mock.calls[0][0]).toBe("[units] no conversion rule found");
    expect(warnSpy.mock.calls[0][1]).toMatchObject({ from: "mIU/L", to: "somethingOdd", biomarkerId: null });
  });

  it("does NOT warn when units are already the same", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    normalizeToCanonical(270, "μmol/L", "μmol/L");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("does NOT warn when conversion succeeds via dimensional engine", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    normalizeToCanonical(0.27, "mmol/L", "μmol/L");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("does NOT warn when canonicalUnit is null (new biomarker)", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    normalizeToCanonical(42, "mmol/L", null);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("includes biomarkerId in the warning context when provided", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    normalizeToCanonical(42, "mIU/L", "somethingOdd", "tsh");
    expect(warnSpy.mock.calls[0][1]).toMatchObject({ biomarkerId: "tsh" });
  });
});
