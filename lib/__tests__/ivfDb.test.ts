import { describe, it, expect, beforeEach } from "vitest";
import {
  getDb,
  getIvfCycles,
  getIvfCycleById,
  createIvfCycle,
  updateIvfCycle,
  deleteIvfCycle,
  getStimDays,
  upsertStimDay,
  deleteStimDay,
} from "../db";
import { getTimelineEvents } from "../clinicalEvents";
import type { StimDayInput } from "../db";

// ── Cleanup helpers ────────────────────────────────────────────────────────────

function cleanIvfTables() {
  const db = getDb();
  // Delete in FK-safe order; lab_reports cascade to test_results
  db.prepare("DELETE FROM stim_cycle_days").run();
  db.prepare("DELETE FROM ivf_cycles").run();
  // Remove IVF-stim lab_reports (deterministic IDs start with 'ivf-stim-')
  db.prepare("DELETE FROM lab_reports WHERE id LIKE 'ivf-stim-%'").run();
}

beforeEach(() => {
  cleanIvfTables();
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const CYCLE_ALPHA_DATA = {
  name: "ER #1 May 2026",
  start_date: "2026-05-15",
  retrieval_date: "2026-05-24",
  status: "completed" as const,
  protocol: "Antagonist",
  clinic_name: "Pacific Fertility Centre",
  doctor_name: "Dr. Lee",
};

const CYCLE_BETA_DATA = {
  name: "ER #2 Feb 2026",
  start_date: "2026-02-10",
  retrieval_date: "2026-02-21",
  status: "completed" as const,
  protocol: "Antagonist",
};

// Gamma uses a past start date so dateRange works correctly (today = 2026-05-27)
const CYCLE_GAMMA_DATA = {
  name: "ER #3 Active",
  start_date: "2026-05-01",
  retrieval_date: null,
  status: "active" as const,
  protocol: "Antagonist",
};

function makeAlphaDay(cycleId: string, overrides: Partial<StimDayInput> = {}): StimDayInput {
  return {
    cycle_id: cycleId,
    date: "2026-05-15",
    cycle_day: 1,
    day_type: "baseline",
    medications: [
      { name: "Rekovelle", dose: 75,  unit: "IU", time: "evening" },
      { name: "Menopur",   dose: 75,  unit: "IU", time: "evening" },
    ],
    follicles: [2,2,2,2,2,2,2,2,2,2],
    endo_thickness: 4.0,
    source: "manual",
    ...overrides,
  };
}

function makeAlphaDayD5(cycleId: string): StimDayInput {
  return {
    cycle_id: cycleId,
    date: "2026-05-19",
    cycle_day: 5,
    day_type: "monitoring",
    medications: [
      { name: "Rekovelle", dose: 75,  unit: "IU", time: "evening" },
      { name: "Menopur",   dose: 100, unit: "IU", time: "evening" },
    ],
    follicles: [13,12,12,12,12,12,11,11,11,10,10],
    endo_thickness: 7.1,
    source: "manual",
    labs: {
      e2:  { value: 287, unit: "pmol/L" },
      fsh: { value: 6.8, unit: "IU/L"  },
    },
  };
}

function makeAlphaDayD8(cycleId: string): StimDayInput {
  return {
    cycle_id: cycleId,
    date: "2026-05-22",
    cycle_day: 8,
    day_type: "trigger",
    medications: [
      { name: "Rekovelle", dose: 50,   unit: "IU",  time: "morning" },
      { name: "Menopur",   dose: 100,  unit: "IU",  time: "evening" },
      { name: "Cetrotide", dose: 0.25, unit: "mg",  time: "morning" },
    ],
    follicles: [21,17,17,16,16,16,16,15,15,15,12,12,12],
    endo_thickness: 9.1,
    source: "manual",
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
  };
}

function makeAlphaDayD10(cycleId: string): StimDayInput {
  return {
    cycle_id: cycleId,
    date: "2026-05-24",
    cycle_day: 10,
    day_type: "retrieval",
    medications: [],
    follicles: [],
    source: "manual",
    labs: {},
  };
}

// ── Migration — tables exist ───────────────────────────────────────────────────

describe("Migration v18 — tables exist", () => {
  it("T-A-DB-1a: ivf_cycles table exists", () => {
    const db = getDb();
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='ivf_cycles'"
    ).get();
    expect(row).not.toBeNull();
  });

  it("T-A-DB-1b: stim_cycle_days table exists", () => {
    const db = getDb();
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='stim_cycle_days'"
    ).get();
    expect(row).not.toBeNull();
  });
});

