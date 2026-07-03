/**
 * Pattern detectors surface in-range counter-markers as protectiveContext.
 *
 * Covers:
 *   - dynamic missingEvidence (no longer hardcoded) in dementia_prevention
 *   - detector-seeded protectiveContext for the risk-framing patterns
 *   - the fillSignalsAndActions wiring that routes pattern.protectiveContext
 *     into UnifiedInsight.protectiveSignals
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { buildClinicalContext, detectPatterns } from "../patterns";

const DATE = "2026-05-20";

function addReading(bioId: string, value: number) {
  const reportId = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(reportId, DATE);
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), reportId, bioId, value);
}

beforeEach(() => {
  const db = getDb();
  for (const t of ["test_results", "lab_reports", "health_chapters", "treatment_records", "user_profile", "health_symptoms"]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
});

function findPattern(id: string) {
  const patterns = detectPatterns(buildClinicalContext());
  return patterns.find(p => p.id === id);
}

describe("dementia_prevention — dynamic missingEvidence + protective context", () => {
  it("does NOT cite HbA1c / homocysteine / blood pressure in missingEvidence when they are present", () => {
    // High lipids → cardiometabolic + dementia risk pattern fires
    addReading("apob", 1.5);
    addReading("ldl", 5.0);
    addReading("lpa", 90);
    // In-range counter-markers
    addReading("hba1c", 5.2);
    addReading("homo", 8);
    addReading("sbp", 118);

    const p = findPattern("dementia_prevention")!;
    expect(p).toBeDefined();
    const missingText = p.missingEvidence.join(" ").toLowerCase();
    expect(missingText).not.toMatch(/hba1c/);
    expect(missingText).not.toMatch(/homocysteine/);
    expect(missingText).not.toMatch(/blood pressure/);
  });

  it("DOES cite HbA1c / homocysteine / blood pressure in missingEvidence when they are absent", () => {
    addReading("apob", 1.5);
    addReading("ldl", 5.0);
    addReading("lpa", 90);
    // No hba1c / homo / sbp / dbp planted

    const p = findPattern("dementia_prevention")!;
    expect(p).toBeDefined();
    const missingText = p.missingEvidence.join(" ").toLowerCase();
    expect(missingText).toMatch(/hba1c/);
    expect(missingText).toMatch(/homocysteine/);
    expect(missingText).toMatch(/blood pressure/);
  });

  it("seeds protectiveContext + protectiveBiomarkerIds for in-range counter-markers", () => {
    addReading("apob", 1.5);
    addReading("ldl", 5.0);
    addReading("lpa", 90);
    addReading("hba1c", 5.2);
    addReading("homo", 8);
    addReading("sbp", 118);

    const p = findPattern("dementia_prevention")!;
    expect(p.protectiveContext ?? []).toEqual(expect.arrayContaining([
      expect.stringMatching(/HbA1c.*protective metabolic control/i),
      expect.stringMatching(/Homocysteine.*protective methylation status/i),
      expect.stringMatching(/Systolic BP.*protective blood pressure/i),
    ]));
    expect(p.protectiveBiomarkerIds ?? []).toEqual(expect.arrayContaining(["hba1c", "homo", "sbp"]));
  });

  it("emits empty protectiveContext when no in-range counter-markers are present", () => {
    addReading("apob", 1.5);
    addReading("ldl", 5.0);
    addReading("lpa", 90);
    // No counter-markers planted

    const p = findPattern("dementia_prevention")!;
    expect(p.protectiveContext ?? []).toEqual([]);
    expect(p.protectiveBiomarkerIds ?? []).toEqual([]);
  });
});

describe("cardiometabolic_risk — protective context for in-range HDL / HbA1c", () => {
  it("seeds HDL + HbA1c when they are in range", () => {
    addReading("apob", 1.5);
    addReading("ldl", 5.0);
    addReading("lpa", 90);
    addReading("hdl", 1.8);   // ref 1.2–2.5 → optimal
    addReading("hba1c", 5.2);

    const p = findPattern("cardiometabolic_risk")!;
    expect(p).toBeDefined();
    const ids = new Set(p.protectiveBiomarkerIds ?? []);
    expect(ids.has("hdl")).toBe(true);
    expect(ids.has("hba1c")).toBe(true);
  });
});
