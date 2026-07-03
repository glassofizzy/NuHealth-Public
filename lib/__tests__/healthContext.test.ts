/**
 * Migration 22 — female context foundation: profile columns, symptom intake,
 * and androgen/thyroid catalog additions.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { getDb, getSymptoms, getActiveSymptoms, upsertSymptom, deleteSymptom } from "../db";

beforeEach(() => {
  getDb().prepare("DELETE FROM health_symptoms").run();
});

describe("migration 22 — schema presence", () => {
  it("is at user_version ≥ 22", () => {
    const v = getDb().pragma("user_version", { simple: true }) as number;
    expect(v).toBeGreaterThanOrEqual(22);
  });

  it("adds the female-context columns to user_profile", () => {
    const cols = (getDb().pragma("table_info(user_profile)") as { name: string }[]).map(c => c.name);
    for (const c of ["life_stage", "fertility_goal", "contraception", "cycle_regularity", "cycle_length_days", "period_heaviness", "family_history"]) {
      expect(cols).toContain(c);
    }
  });

  it("creates the health_symptoms table", () => {
    const t = getDb().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='health_symptoms'").get();
    expect(t).toBeDefined();
  });

  it("seeds the androgen/thyroid biomarkers in the hormones category", () => {
    const rows = getDb().prepare("SELECT id, category_id FROM biomarkers WHERE id IN ('testo','shbg','dheas','ft3')").all() as { id: string; category_id: string }[];
    expect(rows.map(r => r.id).sort()).toEqual(["dheas", "ft3", "shbg", "testo"]);
    for (const r of rows) expect(r.category_id).toBe("hormones");
  });

  it("registers aliases for the new markers", () => {
    const a = getDb().prepare("SELECT biomarker_id FROM biomarker_aliases WHERE alias = 'free t3'").get() as { biomarker_id: string } | undefined;
    expect(a?.biomarker_id).toBe("ft3");
    const b = getDb().prepare("SELECT biomarker_id FROM biomarker_aliases WHERE alias = 'total testosterone'").get() as { biomarker_id: string } | undefined;
    expect(b?.biomarker_id).toBe("testo");
  });
});

describe("symptom intake helpers", () => {
  it("upserts, lists active, deactivates, and deletes by symptom", () => {
    upsertSymptom({ symptom: "fatigue", severity: "moderate" });
    upsertSymptom({ symptom: "heavy_periods", severity: "severe" });
    expect(getActiveSymptoms().map(s => s.symptom).sort()).toEqual(["fatigue", "heavy_periods"]);

    // Upsert is keyed by symptom — updates in place, does not duplicate.
    upsertSymptom({ symptom: "fatigue", severity: "mild" });
    const fatigue = getSymptoms().filter(s => s.symptom === "fatigue");
    expect(fatigue).toHaveLength(1);
    expect(fatigue[0].severity).toBe("mild");

    // Deactivate → drops out of active list but row remains.
    upsertSymptom({ symptom: "fatigue", active: 0 });
    expect(getActiveSymptoms().map(s => s.symptom)).toEqual(["heavy_periods"]);
    expect(getSymptoms().map(s => s.symptom).sort()).toEqual(["fatigue", "heavy_periods"]);

    deleteSymptom("fatigue");
    expect(getSymptoms().map(s => s.symptom)).toEqual(["heavy_periods"]);
  });
});