// ── createIvfCycle ─────────────────────────────────────────────────────────────

describe("createIvfCycle", () => {
  it("T-A-DB-2: returns full record with all required fields", () => {
    const cycle = createIvfCycle({ name: "ER #1", start_date: "2026-05-15", status: "planned" });
    expect(cycle.id).toBeTruthy();
    expect(cycle.name).toBe("ER #1");
    expect(cycle.status).toBe("planned");
  });

  it("T-A-DB-3: writes NO shadow row — the cycle itself is the timeline source (C4/C5)", () => {
    const before = (getDb().prepare("SELECT COUNT(*) AS n FROM life_events_archive").get() as { n: number }).n;
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    const after = (getDb().prepare("SELECT COUNT(*) AS n FROM life_events_archive").get() as { n: number }).n;
    expect(cycle.life_event_id).toBeNull();
    expect(after).toBe(before); // the archive is immutable — nothing writes to it

    // The cycle surfaces exactly once in the unified timeline read model, phase-tagged.
    const derived = getTimelineEvents().filter(e => e.id === cycle.id);
    expect(derived).toHaveLength(1);
    expect(derived[0].kind).toBe("fertility");
    expect(derived[0].label).toBe("ER #1 May 2026");
    expect(derived[0].cycle_phase).toBe("IVF stim");
    expect(derived[0].start_date).toBe("2026-05-15");
    expect(derived[0].end_date).toBe("2026-05-24");
  });

  it("defaults status to 'planned' when not provided", () => {
    const cycle = createIvfCycle({ name: "Test", start_date: "2026-01-01" });
    expect(cycle.status).toBe("planned");
  });

  it("stores retrieval_date when provided", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    expect(cycle.retrieval_date).toBe("2026-05-24");
  });

  it("stores null retrieval_date when not provided", () => {
    const cycle = createIvfCycle({ name: "Active", start_date: "2026-05-01" });
    expect(cycle.retrieval_date).toBeNull();
  });
});

// ── getIvfCycles ──────────────────────────────────────────────────────────────

describe("getIvfCycles", () => {
  it("T-A-DB-4: returns newest first (by start_date DESC)", () => {
    createIvfCycle(CYCLE_ALPHA_DATA); // start_date 2026-05-15
    createIvfCycle(CYCLE_BETA_DATA);  // start_date 2026-02-10
    const cycles = getIvfCycles();
    expect(cycles.length).toBeGreaterThanOrEqual(2);
    expect(cycles[0].start_date >= cycles[1].start_date).toBe(true);
  });

  it("returns empty array when no cycles exist", () => {
    expect(getIvfCycles()).toEqual([]);
  });
});

// ── deleteIvfCycle ────────────────────────────────────────────────────────────

describe("deleteIvfCycle", () => {
  it("T-A-DB-5: cascade deletes stim_cycle_days", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDay(cycle.id));
    upsertStimDay(makeAlphaDayD5(cycle.id));
    deleteIvfCycle(cycle.id);
    const db = getDb();
    const count = (db.prepare("SELECT COUNT(*) as n FROM stim_cycle_days WHERE cycle_id = ?").get(cycle.id) as { n: number }).n;
    expect(count).toBe(0);
  });

  it("T-A-DB-6: delete removes the cycle from the timeline; the archive is untouched (C4/C5)", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    const before = (getDb().prepare("SELECT COUNT(*) AS n FROM life_events_archive").get() as { n: number }).n;
    deleteIvfCycle(cycle.id);
    expect(getTimelineEvents().find(e => e.id === cycle.id)).toBeUndefined();
    const after = (getDb().prepare("SELECT COUNT(*) AS n FROM life_events_archive").get() as { n: number }).n;
    expect(after).toBe(before);
  });

  it("T-EDGE-12: no crash when cycle has no stim days", () => {
    const cycle = createIvfCycle(CYCLE_GAMMA_DATA);
    expect(() => deleteIvfCycle(cycle.id)).not.toThrow();
  });
});

// ── upsertStimDay ─────────────────────────────────────────────────────────────

