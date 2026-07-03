import { describe, it, expect } from "vitest";
import { validateRetrievalOutcome } from "../ivfRetrievalUtils";
import type { RetrievalOutcomeInput } from "../db";

// ── validateRetrievalOutcome ──────────────────────────────────────────────────

describe("validateRetrievalOutcome", () => {
  it("T-VAL-1: mature > retrieved → warning on eggs_mature", () => {
    const result = validateRetrievalOutcome({
      eggs_retrieved: 8,
      eggs_mature: 10,
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].field).toBe("eggs_mature");
    expect(result.warnings[0].message).toMatch(/cannot exceed eggs retrieved/i);
  });

  it("T-VAL-2: fertilized > mature → warning on eggs_fertilized", () => {
    const result = validateRetrievalOutcome({
      eggs_retrieved: 10,
      eggs_mature: 8,
      eggs_fertilized: 9,
    });
    expect(result.warnings.some(w => w.field === "eggs_fertilized")).toBe(true);
  });

  it("T-VAL-3: blastocysts total > fertilized → warning on blastocysts", () => {
    const result = validateRetrievalOutcome({
      eggs_retrieved: 10,
      eggs_mature: 8,
      eggs_fertilized: 5,
      blastocysts: [
        { day: 5, grade: "6AA", count: 4 },
        { day: 6, grade: "5BB", count: 3 }, // total = 7 > 5
      ],
    });
    expect(result.warnings.some(w => w.field === "blastocysts")).toBe(true);
  });

  it("T-VAL-4: valid case with all metrics in range → no warnings", () => {
    const result = validateRetrievalOutcome({
      eggs_retrieved: 10,
      eggs_mature: 8,
      eggs_fertilized: 6,
      blastocysts: [
        { day: 5, grade: "6AA", count: 2 },
        { day: 6, grade: "5BB", count: 2 }, // total = 4 ≤ 6 fertilized
      ],
    });
    expect(result.warnings).toHaveLength(0);
  });

  it("T-VAL-5: zero values are valid (0 eggs retrieved, 0 mature) → no warnings", () => {
    const result = validateRetrievalOutcome({
      eggs_retrieved: 0,
      eggs_mature: 0,
      eggs_fertilized: 0,
    });
    expect(result.warnings).toHaveLength(0);
  });

  it("T-VAL-6: null values skip the check (unknown data is not invalid)", () => {
    // No values provided → nothing to compare
    const result = validateRetrievalOutcome({
      eggs_retrieved: null,
      eggs_mature: null,
      eggs_fertilized: null,
    });
    expect(result.warnings).toHaveLength(0);
  });

  it("T-VAL-6b: null for one field and value for another skips that comparison", () => {
    // mature is null → can't compare retrieved vs mature
    const result = validateRetrievalOutcome({
      eggs_retrieved: 10,
      eggs_mature: null,
      eggs_fertilized: 8,
    });
    // fertilized vs mature skipped (mature is null); retrieved vs mature skipped too
    expect(result.warnings).toHaveLength(0);
  });

  it("T-VAL-7: cancelled status suppresses all warnings", () => {
    // These numbers would normally produce 3 warnings
    const result = validateRetrievalOutcome({
      eggs_retrieved: 3,
      eggs_mature: 10,   // > retrieved
      eggs_fertilized: 12, // > mature
      blastocysts: [{ day: 5, grade: "6AA", count: 20 }], // > fertilized
      status: "cancelled",
    });
    expect(result.warnings).toHaveLength(0);
  });
});
