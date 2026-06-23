import { describe, it, expect } from "vitest";
import {
  deriveMedicationRows,
  getCellDose,
  formatFollicleCell,
  countTrackedDays,
  getTriggerDetail,
} from "../../components/ivf/StimTable";
import { getTriggerCell, copyYesterdayMeds } from "../ivfUtils";
import type { StimDayRow } from "../db";

// ── Shared fixtures ────────────────────────────────────────────────────────────

function makeDay(overrides: Partial<StimDayRow>): StimDayRow {
  return {
    id: null,
    date: "2026-05-15",
    cycle_day: 1,
    day_type: "monitoring",
    medications: [],
    follicles: [],
    endo_thickness: null,
    trigger_data: null,
    clinical_notes: [],
    source: "none",
    labs: {},
    ...overrides,
  } as StimDayRow;
}

const ALPHA_DAY_1: StimDayRow = makeDay({
  id: "alpha-day-1",
  date: "2026-05-15",
  cycle_day: 1,
  day_type: "baseline",
  source: "manual",
  medications: [
    { name: "Rekovelle", dose: 75,  unit: "IU", time: "evening" },
    { name: "Menopur",   dose: 75,  unit: "IU", time: "evening" },
  ],
  follicles: [2,2,2,2,2,2,2,2,2,2],
  endo_thickness: 4.0,
  clinical_notes: [{ text: "Baseline US", type: "baseline", author: "patient", visibility: "private", created_at: "" }],
  labs: {},
});

const ALPHA_DAY_5: StimDayRow = makeDay({
  id: "alpha-day-5",
  date: "2026-05-19",
  cycle_day: 5,
  day_type: "monitoring",
  source: "manual",
  medications: [
    { name: "Rekovelle", dose: 75,  unit: "IU", time: "evening" },
    { name: "Menopur",   dose: 100, unit: "IU", time: "evening" },
  ],
  follicles: [13,12,12,12,12,12,11,11,11,10,10],
  endo_thickness: 7.1,
  labs: {
    e2:  { value: 287,  unit: "pmol/L" },
    fsh: { value: 6.8,  unit: "IU/L"  },
  },
});

const ALPHA_DAY_8: StimDayRow = makeDay({
  id: "alpha-day-8",
  date: "2026-05-22",
  cycle_day: 8,
  day_type: "trigger",
  source: "manual",
  medications: [
    { name: "Rekovelle", dose: 50,   unit: "IU",  time: "morning" },
    { name: "Menopur",   dose: 100,  unit: "IU",  time: "evening" },
    { name: "Cetrotide", dose: 0.25, unit: "mg",  time: "morning" },
  ],
  follicles: [21,17,17,16,16,16,16,15,15,15,12,12,12],
  endo_thickness: 9.1,
  trigger_data: {
    time: "22:00",
    meds: [
      { name: "Ovidrel", dose: 250, unit: "mcg" },
      { name: "Lupron",  dose: 40,  unit: "IU"  },
    ],
    isDual: true,
    retrievalDatetime: "2026-05-24T08:00:00",
    notes: "Dual trigger per clinic instruction",
  },
  labs: {
    e2:  { value: 1850, unit: "pmol/L" },
    fsh: { value: 5.1,  unit: "IU/L"  },
  },
});

const ALPHA_DAY_10: StimDayRow = makeDay({
  id: "alpha-day-10",
  date: "2026-05-24",
  cycle_day: 10,
  day_type: "retrieval",
  source: "manual",
  medications: [],
  follicles: [],
  clinical_notes: [{ text: "Egg retrieval — clinic procedure", type: "retrieval", author: "patient", visibility: "private", created_at: "" }],
  labs: {},
});

const ALPHA_DAYS = [ALPHA_DAY_1, ALPHA_DAY_5, ALPHA_DAY_8, ALPHA_DAY_10];

// ── deriveMedicationRows ───────────────────────────────────────────────────────

