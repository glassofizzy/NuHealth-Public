/**
 * Treatment/goal conflict detection — the SPINE PARITY CONTRACT.
 *
 * C5 rider: the legacy life-event conflict path (detectConflicts /
 * detectConflictsViaEngine) is retired; `spineConflictHints` over
 * treatment_records + health_chapters + profile is the sole ConflictHint
 * source. This file drives the spine with the SAME fire / no-fire matrix the
 * legacy path was tested against, plus the parity gaps the cutover had to
 * close: profile text pass-through, resolved-life-stage derivation, label→class
 * inference, resolved-chapter exclusion, and the no-double-report guarantee.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb, createIvfCycle } from "../db";
import { buildClinicalContext, detectPatterns, type ConflictHint } from "../patterns";
import { spineConflictHints } from "../interactionFlagsService";
import { createTreatment } from "../treatmentDb";

const DATE = "2026-05-20";
const FUTURE = "2027-12-31";
const PAST_END = "2025-01-01";

function addReading(bioId: string, value: number) {
  const reportId = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(reportId, DATE);
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), reportId, bioId, value);
}
function addChapter(label: string, startDate: string, endDate: string | null = null, domain = "condition") {
  getDb().prepare(`
    INSERT INTO health_chapters (id, domain, label, status, start_date, end_date, attributes)
    VALUES (?, ?, ?, ?, ?, ?, '{}')
  `).run(uuid(), domain, label, endDate ? "resolved" : "active", startDate, endDate);
}
function addTreatment(name: string, type: "supplement" | "medication", endDate: string | null = null, klass: string | null = null) {
  createTreatment({ type, name, class: klass, status: "active", start_date: "2026-01-01", end_date: endDate });
}
function setProfile(p: Partial<{ sex: string; life_stage: string; fertility_goal: string }>) {
  getDb().prepare(`
    INSERT INTO user_profile (id, sex, life_stage, fertility_goal) VALUES ('default', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET sex=excluded.sex, life_stage=excluded.life_stage, fertility_goal=excluded.fertility_goal
  `).run(p.sex ?? null, p.life_stage ?? null, p.fertility_goal ?? null);
}
/** Mirrors the insights seam exactly: ctx → patterns → spine hints with ctx profile. */
function run() {
  const ctx = buildClinicalContext();
  const patterns = detectPatterns(ctx);
  const conflicts = spineConflictHints(patterns.map(p => p.id), {
    sex: ctx.profile?.sex ?? null,
    lifeStage: ctx.profile?.life_stage ?? null,
    fertilityGoal: ctx.profile?.fertility_goal ?? null,
  });
  return { patterns, conflicts };
}

beforeEach(() => {
  const db = getDb();
  for (const t of ["test_results", "lab_reports", "stim_cycle_days", "ivf_cycles",
                   "health_chapters", "treatment_records", "user_profile", "health_symptoms"]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
});

const statinHint = (cs: ConflictHint[]) => cs.find(c => /statin/i.test(c.treatmentOrAction));
const exerciseHint = (cs: ConflictHint[]) => cs.find(c => /exercise/i.test(c.treatmentOrAction));
const ironHint = (cs: ConflictHint[]) =>
  cs.find(c => /iron|ferrous/i.test(c.treatmentOrAction) || /iron/i.test(c.contraindication));
const caloricHint = (cs: ConflictHint[]) => cs.find(c => /caloric restriction/i.test(c.treatmentOrAction));

// ── Statin-fertility (anticipatory, avoid) ────────────────────────────────────

describe("conflictDetection — statin vs fertility (curated rule, spine)", () => {
  function addHighLipids() { addReading("apob", 1.5); addReading("lpa", 90); }

  it("fires (avoid) on cardiometabolic_risk + fertility_goal", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addHighLipids();
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "cardiometabolic_risk")).toBe(true);
    const hit = statinHint(conflicts);
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("avoid");
    expect(hit!.patternId).toBe("cardiometabolic_risk");
  });

  it("fires on life_stage = fertility_planning (no explicit goal)", () => {
    setProfile({ life_stage: "fertility_planning" });
    addHighLipids();
    expect(statinHint(run().conflicts)).toBeDefined();
  });

  it("attributes to insulin_resistance when that is the lipid pattern", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("trig", 2.5); addReading("hdl", 1.0);
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "insulin_resistance")).toBe(true);
    expect(patterns.some(p => p.id === "cardiometabolic_risk")).toBe(false);
    expect(statinHint(conflicts)!.patternId).toBe("insulin_resistance");
  });

  it("does NOT fire without a fertility context", () => {
    setProfile({ sex: "F" });
    addHighLipids();
    expect(statinHint(run().conflicts)).toBeUndefined();
  });

  it("does NOT fire without a lipid/metabolic pattern", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("fer", 15);
    expect(statinHint(run().conflicts)).toBeUndefined();
  });

  it("parity: profile-only text pass-through — fires with ZERO chapters and ZERO treatments", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("apob", 1.5); addReading("lpa", 90);
    // Sanity: no spine entities at all — the hint must come from the profile text.
    expect((getDb().prepare("SELECT COUNT(*) n FROM health_chapters").get() as { n: number }).n).toBe(0);
    expect((getDb().prepare("SELECT COUNT(*) n FROM treatment_records").get() as { n: number }).n).toBe(0);
    expect(statinHint(run().conflicts)).toBeDefined();
  });

  it("parity: derived profile — spineConflictHints without a profile arg derives it from the DB", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("apob", 1.5); addReading("lpa", 90);
    const ctx = buildClinicalContext();
    const patternIds = detectPatterns(ctx).map(p => p.id);
    expect(statinHint(spineConflictHints(patternIds))).toBeDefined();
  });

  it("parity: RESOLVED life stage — an active IVF cycle (no intake fertility fields) triggers the rule", () => {
    setProfile({ sex: "F" });
    createIvfCycle({ name: "ER1", start_date: "2026-05-01", retrieval_date: null, status: "active" });
    addReading("apob", 1.5); addReading("lpa", 90);
    const ctx = buildClinicalContext();
    const patternIds = detectPatterns(ctx).map(p => p.id);
    // Derived path: resolveLifeStage(egg_freezing_ivf) reaches the rule text.
    expect(statinHint(spineConflictHints(patternIds))).toBeDefined();
  });
});

