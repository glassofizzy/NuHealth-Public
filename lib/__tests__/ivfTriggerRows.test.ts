import { describe, it, expect } from "vitest";
import { deriveTriggerMedRows, getTriggerMedDose } from "../../components/ivf/StimTable";
import type { StimDayRow } from "../db";

// ── Minimal StimDayRow factory ─────────────────────────────────────────────────

function makeDay(
  date: string,
  triggerMeds?: { name: string; dose: number; unit: string }[],
  triggerTime?: string | null
): StimDayRow {
  const trigger_data = triggerMeds
    ? {
        time: triggerTime ?? null,
        meds: triggerMeds,
        isDual: false,
        retrievalDatetime: null,
      }
    : null;

  return {
    id: null,
    date,
    cycle_day: 1,
    day_type: null,
    medications: [],
    follicles: [],
    endo_thickness: null,
    trigger_data,
    clinical_notes: [],
    source: "none",
    labs: {},
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("deriveTriggerMedRows", () => {
  // T-TR-1: empty when no days have trigger data
  it("T-TR-1: returns [] when no days have trigger data", () => {
    const days = [
      makeDay("2026-04-01"),
      makeDay("2026-04-02"),
    ];
    expect(deriveTriggerMedRows(days)).toEqual([]);
  });

  // T-TR-2: returns unique names across multiple days
  it("T-TR-2: returns unique trigger med names across multiple trigger days", () => {
    const days = [
      makeDay("2026-04-08", [
        { name: "Ovidrel", dose: 250, unit: "mcg" },
        { name: "Buserelin", dose: 0.5, unit: "mg" },
      ], "22:00"),
      makeDay("2026-04-09"),
      // Second trigger day with overlapping and new name
      makeDay("2026-04-10", [
        { name: "Ovidrel", dose: 250, unit: "mcg" },
      ], "21:00"),
    ];
    const result = deriveTriggerMedRows(days);
    expect(result).toContain("Ovidrel");
    expect(result).toContain("Buserelin");
    expect(result).toHaveLength(2); // unique only
  });
});

describe("getTriggerMedDose", () => {
  // T-TR-3: returns null for day without trigger
  it("T-TR-3: returns null for a day with no trigger_data", () => {
    const day = makeDay("2026-04-01"); // no trigger
    expect(getTriggerMedDose(day, "Ovidrel")).toBeNull();
  });

  // T-TR-4: returns { dose, unit } for matching med
  it("T-TR-4: returns { dose, unit } for a matching trigger medication", () => {
    const day = makeDay("2026-04-08", [
      { name: "Ovidrel", dose: 250, unit: "mcg" },
    ], "22:00");
    expect(getTriggerMedDose(day, "Ovidrel")).toEqual({ dose: 250, unit: "mcg" });
  });

  // T-TR-5: returns null when med name not in trigger meds
  it("T-TR-5: returns null when med name is not in trigger meds", () => {
    const day = makeDay("2026-04-08", [
      { name: "Ovidrel", dose: 250, unit: "mcg" },
    ], "22:00");
    expect(getTriggerMedDose(day, "Buserelin")).toBeNull();
  });
});
