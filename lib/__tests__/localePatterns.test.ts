/**
 * Sprint U W5 — locale-aware confidence tuning for vitamin D.
 * Tropical / subtropical users with low vitamin D get one tier lower confidence
 * than temperate / subpolar users with the same pattern, plus a context caveat.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { buildClinicalContext, detectPatterns } from "../patterns";

function setProfile(country: string | null, latBand: string | null) {
  getDb().prepare(`
    INSERT INTO user_profile (id, sex, birth_year, country_code, latitude_band)
    VALUES ('default', 'F', 1990, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sex='F', birth_year=1990, country_code=excluded.country_code, latitude_band=excluded.latitude_band
  `).run(country, latBand);
}

function addLowVitDPlusCalcium() {
  const r = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(r, "2026-05-20");
  // Cardinal pattern requires isLow(vd) AND ≥2 markers in `bio`. Markers other than
  // vd are only added when high or low — so plant a frankly-elevated alp alongside
  // the low vd to push the detector into the cardinal branch.
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), r, "vd", 18);   // <30 ref_min → atrisk/isLow
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), r, "alp", 200); // adult ref_max ~130 → high
}

beforeEach(() => {
  const db = getDb();
  for (const t of ["test_results", "lab_reports", "user_profile", "health_symptoms", "health_chapters", "treatment_records"]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
});

describe("vitamin D detector — locale awareness", () => {
  it("temperate users with cardinal low-vd pattern land at moderate confidence", () => {
    setProfile("US", "temperate");
    addLowVitDPlusCalcium();
    const ctx = buildClinicalContext();
    const bone = detectPatterns(ctx).find(p => p.id === "bone_mineral_axis")!;
    expect(bone.baseStrength).toBe("moderate");
  });

  it("tropical users with the same pattern land one tier lower (weak)", () => {
    setProfile("SG", "tropical");
    addLowVitDPlusCalcium();
    const ctx = buildClinicalContext();
    const bone = detectPatterns(ctx).find(p => p.id === "bone_mineral_axis")!;
    expect(bone.baseStrength).toBe("weak");
    // Caution mentions lifestyle-driven low vitamin D
    expect(bone.cautions.some(c => /sunscreen|sun avoidance|lifestyle/i.test(c))).toBe(true);
  });

  it("subtropical users also get the locale downgrade", () => {
    setProfile("IN", "subtropical");
    addLowVitDPlusCalcium();
    const ctx = buildClinicalContext();
    const bone = detectPatterns(ctx).find(p => p.id === "bone_mineral_axis")!;
    expect(bone.baseStrength).toBe("weak");
  });
});
