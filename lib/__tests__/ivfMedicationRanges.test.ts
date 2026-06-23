import { describe, it, expect, beforeEach } from "vitest";
import { getDb } from "../db";
import {
  createIvfCycle,
  getStimDays,
  applyMedicationRanges,
} from "../db";
import type { MedicationRangeEntry } from "../db";

// ── Cleanup ────────────────────────────────────────────────────────────────────

function cleanMedRanges() {
  const db = getDb();
  db.prepare("DELETE FROM stim_cycle_days").run();
  db.prepare("DELETE FROM ivf_retrieval_outcomes").run();
  db.prepare("DELETE FROM ivf_cycles").run();
  db.prepare("DELETE FROM lab_reports WHERE id LIKE 'ivf-stim-%'").run();
}

// ── Fixture helpers ────────────────────────────────────────────────────────────

function makeCycle(opts: { retrieval_date?: string } = {}) {
  return createIvfCycle({
    name: "MedRange Test Cycle",
    start_date: "2026-04-01",
    status: "active",
    retrieval_date: opts.retrieval_date ?? null,
  });
}

function getMeds(cycleId: string, date: string) {
  return getStimDays(cycleId).find(d => d.date === date)?.medications ?? [];
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("applyMedicationRanges", () => {
  beforeEach(cleanMedRanges);

  // T-MR-1: single-day range writes exactly one day; adjacent days untouched
  it("T-MR-1: single-day range creates exactly one day row", () => {
    const cycle = makeCycle({ retrieval_date: "2026-04-10" });

    const entry: MedicationRangeEntry = {
      name: "Rekovelle",
      dose: 75,
      unit: "IU",
      fromDate: "2026-04-03",
      toDate: "2026-04-03",
    };

    applyMedicationRanges(cycle.id, [entry]);

    // Target date has the medication
    const meds = getMeds(cycle.id, "2026-04-03");
    expect(meds).toHaveLength(1);
    expect(meds[0].name).toBe("Rekovelle");
    expect(meds[0].dose).toBe(75);

    // Adjacent days should be empty (source='none' → no real row)
    const daysBefore = getMeds(cycle.id, "2026-04-02");
    const daysAfter  = getMeds(cycle.id, "2026-04-04");
    expect(daysBefore).toHaveLength(0);
    expect(daysAfter).toHaveLength(0);
  });

  // T-MR-2: multi-day range writes all dates with source='manual'
  it("T-MR-2: multi-day range populates all dates in span", () => {
    const cycle = makeCycle({ retrieval_date: "2026-04-10" });

    const entry: MedicationRangeEntry = {
      name: "Gonal-F",
      dose: 150,
      unit: "IU",
      fromDate: "2026-04-01",
      toDate: "2026-04-05",
    };

    applyMedicationRanges(cycle.id, [entry]);

    const db = getDb();
    const rows = db.prepare(
      "SELECT date, source, medications FROM stim_cycle_days WHERE cycle_id = ? ORDER BY date"
    ).all(cycle.id) as { date: string; source: string; medications: string }[];

    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.source).toBe("manual");
      const meds = JSON.parse(row.medications) as { name: string }[];
      expect(meds.some(m => m.name === "Gonal-F")).toBe(true);
    }

    // Days outside range should have no real row
    const day6 = getMeds(cycle.id, "2026-04-06");
    expect(day6).toHaveLength(0);
  });

  // T-MR-3: merge into existing day — updates by name, pushes new if no match
  it("T-MR-3: merges into existing day — update by name and push new", () => {
    const cycle = makeCycle({ retrieval_date: "2026-04-10" });

    // Seed an existing stim day with two medications
    const db = getDb();
    const existingId = "test-day-id-001";
    db.prepare(`
      INSERT INTO stim_cycle_days (id, cycle_id, date, cycle_day, medications, follicles, clinical_notes, source)
      VALUES (?, ?, '2026-04-02', 2, ?, '[]', '[]', 'manual')
    `).run(
      existingId,
      cycle.id,
      JSON.stringify([
        { name: "Rekovelle", dose: 75, unit: "IU" },
        { name: "Cetrotide", dose: 0.25, unit: "mg" },
      ])
    );

    // Range entry for Rekovelle with new dose
    const entry: MedicationRangeEntry = {
      name: "Rekovelle",
      dose: 112.5,
      unit: "IU",
      fromDate: "2026-04-02",
      toDate: "2026-04-02",
    };

    applyMedicationRanges(cycle.id, [entry]);

    const meds = getMeds(cycle.id, "2026-04-02");
    expect(meds).toHaveLength(2);

    const rekomed = meds.find(m => m.name === "Rekovelle");
    expect(rekomed?.dose).toBe(112.5);   // updated

    const cetro = meds.find(m => m.name === "Cetrotide");
    expect(cetro?.dose).toBe(0.25);      // untouched

    // Now add a brand-new medication on the same day
    applyMedicationRanges(cycle.id, [{
      name: "Orgalutran",
      dose: 0.25,
      unit: "mg",
      fromDate: "2026-04-02",
      toDate: "2026-04-02",
    }]);

    const medsAfter = getMeds(cycle.id, "2026-04-02");
    expect(medsAfter).toHaveLength(3);
    expect(medsAfter.some(m => m.name === "Orgalutran")).toBe(true);
  });

  // T-MR-4: existing day's follicles / endo / labs are never overwritten
  it("T-MR-4: does not overwrite follicles, endo_thickness, or trigger_data", () => {
    const cycle = makeCycle({ retrieval_date: "2026-04-10" });

    const db = getDb();
    db.prepare(`
      INSERT INTO stim_cycle_days
        (id, cycle_id, date, cycle_day, medications, follicles, endo_thickness, trigger_data, clinical_notes, source)
      VALUES (?, ?, '2026-04-03', 3, '[]', ?, 11.5, ?, '[]', 'manual')
    `).run(
      "test-day-id-002",
      cycle.id,
      JSON.stringify([12, 14, 16]),
      JSON.stringify({ time: "22:00", isDual: false, meds: [{ name: "Ovitrelle", dose: 250, unit: "mcg" }] })
    );

    applyMedicationRanges(cycle.id, [{
      name: "Rekovelle",
      dose: 75,
      unit: "IU",
      fromDate: "2026-04-03",
      toDate: "2026-04-03",
    }]);

    const row = db.prepare(
      "SELECT follicles, endo_thickness, trigger_data FROM stim_cycle_days WHERE cycle_id = ? AND date = '2026-04-03'"
    ).get(cycle.id) as { follicles: string; endo_thickness: number; trigger_data: string };

    expect(JSON.parse(row.follicles)).toEqual([12, 14, 16]);
    expect(row.endo_thickness).toBe(11.5);
    const trigger = JSON.parse(row.trigger_data);
    expect(trigger.time).toBe("22:00");
  });

  // T-MR-5: creates minimal row (empty follicles, notes, no trigger) for date with no existing record
  it("T-MR-5: inserts minimal row when no stim_cycle_days record exists", () => {
    const cycle = makeCycle({ retrieval_date: "2026-04-10" });

    applyMedicationRanges(cycle.id, [{
      name: "Menopur",
      dose: 150,
      unit: "IU",
      time: "08:00",
      fromDate: "2026-04-04",
      toDate: "2026-04-04",
    }]);

    const db = getDb();
    const row = db.prepare(
      "SELECT * FROM stim_cycle_days WHERE cycle_id = ? AND date = '2026-04-04'"
    ).get(cycle.id) as {
      id: string; cycle_day: number; medications: string;
      follicles: string; clinical_notes: string; trigger_data: string | null;
      source: string;
    } | undefined;

    expect(row).toBeDefined();
    expect(row!.source).toBe("manual");
    expect(row!.cycle_day).toBe(4);
    expect(JSON.parse(row!.follicles)).toEqual([]);
    expect(JSON.parse(row!.clinical_notes)).toEqual([]);
    expect(row!.trigger_data).toBeNull();

    const meds = JSON.parse(row!.medications) as { name: string; time?: string }[];
    expect(meds).toHaveLength(1);
    expect(meds[0].name).toBe("Menopur");
    expect(meds[0].time).toBe("08:00");
  });

  // T-MR-6: empty entries array → no-op, no throw
  it("T-MR-6: empty entries array is a no-op and does not throw", () => {
    const cycle = makeCycle({ retrieval_date: "2026-04-10" });

    expect(() => applyMedicationRanges(cycle.id, [])).not.toThrow();

    const db = getDb();
    const count = (db.prepare(
      "SELECT COUNT(*) as n FROM stim_cycle_days WHERE cycle_id = ?"
    ).get(cycle.id) as { n: number }).n;

    expect(count).toBe(0);
  });

  // T-MR-7: range clamped at retrieval_date — no rows created past cycle end
  it("T-MR-7: range clamped at retrieval_date, no rows past cycle end", () => {
    const cycle = makeCycle({ retrieval_date: "2026-04-05" });

    // Range extends 5 days past the retrieval date
    applyMedicationRanges(cycle.id, [{
      name: "Rekovelle",
      dose: 75,
      unit: "IU",
      fromDate: "2026-04-03",
      toDate: "2026-04-10",   // should be clamped to 2026-04-05
    }]);

    const db = getDb();
    const rows = db.prepare(
      "SELECT date FROM stim_cycle_days WHERE cycle_id = ? ORDER BY date"
    ).all(cycle.id) as { date: string }[];

    const dates = rows.map(r => r.date);

    // Dates within cycle window should exist
    expect(dates).toContain("2026-04-03");
    expect(dates).toContain("2026-04-04");
    expect(dates).toContain("2026-04-05");

    // Dates after retrieval_date must NOT exist
    expect(dates).not.toContain("2026-04-06");
    expect(dates).not.toContain("2026-04-07");
    expect(dates).not.toContain("2026-04-10");
  });
});
