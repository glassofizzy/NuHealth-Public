/**
 * mapVaccineDoses — the vaccine domain's coerce step for the shared extractStructured
 * pipeline. The vision call, JSON parsing, PII consent gate, and trace logging are owned
 * by the shared pipeline + the route; this unit covers the dose mapping/validation only.
 */

import { describe, it, expect } from "vitest";
import { mapVaccineDoses } from "../vaccineExtractor";

describe("mapVaccineDoses", () => {
  it("maps a dose object, resolves a known vaccine id, and keeps a valid ISO date", () => {
    const doses = mapVaccineDoses(
      [{ vaccineName: "Influenza", doseNum: 1, date: "2026-01-01", confidence: 0.9 }],
      ["flu"],
    );
    expect(doses).toHaveLength(1);
    expect(doses[0].vaccineName).toBe("Influenza");
    expect(doses[0].vaccineId).toBe("flu"); // via VACCINE_ALIASES (influenza → flu)
    expect(doses[0].date).toBe("2026-01-01");
    expect(doses[0].flagged).toEqual([]); // has date, name, confidence ≥ 0.7
  });

  it("flags missing date and low confidence, and leaves an unmatched name unresolved", () => {
    const [dose] = mapVaccineDoses(
      [{ vaccineName: "Unobtanium Vaccine", doseNum: null, date: "not-a-date", confidence: 0.4 }],
      ["flu"],
    );
    expect(dose.date).toBeNull();        // non-ISO date rejected
    expect(dose.vaccineId).toBeNull();   // no alias/fuzzy match
    expect(dose.flagged).toContain("date");
    expect(dose.flagged).toContain("confidence");
  });

  it("flags an empty vaccine name", () => {
    const [dose] = mapVaccineDoses(
      [{ vaccineName: "", date: "2026-01-01", confidence: 0.9 }],
      ["flu"],
    );
    expect(dose.flagged).toContain("vaccineName");
  });

  it("returns [] for a non-array payload", () => {
    expect(mapVaccineDoses({ not: "an array" }, ["flu"])).toEqual([]);
    expect(mapVaccineDoses(null, ["flu"])).toEqual([]);
  });
});
