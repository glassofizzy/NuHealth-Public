import { describe, it, expect } from "vitest";
import {
  doseAmount, doseText, guidelineLabel,
  convertDose, parseDoseValue, parseDoseToUnit,
  parseDoseRange, computeDoseAxis, parseRdaDisplay, pickBandGuideline,
} from "@/components/treatments/doseParse";
import type { DoseGuideline } from "@/components/treatments/drawerTypes";

const g = (over: Partial<DoseGuideline>): DoseGuideline => ({
  label: null, kind: "maintenance", evidence: "strong",
  dose_min: null, dose_max: null, dose_per_kg: null,
  unit: "mg", ul: null, protocol_phase: null, protocol_note: null, rationale: null,
  ...over,
});

describe("doseAmount / doseText / guidelineLabel", () => {
  it("promotes ≥1000 mg to g", () => {
    expect(doseAmount(2000, "mg")).toBe("2 g");
    expect(doseAmount(1500, "mg")).toBe("1.5 g");
    expect(doseAmount(800, "mg")).toBe("800 mg");
    expect(doseAmount(400, "mcg")).toBe("400 mcg");
  });
  it("renders ranges, per-kg and single values", () => {
    expect(doseText(g({ dose_min: 400, dose_max: 800, unit: "mcg" }))).toBe("400–800 mcg");
    expect(doseText(g({ dose_per_kg: 20 }))).toBe("20 mg/kg");
    expect(doseText(g({ dose_min: 100, dose_max: 100 }))).toBe("100 mg");
    expect(doseText(g({}))).toBe("—");
  });
  it("labels fall back to the kind", () => {
    expect(guidelineLabel(g({ label: " Pregnancy " }))).toBe("Pregnancy");
    expect(guidelineLabel(g({ kind: "rda" }))).toBe("RDA");
  });
});

describe("convertDose", () => {
  it("converts between mass units", () => {
    expect(convertDose(1000, "mcg", "mg")).toBe(1);
    expect(convertDose(2, "g", "mg")).toBe(2000);
    expect(convertDose(0.5, "mg", "mcg")).toBe(500);
    expect(convertDose(30, "mg", "mg")).toBe(30);
  });
  it("never converts IU", () => {
    expect(convertDose(1000, "IU", "mg")).toBeNull();
    expect(convertDose(5, "mg", "IU")).toBeNull();
    expect(convertDose(1000, "IU", "IU")).toBe(1000);
  });
});

describe("parseDoseValue", () => {
  it("reads simple amount + unit from free text", () => {
    expect(parseDoseValue("200 mg")).toEqual({ value: 200, unit: "mg" });
    expect(parseDoseValue("400mcg daily")).toEqual({ value: 400, unit: "mcg" });
    expect(parseDoseValue("Take 1,000 IU with food")).toEqual({ value: 1000, unit: "IU" });
    expect(parseDoseValue("5 g creatine")).toEqual({ value: 5, unit: "g" });
    expect(parseDoseValue("800 µg")).toEqual({ value: 800, unit: "mcg" });
  });
  it("handles N × M unit multipliers", () => {
    expect(parseDoseValue("2 x 500 mg caps")).toEqual({ value: 1000, unit: "mg" });
    expect(parseDoseValue("3×5 g scoops")).toEqual({ value: 15, unit: "g" });
  });
  it("rejects text without a trustworthy unit", () => {
    expect(parseDoseValue("2 capsules daily")).toBeNull();
    expect(parseDoseValue("50 gummies")).toBeNull(); // "g" must be its own word
    expect(parseDoseValue("")).toBeNull();
    expect(parseDoseValue(null)).toBeNull();
  });
});

describe("parseDoseRange", () => {
  it("reads the first min–max range from free text (the magnesium rda_display)", () => {
    expect(parseDoseRange("310–420 mg/day adults (varies by sex and age); 350–360 mg pregnant"))
      .toEqual({ min: 310, max: 420, unit: "mg" });
  });
  it("accepts hyphen / em-dash / 'to' separators", () => {
    expect(parseDoseRange("400-800 mcg daily")).toEqual({ min: 400, max: 800, unit: "mcg" });
    expect(parseDoseRange("1—2 g with meals")).toEqual({ min: 1, max: 2, unit: "g" });
    expect(parseDoseRange("600 to 800 IU")).toEqual({ min: 600, max: 800, unit: "IU" });
  });
  it("rejects single values, inverted ranges and missing units", () => {
    expect(parseDoseRange("400 mcg daily")).toBeNull();
    expect(parseDoseRange("420–310 mg")).toBeNull();
    expect(parseDoseRange("310–420 capsules")).toBeNull();
    expect(parseDoseRange("")).toBeNull();
    expect(parseDoseRange(null)).toBeNull();
  });
});

