/**
 * Sprint Q — Relationship Axes deterministic pre-filter.
 *
 * Verifies computeActiveAxes() correctly:
 *  - activates only axes with ≥1 present biomarker OR reinforcing symptom,
 *  - groups intra-axis pairwise correlations under each active axis,
 *  - surfaces cross-axis correlations (endpoints in different axes) with the
 *    bridged axisIds tagged,
 *  - deduplicates and respects symptomKey activation.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { buildClinicalContext } from "../patterns";
import { computeActiveAxes } from "../relationshipAxes";

function addReport(date = "2026-05-20"): string {
  const id = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(id, date);
  return id;
}
function addResult(reportId: string, bioId: string, value: number) {
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), reportId, bioId, value);
}
function setFemale() {
  getDb().prepare("INSERT INTO user_profile (id, sex, birth_year) VALUES ('default','F',1990) ON CONFLICT(id) DO UPDATE SET sex='F', birth_year=1990").run();
}
function addSymptom(key: string) {
  getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, ?, 1)").run(uuid(), key);
}

beforeEach(() => {
  const db = getDb();
  for (const t of ["test_results", "lab_reports", "user_profile", "health_symptoms", "health_chapters", "treatment_records"]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
});

describe("computeActiveAxes", () => {
  it("activates axes that have present biomarkers + groups intra-axis correlations", () => {
    setFemale();
    const r = addReport();
    addResult(r, "fer",  15);   // blood_iron_energy + inflammation_immune
    addResult(r, "iron", 6);    // blood_iron_energy
    addResult(r, "vd",   18);   // hormonal_bone + nutrient_bone
    addResult(r, "ca",   2.2);  // hormonal_bone + nutrient_bone

    const ctx = buildClinicalContext();
    const { activeAxes } = computeActiveAxes(ctx);
    const ids = activeAxes.map(a => a.axisId).sort();

    expect(ids).toContain("blood_iron_energy");
    expect(ids).toContain("inflammation_immune");
    expect(ids).toContain("hormonal_bone");
    expect(ids).toContain("nutrient_bone");

    // Intra-axis correlation: fer↔iron lives inside blood_iron_energy
    const iron = activeAxes.find(a => a.axisId === "blood_iron_energy")!;
    expect(iron.axisCorrelations.some(c =>
      (c.a === "fer" && c.b === "iron") || (c.a === "iron" && c.b === "fer")
    )).toBe(true);

    // Intra-axis correlation: vd↔ca lives inside both hormonal_bone and nutrient_bone
    const bone = activeAxes.find(a => a.axisId === "hormonal_bone")!;
    expect(bone.axisCorrelations.some(c =>
      (c.a === "ca" && c.b === "vd") || (c.a === "vd" && c.b === "ca")
    )).toBe(true);
    const nutrient = activeAxes.find(a => a.axisId === "nutrient_bone")!;
    expect(nutrient.axisCorrelations.some(c =>
      (c.a === "ca" && c.b === "vd") || (c.a === "vd" && c.b === "ca")
    )).toBe(true);
  });

  it("surfaces cross-axis correlations as bridges between two clusters", () => {
    setFemale();
    const r = addReport();
    addResult(r, "fer", 15);   // blood_iron_energy + inflammation_immune
    addResult(r, "vd",  18);   // hormonal_bone + nutrient_bone

    const ctx = buildClinicalContext();
    const { crossAxisCorrelations } = computeActiveAxes(ctx);

    // vd↔fer has NO single axis containing both endpoints → must surface as a bridge
    const bridge = crossAxisCorrelations.find(c =>
      (c.a === "vd" && c.b === "fer") || (c.a === "fer" && c.b === "vd")
    );
    expect(bridge).toBeDefined();
    // It should bridge a bone axis with an iron / inflammation axis
    const axes = bridge!.axes.sort();
    expect(axes).toContain("blood_iron_energy");
    expect(axes.some(a => a === "hormonal_bone" || a === "nutrient_bone")).toBe(true);
  });

  it("activates an axis via a reinforcing symptom even when no marker is present", () => {
    setFemale();
    addReport();
    addSymptom("fatigue");  // reinforces blood_iron_energy

    const ctx = buildClinicalContext();
    const { activeAxes } = computeActiveAxes(ctx);
    const iron = activeAxes.find(a => a.axisId === "blood_iron_energy");
    expect(iron).toBeDefined();
    expect(iron!.presentSymptomKeys).toContain("fatigue");
    expect(iron!.presentBiomarkers).toHaveLength(0);
  });

  it("returns no axes when there are no markers and no reinforcing symptoms", () => {
    setFemale();
    addReport();
    const ctx = buildClinicalContext();
    const { activeAxes, crossAxisCorrelations } = computeActiveAxes(ctx);
    expect(activeAxes).toEqual([]);
    expect(crossAxisCorrelations).toEqual([]);
  });

  it("deduplicates cross-axis correlations (one entry per a|b pair)", () => {
    setFemale();
    const r = addReport();
    addResult(r, "fer", 15);
    addResult(r, "vd",  18);
    addResult(r, "ca",  2.2);

    const ctx = buildClinicalContext();
    const { crossAxisCorrelations } = computeActiveAxes(ctx);
    const keys = crossAxisCorrelations.map(c => `${c.a}|${c.b}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // Sprint U W7 — cycle_phase activates reproductive axes even without fertility biomarkers.
  it("activates hormonal_fertility + thyroid_reproductive when a marker carries Pregnancy cycle_phase", () => {
    setFemale();
    const r = addReport();
    // CRP is not in any reproductive axis, but its cycle_phase puts the patient
    // in a pregnancy context — repro axes should activate anyway.
    getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value, cycle_phase) VALUES (?, ?, ?, ?, ?)")
      .run(uuid(), r, "crp", 1.5, "Pregnancy - 1st Trimester");

    const ctx = buildClinicalContext();
    const ids = computeActiveAxes(ctx).activeAxes.map(a => a.axisId);
    expect(ids).toContain("hormonal_fertility");
    expect(ids).toContain("thyroid_reproductive");
  });

  it("activates hormonal_fertility for IVF stim phase but does not activate thyroid_reproductive", () => {
    setFemale();
    const r = addReport();
    getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value, cycle_phase) VALUES (?, ?, ?, ?, ?)")
      .run(uuid(), r, "crp", 1.5, "IVF stim");

    const ctx = buildClinicalContext();
    const ids = computeActiveAxes(ctx).activeAxes.map(a => a.axisId);
    expect(ids).toContain("hormonal_fertility");
    expect(ids).not.toContain("thyroid_reproductive");
  });
});
