import { describe, it, expect } from "vitest";
import { computeStatus, statusDirection } from "../db";
import type { RefRange } from "../db";

// Minimal RefRange fixture with wide optimal zone so boundary tests focus on ref bounds
function range(overrides: Partial<RefRange>): RefRange {
  return {
    id: "test", biomarker_id: "test",
    ref_min: 0, ref_max: 100,
    optimal_min: 0, optimal_max: 100,
    ref_text: null, gender: null,
    age_min: null, age_max: null,
    cycle_phase: null, label: null,
    ref_min_inclusive: 1,
    ref_max_inclusive: 1,
    ethnicity: null,
    ...overrides,
  };
}

describe("computeStatus — inclusive bounds (default, ref_max_inclusive = 1)", () => {
  it("value within range → optimal", () =>
    expect(computeStatus(50, range({}))).toBe("optimal"));

  it("value = ref_max → optimal (inclusive)", () =>
    expect(computeStatus(100, range({}))).toBe("optimal"));

  it("value = ref_min → optimal (inclusive)", () =>
    expect(computeStatus(0, range({}))).toBe("optimal"));

  it("value above ref_max → atrisk", () =>
    expect(computeStatus(101, range({}))).toBe("atrisk"));

  it("value below ref_min → atrisk", () =>
    expect(computeStatus(-1, range({ ref_min: 0 }))).toBe("atrisk"));
});

describe("computeStatus — exclusive upper bound (ref_max_inclusive = 0)", () => {
  const excl = range({ ref_max: 20, optimal_max: 20, ref_max_inclusive: 0 });

  it("value < ref_max → optimal",  () => expect(computeStatus(15, excl)).toBe("optimal"));
  it("value = ref_max → atrisk",   () => expect(computeStatus(20, excl)).toBe("atrisk"));
  it("value > ref_max → atrisk",   () => expect(computeStatus(25, excl)).toBe("atrisk"));
});

describe("computeStatus — exclusive lower bound (ref_min_inclusive = 0)", () => {
  const excl = range({ ref_min: 90, optimal_min: 90, ref_min_inclusive: 0 });

  it("value > ref_min → optimal",  () => expect(computeStatus(91, excl)).toBe("optimal"));
  it("value = ref_min → atrisk",   () => expect(computeStatus(90, excl)).toBe("atrisk"));
  it("value < ref_min → atrisk",   () => expect(computeStatus(89, excl)).toBe("atrisk"));
});

describe("computeStatus — Rheumatoid Factor regression (the original bug)", () => {
  it("RF=20 with <20 IU/mL (exclusive) → atrisk", () => {
    const rfExclusive = range({ ref_min: 0, ref_max: 20, optimal_min: 0, optimal_max: 20, ref_max_inclusive: 0 });
    expect(computeStatus(20, rfExclusive)).toBe("atrisk");
  });

  it("RF=19 with <20 IU/mL (exclusive) → optimal", () => {
    const rfExclusive = range({ ref_min: 0, ref_max: 20, optimal_min: 0, optimal_max: 20, ref_max_inclusive: 0 });
    expect(computeStatus(19, rfExclusive)).toBe("optimal");
  });

  it("RF=20 with ≤29 IU/mL (inclusive) → optimal", () => {
    const rfInclusive = range({ ref_min: 0, ref_max: 29, optimal_min: 0, optimal_max: 29, ref_max_inclusive: 1 });
    expect(computeStatus(20, rfInclusive)).toBe("optimal");
  });

  it("RF=30 with ≤29 IU/mL (inclusive) → atrisk", () => {
    const rfInclusive = range({ ref_min: 0, ref_max: 29, optimal_min: 0, optimal_max: 29, ref_max_inclusive: 1 });
    expect(computeStatus(30, rfInclusive)).toBe("atrisk");
  });
});

describe("computeStatus — borderline zone", () => {
  it("value in ref range but outside optimal → borderline", () => {
    const r = range({ ref_min: 0, ref_max: 100, optimal_min: 20, optimal_max: 80 });
    expect(computeStatus(10, r)).toBe("borderline");
    expect(computeStatus(90, r)).toBe("borderline");
  });
});

describe("computeStatus — null bounds (open-ended ranges)", () => {
  it("null ref_max treated as Infinity → never too high", () => {
    const r = range({ ref_max: null, optimal_max: null });
    expect(computeStatus(999999, r)).toBe("optimal");
  });

  it("null ref_min treated as -Infinity → never too low", () => {
    const r = range({ ref_min: null, optimal_min: null });
    expect(computeStatus(0, r)).toBe("optimal");
  });
});

describe("computeStatus — qualitative equivalence", () => {
  const qual = (expected: string) => ({ ...range({}), qualitative_expected: expected });

  it("'Nil' matches expected 'Negative' → optimal", () =>
    expect(computeStatus(0, qual("Negative"), "Nil")).toBe("optimal"));

  it("'None' matches expected 'Negative' → optimal", () =>
    expect(computeStatus(0, qual("Negative"), "None")).toBe("optimal"));

  it("exact match (case-insensitive) → optimal", () =>
    expect(computeStatus(0, qual("Clear"), "clear")).toBe("optimal"));

  it("'Cloudy' vs expected 'Clear' → atrisk (not a negative-equivalent)", () =>
    expect(computeStatus(0, qual("Clear"), "Cloudy")).toBe("atrisk"));

  it("'Trace' vs expected 'Negative' → atrisk (trace is not negative)", () =>
    expect(computeStatus(0, qual("Negative"), "Trace")).toBe("atrisk"));
});

describe("statusDirection", () => {
  it("value above ref_max → high", () =>
    expect(statusDirection(10, { ref_min: 0, ref_max: 5 })).toBe("high"));
  it("value below ref_min → low", () =>
    expect(statusDirection(-1, { ref_min: 0, ref_max: 5 })).toBe("low"));
  it("value in range → null", () =>
    expect(statusDirection(3, { ref_min: 0, ref_max: 5 })).toBeNull());
});