describe("deriveMedicationRows", () => {
  it("T-A-TBL-1: extracts unique medication names across all days", () => {
    const rows = deriveMedicationRows(ALPHA_DAYS);
    expect(rows).toHaveLength(3);
    expect(rows).toContain("Rekovelle");
    expect(rows).toContain("Menopur");
    expect(rows).toContain("Cetrotide"); // only on D8
  });

  it("T-A-TBL-2: cycle with no medications returns empty array", () => {
    const emptyDays = [makeDay({}), makeDay({ date: "2026-05-16", cycle_day: 2 })];
    expect(deriveMedicationRows(emptyDays)).toEqual([]);
  });

  it("does not include medications from source='none' days", () => {
    const syntheticDay = makeDay({
      source: "none",
      medications: [{ name: "GhostMed", dose: 50, unit: "IU" }],
    });
    const rows = deriveMedicationRows([syntheticDay]);
    expect(rows).not.toContain("GhostMed");
  });
});

// ── getCellDose ────────────────────────────────────────────────────────────────

describe("getCellDose", () => {
  it("T-A-TBL-3: returns dose for a medication present on the day", () => {
    expect(getCellDose(ALPHA_DAY_5, "Rekovelle")).toBe(75);
    expect(getCellDose(ALPHA_DAY_5, "Menopur")).toBe(100);
  });

  it("T-A-TBL-3b: returns null when medication not present on the day", () => {
    expect(getCellDose(ALPHA_DAY_5, "Cetrotide")).toBeNull();
  });

  it("T-A-TBL-4: returns 0 for explicit zero dose (not null)", () => {
    const dayWithZero = makeDay({
      source: "manual",
      medications: [{ name: "Rekovelle", dose: 0, unit: "IU" }],
    });
    expect(getCellDose(dayWithZero, "Rekovelle")).toBe(0);
  });

  it("T-A-TBL-8: returns null for source='none' day regardless of medications", () => {
    const syntheticDay = makeDay({
      source: "none",
      medications: [{ name: "Rekovelle", dose: 75, unit: "IU" }],
    });
    expect(getCellDose(syntheticDay, "Rekovelle")).toBeNull();
  });
});

// ── formatFollicleCell ─────────────────────────────────────────────────────────

describe("formatFollicleCell", () => {
  it("T-A-TBL-5: shows exactly 5 groups and no overflow when 5 size groups", () => {
    // D8 has exactly 5 unique sizes: 21, 17, 16, 15, 12
    const result = formatFollicleCell([21,17,17,16,16,16,16,15,15,15,12,12,12]);
    expect(result).not.toBeNull();
    expect(result!.lines).toHaveLength(5);
    expect(result!.overflowCount).toBe(0);
  });

  it("T-A-TBL-5b: shows +N more when more than 5 size groups", () => {
    const result = formatFollicleCell([21,20,17,16,15,14,12]); // 7 unique sizes
    expect(result).not.toBeNull();
    expect(result!.lines).toHaveLength(5);
    expect(result!.overflowCount).toBe(2);
  });

  it("T-A-TBL-6: empty array returns null (renders as —)", () => {
    expect(formatFollicleCell([])).toBeNull();
  });

  it("T-A-TBL-7a: retrieval day with empty follicles renders as — (no special state)", () => {
    expect(formatFollicleCell([])).toBeNull();
  });

  it("T-A-TBL-7b: monitoring day with empty follicles also returns null", () => {
    expect(formatFollicleCell([])).toBeNull();
  });

  it("lines are sorted descending by size", () => {
    const result = formatFollicleCell([10, 12, 14]);
    expect(result!.lines[0].size).toBe(14);
    expect(result!.lines[1].size).toBe(12);
    expect(result!.lines[2].size).toBe(10);
  });

  it("correctly counts sizes in lines", () => {
    const result = formatFollicleCell([13,12,12,12,12,12,11,11,11,10,10]);
    const lineFor12 = result!.lines.find(l => l.size === 12);
    expect(lineFor12?.count).toBe(5);
  });
});

// ── countTrackedDays ──────────────────────────────────────────────────────────