describe("upsertStimDay", () => {
  it("T-A-DB-7: creates test_results rows for E2 and FSH when labs provided", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDayD5(cycle.id));
    const db = getDb();
    const e2Row = db.prepare(
      "SELECT value, cycle_phase FROM test_results WHERE biomarker_id='e2' AND report_id LIKE 'ivf-stim-%'"
    ).get() as { value: number; cycle_phase: string } | undefined;
    expect(e2Row).not.toBeUndefined();
    expect(e2Row!.value).toBe(287);
    expect(e2Row!.cycle_phase).toBe("IVF stim");
  });

  it("T-A-DB-8: no test_results written when labs is empty/absent", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDay(cycle.id)); // D1, no labs
    const db = getDb();
    const count = (db.prepare(
      "SELECT COUNT(*) as n FROM test_results WHERE biomarker_id IN ('e2','lh','prog','fsh') " +
      "AND report_id LIKE 'ivf-stim-%-2026-05-15'"
    ).get() as { n: number }).n;
    expect(count).toBe(0);
  });

  it("T-A-DB-9: upsert on same date overwrites existing row", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDayD5(cycle.id));
    upsertStimDay({ ...makeAlphaDayD5(cycle.id), endo_thickness: 7.5 });
    const db = getDb();
    const row = db.prepare(
      "SELECT endo_thickness FROM stim_cycle_days WHERE cycle_id = ? AND date = '2026-05-19'"
    ).get(cycle.id) as { endo_thickness: number } | undefined;
    expect(row).not.toBeUndefined();
    expect(row!.endo_thickness).toBe(7.5);
    // Only one row for that date
    const count = (db.prepare(
      "SELECT COUNT(*) as n FROM stim_cycle_days WHERE cycle_id = ? AND date = '2026-05-19'"
    ).get(cycle.id) as { n: number }).n;
    expect(count).toBe(1);
  });
});

// ── deleteStimDay ─────────────────────────────────────────────────────────────

describe("deleteStimDay", () => {
  it("T-A-DB-10: removes associated test_results rows", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    const d5 = upsertStimDay(makeAlphaDayD5(cycle.id)); // writes E2+FSH to test_results
    deleteStimDay(d5.id!);
    const db = getDb();
    const count = (db.prepare(
      "SELECT COUNT(*) as n FROM test_results WHERE biomarker_id IN ('e2','fsh') " +
      "AND report_id LIKE 'ivf-stim-%-2026-05-19'"
    ).get() as { n: number }).n;
    expect(count).toBe(0);
  });
});

// ── getStimDays ───────────────────────────────────────────────────────────────