// ── Exercise-mobility (anticipatory, discuss) ─────────────────────────────────

describe("conflictDetection — exercise vs mobility limitation (curated rule, spine)", () => {
  it("fires (discuss) on lipid pattern + active knee condition chapter", () => {
    addReading("apob", 1.5); addReading("lpa", 90);
    addChapter("Knee ligament injury", "2026-03-01", null);
    const hit = exerciseHint(run().conflicts);
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("discuss");
    expect(hit!.patternId).toBe("cardiometabolic_risk");
  });

  it("fires on insulin_resistance + active spinal condition chapter", () => {
    addReading("trig", 2.5); addReading("hdl", 1.0);
    addChapter("Back injury — L4/L5", "2026-04-01", null);
    expect(exerciseHint(run().conflicts)!.patternId).toBe("insulin_resistance");
  });

  it("parity: does NOT fire when the mobility chapter is RESOLVED (ended in the past)", () => {
    addReading("apob", 1.5); addReading("lpa", 90);
    addChapter("Knee surgery", "2024-01-01", PAST_END);
    expect(exerciseHint(run().conflicts)).toBeUndefined();
  });

  it("does NOT fire without an exercise-relevant pattern", () => {
    addReading("fer", 15);
    addChapter("Knee fracture", "2026-01-01", null);
    expect(exerciseHint(run().conflicts)).toBeUndefined();
  });
});

// ── Iron over-supplement (active-entity, caution; suppressed when depleted) ────

describe("conflictDetection — iron over-supplement (curated rule, spine)", () => {
  const addIron = () => addTreatment("Ferrous Fumarate 300mg", "supplement");

  it("fires (caution) on active iron treatment + thyroid pattern, ferritin not low", () => {
    addReading("fer", 130); addReading("tsh", 5.0);
    addIron();
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "iron_depletion")).toBe(false);
    expect(patterns.some(p => p.id === "thyroid_axis")).toBe(true);
    const hit = ironHint(conflicts);
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("caution");
  });

  it("parity: label→class inference — 'Spatone' (null catalog class) still matches the iron rule", () => {
    addReading("fer", 130); addReading("tsh", 5.0);
    addTreatment("Spatone", "supplement");
    expect(ironHint(run().conflicts)).toBeDefined();
  });

  it("does NOT fire when iron_depletion IS detected (supplement appropriate)", () => {
    addReading("fer", 12); addReading("tsh", 5.0);
    addIron();
    const { patterns, conflicts } = run();
    expect(patterns.some(p => p.id === "iron_depletion")).toBe(true);
    expect(ironHint(conflicts)).toBeUndefined();
  });

  it("does NOT fire without an active iron supplement", () => {
    addReading("fer", 130); addReading("tsh", 5.0);
    expect(ironHint(run().conflicts)).toBeUndefined();
  });
});

// ── Caloric restriction vs goal (anticipatory, discuss) ───────────────────────

describe("conflictDetection — caloric restriction vs goal (curated rule, spine)", () => {
  it("fires (discuss) on insulin_resistance + performance life stage", () => {
    setProfile({ life_stage: "performance" });
    addReading("trig", 2.5); addReading("hdl", 1.0);
    const hit = caloricHint(run().conflicts);
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("discuss");
    expect(hit!.patternId).toBe("insulin_resistance");
  });

  it("fires on cardiometabolic_risk + active bulking treatment label", () => {
    addReading("apob", 1.5); addReading("lpa", 90);
    addTreatment("Bulking phase — strength training", "supplement", FUTURE);
    expect(caloricHint(run().conflicts)!.patternId).toBe("cardiometabolic_risk");
  });

  it("does NOT fire without a weight-relevant pattern", () => {
    setProfile({ life_stage: "performance" });
    addReading("fer", 15);
    expect(caloricHint(run().conflicts)).toBeUndefined();
  });
});

// ── Co-existing conflicts + the no-dup guarantee ──────────────────────────────

describe("conflictDetection — multiple simultaneous conflicts (spine)", () => {
  it("returns both statin-fertility and exercise-mobility when both apply", () => {
    setProfile({ fertility_goal: "trying_to_conceive" });
    addReading("apob", 1.5); addReading("lpa", 90);
    addChapter("ACL tear right knee", "2026-04-01", null);
    const { conflicts } = run();
    expect(statinHint(conflicts)).toBeDefined();
    expect(exerciseHint(conflicts)).toBeDefined();
  });

  it("no-dup guard: a chapter-sourced conflict is reported exactly ONCE (the retired dual path double-reported)", () => {
    addReading("apob", 1.5); addReading("lpa", 90);
    addChapter("ACL tear right knee", "2026-04-01", null);
    const { conflicts } = run();
    expect(conflicts.filter(c => /exercise/i.test(c.treatmentOrAction))).toHaveLength(1);
  });
});