describe("countTrackedDays", () => {
  it("T-A-TBL-9: counts only days with source !== 'none'", () => {
    expect(countTrackedDays(ALPHA_DAYS)).toBe(4);
  });

  it("returns 0 when all days are synthetic", () => {
    const syntheticDays = [makeDay({}), makeDay({ date: "2026-05-16", cycle_day: 2 })];
    expect(countTrackedDays(syntheticDays)).toBe(0);
  });

  it("does not count source='none' days", () => {
    const mixed = [
      ...ALPHA_DAYS,
      makeDay({ date: "2026-05-16", cycle_day: 2, source: "none" }),
      makeDay({ date: "2026-05-17", cycle_day: 3, source: "none" }),
    ];
    expect(countTrackedDays(mixed)).toBe(4);
  });
});

// ── getTriggerDetail (StimTable re-export) ────────────────────────────────────

describe("getTriggerDetail", () => {
  it("returns dual trigger detail correctly", () => {
    const detail = getTriggerDetail(ALPHA_DAY_8.trigger_data!);
    expect(detail.isDual).toBe(true);
    expect(detail.time).toBe("22:00");
    expect(detail.meds).toContain("Ovidrel 250 mcg");
    expect(detail.meds).toContain("Lupron 40 IU");
    expect(detail.label).toBe("Dual Trigger");
  });
});

// ── getTriggerCell (ivfUtils) ─────────────────────────────────────────────────

describe("getTriggerCell", () => {
  it("T-A-TBL-9b: hasTrigger=true only when trigger_data present", () => {
    const result = getTriggerCell(ALPHA_DAY_8);
    expect(result.hasTrigger).toBe(true);
    expect(result.detail).not.toBeNull();
    expect(result.detail!.isDual).toBe(true);
    expect(result.detail!.label).toBe("Dual Trigger");
  });

  it("hasTrigger=false for baseline day", () => {
    const result = getTriggerCell(ALPHA_DAY_1);
    expect(result.hasTrigger).toBe(false);
    expect(result.detail).toBeNull();
  });

  it("hasTrigger=false for retrieval day with no trigger_data", () => {
    const result = getTriggerCell(ALPHA_DAY_10);
    expect(result.hasTrigger).toBe(false);
    expect(result.detail).toBeNull();
  });

  it("T-EDGE-6: single (non-dual) trigger renders without 'Dual' label", () => {
    const singleTriggerDay = makeDay({
      source: "manual",
      trigger_data: {
        time: "21:30",
        meds: [{ name: "Pregnyl", dose: 5000, unit: "IU" }],
        isDual: false,
        retrievalDatetime: "2026-05-21T09:00:00",
      },
    });
    const result = getTriggerCell(singleTriggerDay);
    expect(result.hasTrigger).toBe(true);
    expect(result.detail!.label).toBe("Trigger");
    expect(result.detail!.isDual).toBe(false);
    expect(result.detail!.meds).toContain("Pregnyl 5000 IU");
  });
});

// ── copyYesterdayMeds (ivfUtils) ──────────────────────────────────────────────

describe("copyYesterdayMeds", () => {
  it("T-EDGE-2: returns prior day medications when they exist", () => {
    // Target 2026-05-16 → looks for 2026-05-15 (D1) which has Rekovelle + Menopur
    const result = copyYesterdayMeds(ALPHA_DAYS, "2026-05-16");
    expect(result).toHaveLength(2);
    expect(result.find(m => m.name === "Rekovelle")?.dose).toBe(75);
    expect(result.find(m => m.name === "Menopur")?.dose).toBe(75);
  });

  it("T-EDGE-3: returns [] when no prior day exists", () => {
    expect(copyYesterdayMeds([], "2026-05-15")).toEqual([]);
  });

  it("returns [] when prior day has no medications", () => {
    // Target 2026-05-25 → looks for 2026-05-24 (D10) which has no meds
    const result = copyYesterdayMeds(ALPHA_DAYS, "2026-05-25");
    expect(result).toEqual([]);
  });

  it("returns copies not references (mutation isolation)", () => {
    const result = copyYesterdayMeds(ALPHA_DAYS, "2026-05-16"); // looks for D1 = 2026-05-15
    result[0].dose = 9999;
    expect(ALPHA_DAY_1.medications[0].dose).toBe(75); // original unchanged
  });
});