describe("getStimDays", () => {
  it("T-A-DB-11: joins labs from test_results correctly", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDay(cycle.id));   // D1
    upsertStimDay(makeAlphaDayD5(cycle.id)); // D5 with labs
    upsertStimDay(makeAlphaDayD8(cycle.id)); // D8 with labs
    upsertStimDay(makeAlphaDayD10(cycle.id)); // D10

    const rows = getStimDays(cycle.id);
    const d5 = rows.find(r => r.cycle_day === 5);
    expect(d5).not.toBeUndefined();
    expect(d5!.labs.e2?.value).toBe(287);
    expect(d5!.labs.fsh?.value).toBe(6.8);
  });

  it("T-A-DB-12: returns days sorted ascending by date", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDay(cycle.id));
    upsertStimDay(makeAlphaDayD5(cycle.id));
    upsertStimDay(makeAlphaDayD8(cycle.id));
    upsertStimDay(makeAlphaDayD10(cycle.id));

    const rows = getStimDays(cycle.id);
    // Should be sorted ascending
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].date >= rows[i - 1].date).toBe(true);
    }
  });

  it("T-A-DB-13: fills full date range with synthetic empty rows", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    // Only save D1 and D5 (2 out of 10 days in range 2026-05-15 → 2026-05-24)
    upsertStimDay(makeAlphaDay(cycle.id));   // D1 — 2026-05-15
    upsertStimDay(makeAlphaDayD5(cycle.id)); // D5 — 2026-05-19

    const rows = getStimDays(cycle.id);
    // 2026-05-15 → 2026-05-24 = 10 days
    expect(rows.length).toBe(10);

    // All cycle_days 1–10 present
    const cycleDays = rows.map(r => r.cycle_day);
    expect(cycleDays).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // D1 is real
    expect(rows[0].source).toBe("manual");

    // D2 is synthetic
    expect(rows[1].source).toBe("none");
    expect(rows[1].id).toBeNull();

    // D5 is real with labs
    expect(rows[4].source).toBe("manual");
    expect(rows[4].labs.e2?.value).toBe(287);
  });

  it("T-A-DB-14: synthetic rows have correct null/empty field values", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDay(cycle.id));   // only D1 is real

    const rows = getStimDays(cycle.id);
    const d2 = rows.find(r => r.cycle_day === 2);
    expect(d2).not.toBeUndefined();
    expect(d2!.source).toBe("none");
    expect(d2!.id).toBeNull();
    expect(d2!.medications).toHaveLength(0);
    expect(d2!.follicles).toHaveLength(0);
    expect(d2!.endo_thickness).toBeNull();
    expect(d2!.trigger_data).toBeNull();
    expect(Object.keys(d2!.labs)).toHaveLength(0);
  });

  it("returns [] when cycle has no records and getIvfCycleById returns null", () => {
    expect(getStimDays("nonexistent-id")).toEqual([]);
  });

  it("T-A-API-13: active cycle with no retrieval_date extends to today", () => {
    const cycle = createIvfCycle(CYCLE_GAMMA_DATA); // start_date: 2026-05-01, no retrieval_date
    upsertStimDay({
      cycle_id: cycle.id,
      date: "2026-05-01",
      cycle_day: 1,
      day_type: "baseline",
      source: "manual",
    });
    upsertStimDay({
      cycle_id: cycle.id,
      date: "2026-05-03",
      cycle_day: 3,
      day_type: "monitoring",
      source: "manual",
    });

    const rows = getStimDays(cycle.id);
    // Range extends from start_date → today (at least through May 26-27 depending on UTC clock)
    // Fixture start_date 2026-05-01; today is late May 2026, so at minimum 25 days
    expect(rows.length).toBeGreaterThanOrEqual(25);

    const d1 = rows.find(r => r.date === "2026-05-01");
    const d3 = rows.find(r => r.date === "2026-05-03");
    expect(d1?.source).toBe("manual");
    expect(d3?.source).toBe("manual");

    // D2 is synthetic
    const d2 = rows.find(r => r.date === "2026-05-02");
    expect(d2?.source).toBe("none");
    expect(d2?.id).toBeNull();
  });

  it("T-EDGE-1: cycle with no records returns full date range of synthetic rows", () => {
    const cycle = createIvfCycle({ name: "Empty", start_date: "2026-05-01" });
    // Gamma-like: active, no retrieval date, start in the past
    const rows = getStimDays(cycle.id);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every(r => r.source === "none")).toBe(true);
    expect(rows.every(r => r.id === null)).toBe(true);
  });

  it("T-EDGE-8: IVF stim lab has cycle_phase='IVF stim'", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDayD5(cycle.id));
    const db = getDb();
    const e2Row = db.prepare(
      "SELECT cycle_phase FROM test_results WHERE biomarker_id='e2' AND value=287"
    ).get() as { cycle_phase: string } | undefined;
    expect(e2Row?.cycle_phase).toBe("IVF stim");
  });
});

// ── updateIvfCycle ────────────────────────────────────────────────────────────

describe("updateIvfCycle", () => {
  it("updates status field correctly", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    const updated = updateIvfCycle(cycle.id, { status: "active" });
    expect(updated.status).toBe("active");
  });

  it("throws on nonexistent id", () => {
    expect(() => updateIvfCycle("does-not-exist", { status: "active" })).toThrow();
  });
});

// ── getIvfCycleById ────────────────────────────────────────────────────────────

describe("getIvfCycleById", () => {
  it("returns the cycle by id", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    const found = getIvfCycleById(cycle.id);
    expect(found?.name).toBe("ER #1 May 2026");
  });

  it("returns null for nonexistent id", () => {
    expect(getIvfCycleById("does-not-exist")).toBeNull();
  });
});

// ── trigger data round-trip ────────────────────────────────────────────────────

describe("trigger data JSON round-trip", () => {
  it("T-EDGE-5: dual trigger data serializes and deserializes correctly", () => {
    const cycle = createIvfCycle(CYCLE_ALPHA_DATA);
    upsertStimDay(makeAlphaDayD8(cycle.id));
    const rows = getStimDays(cycle.id);
    const d8 = rows.find(r => r.date === "2026-05-22");
    expect(d8?.trigger_data).not.toBeNull();
    expect(d8!.trigger_data!.isDual).toBe(true);
    expect(d8!.trigger_data!.time).toBe("22:00");
    expect(d8!.trigger_data!.meds).toHaveLength(2);
    expect(d8!.trigger_data!.meds[0].name).toBe("Ovidrel");
  });
});
