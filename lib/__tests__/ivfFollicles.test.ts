import { describe, it, expect } from "vitest";
import {
  normalizeFollicles,
  groupFollicles,
  detectEndoUnit,
} from "../ivfUtils";

describe("normalizeFollicles", () => {
  it("T-A-FOL-1: grouped input expands to individual array", () => {
    const result = normalizeFollicles({
      mode: "grouped",
      data: [
        { size: 12, count: 5 },
        { size: 11, count: 3 },
      ],
    });
    expect(result.values).toEqual([12, 12, 12, 12, 12, 11, 11, 11]);
    expect(result.warnings).toHaveLength(0);
  });

  it("T-A-FOL-2: individual input passes through unchanged", () => {
    const result = normalizeFollicles({
      mode: "individual",
      data: [21, 17, 17, 16],
    });
    expect(result.values).toEqual([21, 17, 17, 16]);
    expect(result.warnings).toHaveLength(0);
  });

  it("T-A-FOL-3: empty grouped input returns empty array (no crash)", () => {
    const result = normalizeFollicles({ mode: "grouped", data: [] });
    expect(result.values).toEqual([]);
    expect(result.warnings).toHaveLength(0);
  });

  it("T-A-FOL-3b: empty individual input returns empty array (no crash)", () => {
    const result = normalizeFollicles({ mode: "individual", data: [] });
    expect(result.values).toEqual([]);
    expect(result.warnings).toHaveLength(0);
  });

  it("T-A-FOL-6: suspiciously large follicle (>40mm) — flag but normalize", () => {
    const result = normalizeFollicles({ mode: "individual", data: [45, 17] });
    expect(result.values).toContain(45);
    expect(result.values).toContain(17);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].value).toBe(45);
    expect(result.warnings[0].message).toMatch(/unusual follicle size/i);
  });

  it("flags follicle < 1mm in individual mode", () => {
    const result = normalizeFollicles({ mode: "individual", data: [0.5, 12] });
    expect(result.values).toContain(0.5);
    expect(result.warnings.some(w => w.value === 0.5)).toBe(true);
  });

  it("flags follicle < 1mm in grouped mode", () => {
    const result = normalizeFollicles({
      mode: "grouped",
      data: [{ size: 0.5, count: 3 }],
    });
    expect(result.values).toEqual([0.5, 0.5, 0.5]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].value).toBe(0.5);
  });

  it("T-EDGE-11: range entries flagged as unresolved", () => {
    const result = normalizeFollicles({ mode: "individual", data: ["10-12", 15] });
    expect(result.values).toEqual([15]);
    expect(result.unresolved).toEqual(["10-12"]);
    expect(result.warnings.some(w => String(w.value) === "10-12")).toBe(true);
    expect(result.warnings[0].message).toMatch(/range/i);
  });

  it("non-numeric string produces a warning but no value", () => {
    const result = normalizeFollicles({ mode: "individual", data: ["abc", 12] });
    expect(result.values).toEqual([12]);
    expect(result.warnings.some(w => String(w.value).includes("abc"))).toBe(true);
  });
});

describe("groupFollicles", () => {
  it("T-A-FOL-4: derives descending grouped counts from individual array", () => {
    const result = groupFollicles([21, 17, 17, 16, 16, 16, 16, 15, 15, 15, 12, 12, 12]);
    expect(result).toEqual([
      { size: 21, count: 1 },
      { size: 17, count: 2 },
      { size: 16, count: 4 },
      { size: 15, count: 3 },
      { size: 12, count: 3 },
    ]);
  });

  it("T-A-FOL-5: all-same size collapses to single group", () => {
    const result = groupFollicles([10, 10, 10, 10, 10]);
    expect(result).toEqual([{ size: 10, count: 5 }]);
  });

  it("empty array returns empty array", () => {
    expect(groupFollicles([])).toEqual([]);
  });

  it("single follicle returns single group", () => {
    expect(groupFollicles([14])).toEqual([{ size: 14, count: 1 }]);
  });
});

describe("detectEndoUnit", () => {
  it("T-A-FOL-7a: value < 2 and > 0 treated as likely cm", () => {
    const result = detectEndoUnit(0.91);
    expect(result).not.toBeNull();
    expect(result!.suspected).toBe("cm");
    expect(result!.suggestedMm).toBeCloseTo(9.1, 1);
  });

  it("T-A-FOL-7b: normal mm value returns mm with same suggestedMm", () => {
    const result = detectEndoUnit(9.1);
    expect(result).not.toBeNull();
    expect(result!.suspected).toBe("mm");
    expect(result!.suggestedMm).toBe(9.1);
  });

  it("T-A-FOL-7c: zero returns null (zero is zero, no guess)", () => {
    const result = detectEndoUnit(0);
    expect(result).toBeNull();
  });

  it("T-EDGE-10: typo value like 71 → suggests 7.1mm", () => {
    const result = detectEndoUnit(71);
    expect(result).not.toBeNull();
    expect(result!.suspected).toBe("typo");
    expect(result!.suggestedMm).toBeCloseTo(7.1, 1);
    expect(result!.message).toMatch(/7\.1mm/);
  });

  it("boundary: value of 2.0 returns mm (2 is ≥ 2, not suspected cm)", () => {
    const result = detectEndoUnit(2.0);
    expect(result).not.toBeNull();
    expect(result!.suspected).toBe("mm");
  });

  it("value > 200 does not trigger typo detection", () => {
    const result = detectEndoUnit(250);
    // 250/10 = 25mm which is > 20, so candidate doesn't satisfy range condition
    expect(result).not.toBeNull();
    expect(result!.suspected).toBe("mm");
  });
});
