/**
 * Cross-category treatment/goal conflict detection.
 * Verifies that detectConflicts() fires the right ConflictHint (or no hint) for
 * each rule: statin-fertility, exercise-mobility, iron over-supplement, and
 * caloric-restriction goal. Uses the same fixture pattern as patterns.test.ts —
 * wipes test tables before each case and builds explicit readings.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { buildClinicalContext, detectPatterns, detectConflicts } from "../patterns";

const DATE = "2026-05-20";
const FUTURE = "2027-12-31";
const PAST_END = "2025-01-01"; // clearly before today (2026-05-30)

function addReading(bioId: string, value: number, opts: { cyclePhase?: string; cycleDay?: number } = {}) {
  const reportId = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(reportId, DATE);
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value, cycle_phase, cycle_day) VALUES (?, ?, ?, ?, ?, ?)")
    .run(uuid(), reportId, bioId, value, opts.cyclePhase ?? null, opts.cycleDay ?? null);
}

function addEvent(label: string, kind: string, startDate: string, endDate: string | null = null) {
  getDb().prepare("INSERT INTO life_events (id, label, start_date, end_date, kind) VALUES (?, ?, ?, ?, ?)")
    .run(uuid(), label, startDate, endDate, kind);
}

function setProfile(p: Partial<{
  sex: string; birth_year: number; life_stage: string; fertility_goal: string;
  contraception: string; cycle_regularity: string; period_heaviness: string; family_history: string;
}>) {
  getDb().prepare(`
    INSERT INTO user_profile
      (id, sex, birth_year, life_stage, fertility_goal, contraception,
       cycle_regularity, period_heaviness, family_history)
    VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sex=excluded.sex, birth_year=excluded.birth_year, life_stage=excluded.life_stage,
      fertility_goal=excluded.fertility_goal, contraception=excluded.contraception,
      cycle_regularity=excluded.cycle_regularity, period_heaviness=excluded.period_heaviness,
      family_history=excluded.family_history
  `).run(
    p.sex ?? null, p.birth_year ?? null, p.life_stage ?? null, p.fertility_goal ?? null,
    p.contraception ?? null, p.cycle_regularity ?? null, p.period_heaviness ?? null,
    p.family_history ?? null,
  );
}

function run() {
  const ctx = buildClinicalContext();
  const patterns = detectPatterns(ctx);
  const conflicts = detectConflicts(patterns, ctx);
  return { ctx, patterns, conflicts };
}

beforeEach(() => {
  const db = getDb();
  for (const t of ["test_results", "lab_reports", "life_events", "user_profile", "health_symptoms"]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
});

// ── Statin-fertility conflict ─────────────────────────────────────────────────

describe("conflictDetection — statin-fertility", () => {
  function addHighLipids() {
    addReading("apob", 1.5);  // ref 0.6–1.15 → high → cardiometabolic_risk
    addReading("lpa", 90);    // ref 0–30    → high
  }

  it("fires when cardiometabolic_risk detected + fertility_goal = trying_to_conceive", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addHighLipids();
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "cardiometabolic_risk")).toBe(true);
    const hit = conflicts.find(c => c.conflictType === "treatment_contraindication");
    expect(hit).toBeDefined();
    expect(hit!.patternId).toBe("cardiometabolic_risk");
    expect(hit!.severity).toBe("avoid");
    expect(hit!.treatmentOrAction).toMatch(/statin/i);
    expect(hit!.evidence.some(e => /trying to conceive/i.test(e))).toBe(true);
  });

  it("fires when life_stage = fertility_planning (no explicit fertility_goal)", () => {
    setProfile({ life_stage: "fertility_planning" });
    addHighLipids();
    const { conflicts } = run();
    const hit = conflicts.find(c => c.conflictType === "treatment_contraindication");
    expect(hit).toBeDefined();
    expect(hit!.evidence.some(e => /fertility_planning/i.test(e))).toBe(true);
  });

  it("fires on insulin_resistance pattern when no cardiometabolic_risk", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("trig", 2.5);  // high → insulin_resistance signal
    addReading("hdl", 1.0);   // low  → insulin_resistance signal (ref 1.2–2.5)
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "insulin_resistance")).toBe(true);
    expect(patterns.some(p => p.id === "cardiometabolic_risk")).toBe(false);
    const hit = conflicts.find(c => c.conflictType === "treatment_contraindication");
    expect(hit).toBeDefined();
    expect(hit!.patternId).toBe("insulin_resistance");
  });

  it("does NOT fire when lipid pattern fires but no fertility goal or life stage", () => {
    setProfile({ sex: "F" }); // no fertility_goal, no relevant life_stage
    addHighLipids();
    const { conflicts } = run();
    expect(conflicts.some(c => c.conflictType === "treatment_contraindication")).toBe(false);
  });

  it("does NOT fire when fertility goal is set but no lipid/metabolic pattern detected", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("fer", 15); // only iron depletion signal — no lipid pattern
    const { conflicts } = run();
    expect(conflicts.some(c => c.conflictType === "treatment_contraindication")).toBe(false);
  });
});

// ── Exercise-mobility conflict ────────────────────────────────────────────────

describe("conflictDetection — exercise-mobility", () => {
  it("fires when cardiometabolic_risk detected + active knee condition (no end date)", () => {
    addReading("apob", 1.5);
    addReading("lpa", 90);
    addEvent("Knee ligament injury", "condition", "2026-03-01", null); // ongoing
    const { conflicts } = run();
    const hit = conflicts.find(c => c.conflictType === "mobility_exercise_conflict");
    expect(hit).toBeDefined();
    expect(hit!.patternId).toBe("cardiometabolic_risk");
    expect(hit!.severity).toBe("discuss");
  });

  it("fires when insulin_resistance detected + active spinal condition", () => {
    addReading("trig", 2.5);
    addReading("hdl", 1.0);
    addEvent("Back injury — L4/L5", "condition", "2026-04-01", null);
    const { conflicts } = run();
    const hit = conflicts.find(c => c.conflictType === "mobility_exercise_conflict");
    expect(hit).toBeDefined();
    expect(hit!.patternId).toBe("insulin_resistance");
  });

  it("does NOT fire when mobility condition ended in the past", () => {
    addReading("apob", 1.5);
    addReading("lpa", 90);
    addEvent("Knee surgery", "condition", "2024-01-01", PAST_END); // resolved
    const { conflicts } = run();
    expect(conflicts.some(c => c.conflictType === "mobility_exercise_conflict")).toBe(false);
  });

  it("does NOT fire when no exercise-heavy pattern is detected", () => {
    // Only iron depletion — no exercise-heavy pattern
    addReading("fer", 15);
    addEvent("Knee fracture", "condition", "2026-01-01", null);
    const { conflicts } = run();
    expect(conflicts.some(c => c.conflictType === "mobility_exercise_conflict")).toBe(false);
  });
});

// ── Iron over-supplement conflict ─────────────────────────────────────────────

describe("conflictDetection — iron over-supplement", () => {
  function addIronSupplement() {
    addEvent("Ferrous Fumarate 300mg", "supplement", "2026-01-01", null);
  }

  it("fires when ferritin is high-normal + active iron supplement + thyroid pattern, no iron_depletion", () => {
    // fer = 130 → high-normal (F ref 13–150; 130 >= 150 - 0.25*137 ≈ 115.75) — NOT depleted
    addReading("fer", 130);
    addReading("tsh", 5.0);   // ref 0.4–4.0 → high → thyroid_axis
    addIronSupplement();
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "iron_depletion")).toBe(false);
    expect(patterns.some(p => p.id === "thyroid_axis")).toBe(true);
    const hit = conflicts.find(c => c.conflictType === "supplement_interaction");
    expect(hit).toBeDefined();
    expect(hit!.treatmentOrAction).toMatch(/iron/i);
    expect(hit!.severity).toBe("caution");
  });

  it("does NOT fire when iron_depletion IS detected (supplement may be appropriate)", () => {
    addReading("fer", 12);    // clearly low (F ref_min = 13) → iron_depletion fires
    addReading("tsh", 5.0);   // thyroid_axis fires too
    addIronSupplement();
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "iron_depletion")).toBe(true);
    expect(conflicts.some(c => c.conflictType === "supplement_interaction")).toBe(false);
  });

  it("does NOT fire when no iron supplement is logged", () => {
    addReading("fer", 130);
    addReading("tsh", 5.0);
    // no supplement event
    const { conflicts } = run();
    expect(conflicts.some(c => c.conflictType === "supplement_interaction")).toBe(false);
  });
});

// ── Caloric restriction goal conflict ─────────────────────────────────────────

describe("conflictDetection — caloric restriction vs goal", () => {
  it("fires when insulin_resistance detected + life_stage = performance", () => {
    setProfile({ life_stage: "performance" });
    addReading("trig", 2.5);
    addReading("hdl", 1.0);
    const { conflicts } = run();
    const hit = conflicts.find(c => c.conflictType === "goal_action_conflict");
    expect(hit).toBeDefined();
    expect(hit!.patternId).toBe("insulin_resistance");
    expect(hit!.treatmentOrAction).toMatch(/caloric restriction/i);
    expect(hit!.severity).toBe("discuss");
    expect(hit!.evidence.some(e => /performance/i.test(e))).toBe(true);
  });

  it("fires when cardiometabolic_risk detected + active bulking life event", () => {
    addReading("apob", 1.5);
    addReading("lpa", 90);
    addEvent("Bulking phase — strength training", "supplement", "2026-01-01", FUTURE);
    const { conflicts } = run();
    const hit = conflicts.find(c => c.conflictType === "goal_action_conflict");
    expect(hit).toBeDefined();
    expect(hit!.patternId).toBe("cardiometabolic_risk");
  });

  it("does NOT fire when weight-related pattern is absent", () => {
    setProfile({ life_stage: "performance" });
    addReading("fer", 15); // only iron signal
    const { conflicts } = run();
    expect(conflicts.some(c => c.conflictType === "goal_action_conflict")).toBe(false);
  });
});

// ── Multiple conflicts co-existing ───────────────────────────────────────────

describe("conflictDetection — multiple simultaneous conflicts", () => {
  it("returns both statin-fertility and exercise-mobility when both conditions are met", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("apob", 1.5);
    addReading("lpa", 90);
    addEvent("ACL tear right knee", "condition", "2026-04-01", null);
    const { conflicts } = run();
    expect(conflicts.some(c => c.conflictType === "treatment_contraindication")).toBe(true);
    expect(conflicts.some(c => c.conflictType === "mobility_exercise_conflict")).toBe(true);
  });
});
