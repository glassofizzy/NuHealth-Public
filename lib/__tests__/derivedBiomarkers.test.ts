import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import {
  recomputeAllDerived,
  resolveBiomarkerId,
  getDerivedOutputIds,
} from "../derivedBiomarkers";

const DERIVED = "__derived__";

function addResult(biomarkerId: string, value: number, reportDate: string) {
  const db = getDb();
  const reportId = uuid();
  db.prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(reportId, reportDate);
  db.prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), reportId, biomarkerId, value);
}

/**
 * Waist/Hip are not in the fresh-DB seed — on the live DB they exist only because
 * extraction created them. Create them here so the WHtR/WHR specs have inputs.
 */
function ensureBiomarker(id: string, name: string, unit: string) {
  const db = getDb();
  const cat = (db.prepare("SELECT category_id FROM biomarkers WHERE id = 'bmi'")
    .get() as { category_id: string }).category_id;
  db.prepare("INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit) VALUES (?, ?, ?, ?)")
    .run(id, cat, name, unit);
}

function derivedValue(biomarkerId: string): number | undefined {
  return (getDb().prepare(
    "SELECT value FROM test_results WHERE report_id = ? AND biomarker_id = ?"
  ).get(DERIVED, biomarkerId) as { value: number } | undefined)?.value;
}

beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM test_results").run();
  db.prepare("DELETE FROM lab_reports").run();
  // The synthetic report that houses derived rows (migration 35). Other test files
  // truncate lab_reports and migrations only run once, so re-create it every time.
  db.prepare("INSERT OR IGNORE INTO lab_reports (id, report_date, lab_name) VALUES (?, date('now'), ?)")
    .run(DERIVED, "Derived Computations");
});

describe("derived biomarkers — BMI", () => {
  it("computes BMI from the latest weight and height", () => {
    addResult("weight", 53.7, "2026-07-09");
    addResult("height", 160, "2026-06-02");

    recomputeAllDerived();

    expect(derivedValue("bmi")).toBeCloseTo(53.7 / 1.6 ** 2, 4); // 20.977
  });

  it("tracks weight: a newer weight moves BMI", () => {
    addResult("height", 160, "2026-06-02");
    addResult("weight", 53.5, "2026-06-02");
    recomputeAllDerived();
    expect(derivedValue("bmi")).toBeCloseTo(20.898, 3);

    addResult("weight", 53.7, "2026-07-09");
    recomputeAllDerived();
    expect(derivedValue("bmi")).toBeCloseTo(20.977, 3);
  });

  it("picks the latest input by report date, not insertion order", () => {
    addResult("height", 160, "2026-06-02");
    addResult("weight", 60, "2026-07-09");   // newest report...
    addResult("weight", 53.5, "2026-01-01"); // ...but inserted last

    recomputeAllDerived();

    expect(derivedValue("bmi")).toBeCloseTo(60 / 1.6 ** 2, 4);
  });

  it("tolerates a height entered in metres", () => {
    addResult("weight", 53.7, "2026-07-09");
    addResult("height", 1.6, "2026-06-02");

    recomputeAllDerived();

    expect(derivedValue("bmi")).toBeCloseTo(53.7 / 1.6 ** 2, 4);
  });

  it("skips BMI when an input is missing", () => {
    addResult("weight", 53.7, "2026-07-09");

    recomputeAllDerived();

    expect(derivedValue("bmi")).toBeUndefined();
  });

  it("does not disturb the other derived markers", () => {
    ensureBiomarker("waist_test", "Waist Circumference", "cm");
    ensureBiomarker("hip_test", "Hip Circumference", "cm");

    addResult("weight", 53.7, "2026-07-09");
    addResult("height", 160, "2026-06-02");
    addResult("waist_test", 69, "2026-06-02");
    addResult("hip_test", 96, "2026-06-02");
    addResult("hba1c", 4.9, "2026-06-16");

    recomputeAllDerived();

    expect(derivedValue("whtr")).toBeCloseTo(69 / 160, 5);
    expect(derivedValue("whr")).toBeCloseTo(69 / 96, 5);
    expect(derivedValue("eag")).toBeCloseTo(1.59 * 4.9 - 2.59, 5);
  });
});

describe("derived biomarkers — biomarker resolution", () => {
  it("resolves a marker by its row id", () => {
    expect(resolveBiomarkerId(getDb(), ["bmi"])).toBe("bmi");
  });

  it("resolves a marker created under a UUID via its alias", () => {
    // Mirrors the live DB, where extraction created "Body Mass Index (BMI)" with a
    // UUID id before the short-id seed existed — resolution must still find it.
    const db = getDb();
    const id = uuid();
    const cat = (db.prepare("SELECT category_id FROM biomarkers WHERE id = 'bmi'")
      .get() as { category_id: string }).category_id;
    db.prepare("INSERT INTO biomarkers (id, category_id, name, unit) VALUES (?, ?, ?, ?)")
      .run(id, cat, "Adiposity Index (Test)", "kg/m²");
    db.prepare("INSERT INTO biomarker_aliases (alias, biomarker_id) VALUES (?, ?)")
      .run("adiposity index test", id);

    expect(resolveBiomarkerId(db, ["nonexistent-id", "adiposity index test"])).toBe(id);
    expect(resolveBiomarkerId(db, ["Adiposity Index (Test)"])).toBe(id);

    db.prepare("DELETE FROM biomarkers WHERE id = ?").run(id);
  });

  it("returns null when nothing matches", () => {
    expect(resolveBiomarkerId(getDb(), ["no-such-marker"])).toBeNull();
  });

  it("reports BMI among the derived outputs (drives the CMS 'Derived' badge)", () => {
    expect(getDerivedOutputIds()).toContain("bmi");
  });
});