describe("computeDoseAxis", () => {
  it("pads 10% beyond the lowest and highest plotted points", () => {
    // normal ordering: RDA 400 < UL 1000, dose 600
    const { axisMin, axisMax } = computeDoseAxis([400, 1000, 600]);
    expect(axisMin).toBeCloseTo(340, 8);
    expect(axisMax).toBeCloseTo(1060, 8);
  });
  it("is order-agnostic when UL < RDA (magnesium: RDA 420, UL 350, dose 500)", () => {
    const { axisMin, axisMax } = computeDoseAxis([420, 350, 500]);
    expect(axisMin).toBeCloseTo(335, 8); // 350 - 150·0.1
    expect(axisMax).toBeCloseTo(515, 8); // 500 + 150·0.1
    expect(axisMin).toBeLessThan(axisMax); // never inverts
  });
  it("keeps a dose far beyond the limit inside the axis", () => {
    const { axisMin, axisMax } = computeDoseAxis([320, 350, 2000]);
    expect(axisMax).toBeCloseTo(2168, 8);
    expect(axisMin).toBeLessThanOrEqual(320);
  });
  it("floors the span at 1 so equal points still render mid-axis", () => {
    const { axisMin, axisMax } = computeDoseAxis([320, 320, 320]);
    expect(axisMin).toBeCloseTo(319.9, 8);
    expect(axisMax).toBeCloseTo(320.1, 8);
  });
  it("clamps the axis floor at 0", () => {
    expect(computeDoseAxis([5, 500]).axisMin).toBe(0);
  });
});

describe("parseRdaDisplay", () => {
  it("parses a normal RDA display", () => {
    expect(parseRdaDisplay("310–420 mg/day adults", "mg")).toBe(420);
  });
  it("returns null when the text declares no RDA exists (creatine)", () => {
    expect(parseRdaDisplay(
      "No established RDA; endogenous synthesis ~1 g/day plus ~1 g/day from omnivore diet. General supplemental baseline: 3–5 g/day maintenance.",
      "g",
    )).toBeNull();
    expect(parseRdaDisplay("No official RDA set; typical intake 200 mg", "mg")).toBeNull();
  });
});

describe("pickBandGuideline", () => {
  const matched = (over: Partial<{ baseline: DoseGuideline | null; situational: DoseGuideline[]; protocol: DoseGuideline[] }>) => ({
    baseline: null, situational: [], protocol: [], ...over,
  });
  it("uses the baseline when it carries a range", () => {
    const b = g({ kind: "rda", dose_min: 320, dose_max: 320 });
    expect(pickBandGuideline(matched({ baseline: b }))).toBe(b);
  });
  it("falls back to a strong maintenance protocol range (creatine 3–5 g)", () => {
    const general = g({ kind: "general" }); // no dose at all
    const loading = g({ kind: "performance", dose_per_kg: 0.3, unit: "g", protocol_phase: "loading" });
    const maintenance = g({ kind: "maintenance", dose_min: 3, dose_max: 5, unit: "g", protocol_phase: "maintenance" });
    expect(pickBandGuideline(matched({ baseline: general, protocol: [loading, maintenance] }))).toBe(maintenance);
  });
  it("falls back to a strong situational range when there is no maintenance row", () => {
    const situ = g({ kind: "therapeutic", dose_min: 400, dose_max: 600 });
    expect(pickBandGuideline(matched({ situational: [situ] }))).toBe(situ);
  });
  it("skips weak evidence and per-kg-only guidelines", () => {
    const weak = g({ kind: "maintenance", dose_min: 3, dose_max: 5, evidence: "weak", protocol_phase: "maintenance" });
    const perKg = g({ kind: "performance", dose_per_kg: 0.3, protocol_phase: "maintenance" });
    expect(pickBandGuideline(matched({ protocol: [weak, perKg] }))).toBeNull();
    expect(pickBandGuideline(null)).toBeNull();
  });
});

describe("parseDoseToUnit", () => {
  it("converts a parsed dose into the guideline unit", () => {
    expect(parseDoseToUnit("0.8 mg folate", "mcg")).toBe(800);
    expect(parseDoseToUnit("2 x 100 mcg", "mcg")).toBe(200);
  });
  it("returns null on IU↔mass mismatch or unparseable text", () => {
    expect(parseDoseToUnit("2000 IU", "mg")).toBeNull();
    expect(parseDoseToUnit("one capsule", "mg")).toBeNull();
  });
});
