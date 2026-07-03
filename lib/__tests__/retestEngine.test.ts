/**
 * Sprint N — retest engine. Wipes the input tables (test_results, lab_reports,
 * life_events, user_profile) before each test and builds explicit fixtures.
 * Relies on the migration-seeded retest_interval_days + retest_treatment_rules.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { createTreatment } from "../treatmentDb";
import { computeRetests, applyTemplate } from "../retestEngine";

const NOW = new Date("2026-05-28T00:00:00Z");

function daysAgo(n: number): string {
  const d = new Date(NOW); d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
function addReport(date: string): string {
  const id = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(id, date);
  return id;
}
function addResult(reportId: string, bioId: string, value: number) {
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), reportId, bioId, value);
}
function addReading(bioId: string, value: number, date: string) {
  addResult(addReport(date), bioId, value);
}
function addReadingPhase(bioId: string, value: number, date: string, cyclePhase: string) {
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value, cycle_phase) VALUES (?, ?, ?, ?, ?)")
    .run(uuid(), addReport(date), bioId, value, cyclePhase);
}
function addQualReading(bioId: string, qualResult: string, date: string) {
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value, qualitative_result) VALUES (?, ?, ?, 0, ?)")
    .run(uuid(), addReport(date), bioId, qualResult);
}
function addEvent(label: string, kind: string, startDate: string) {
  // C5: interventions live in treatment_records — the engine reads getActiveInterventions.
  createTreatment({
    type: kind === "surgery" ? "procedure" : (kind as "medication" | "supplement"),
    name: label, status: "active", start_date: startDate,
  });
}

beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM test_results").run();
  db.prepare("DELETE FROM lab_reports").run();
  db.prepare("DELETE FROM treatment_records").run();
  db.prepare("DELETE FROM user_profile").run();
  db.prepare("DELETE FROM biomarker_panel_members WHERE panel_id LIKE 'tp_test%'").run();
  db.prepare("DELETE FROM biomarker_panels WHERE id LIKE 'tp_test%'").run();
  db.prepare("UPDATE app_settings SET retest_templates = NULL, correlation_templates = NULL WHERE id = 'default'").run();
});

const find = (entries: ReturnType<typeof computeRetests>, id: string) => entries.find(e => e.biomarkerId === id);
const hasReason = (entries: ReturnType<typeof computeRetests>, id: string, kind: string) =>
  !!find(entries, id)?.reasons.some(r => r.kind === kind);

describe("retestEngine — stale", () => {
  it("T-RT-1: fires when past the retest interval", () => {
    addReading("vd", 50, daysAgo(400)); // vd interval = 365; 50 is optimal (40–80)
    expect(hasReason(computeRetests(NOW), "vd", "stale")).toBe(true);
  });

  it("T-RT-2: suppressed within the interval", () => {
    addReading("vd", 50, daysAgo(100));
    expect(find(computeRetests(NOW), "vd")).toBeUndefined();
  });

  // Sprint U Workstream 6 — freshness/volatility_class is the source of truth.
  it("T-RT-2a: stable_genetic markers (Lp(a)) never fire a stale signal", () => {
    addReading("lpa", 20, daysAgo(800)); // optimal range; very old
    expect(find(computeRetests(NOW), "lpa")?.reasons.some(r => r.kind === "stale")).not.toBe(true);
  });

  it("T-RT-2b: inflammation class fires after its 56d window (CRP), not the historical 365d", () => {
    // CRP is volatility_class='inflammation' (currentMaxDays=56). A 90d-old result is stale.
    // Pre-Sprint-T this would have required >365d.
    addReading("crp", 2, daysAgo(90));
    expect(hasReason(computeRetests(NOW), "crp", "stale")).toBe(true);
  });

  it("T-RT-2c: explicit per-biomarker override wins over class default", () => {
    // Force vitamin D to an override of 30 days, then plant a 60d-old reading.
    // Class default (nutrient = 365d) would suppress; override (30d) should fire.
    getDb().prepare("UPDATE biomarkers SET retest_interval_days = 30 WHERE id = 'vd'").run();
    addReading("vd", 50, daysAgo(60));
    expect(hasReason(computeRetests(NOW), "vd", "stale")).toBe(true);
    // Reset for downstream tests.
    getDb().prepare("UPDATE biomarkers SET retest_interval_days = NULL WHERE id = 'vd'").run();
  });
});

describe("retestEngine — severity", () => {
  it("T-RT-3: at-risk older than 14d emits with suggestedDays=28", () => {
    addReading("vd", 15, daysAgo(30)); // 15 < ref_min 30 → atrisk
    const r = find(computeRetests(NOW), "vd")!.reasons.find(x => x.kind === "severity");
    expect(r).toMatchObject({ kind: "severity", status: "atrisk", suggestedDays: 28 });
  });

  it("T-RT-4: suppressed when newer than 14d", () => {
    addReading("vd", 15, daysAgo(7));
    // vd is in the seeded Bone & Mineral panel, so a recent reading legitimately
    // fires a companion gap — but severity must NOT fire for a <14d-old result.
    expect(hasReason(computeRetests(NOW), "vd", "severity")).toBe(false);
  });
});

describe("retestEngine — treatment", () => {
  it("T-RT-5: levothyroxine event → due = start + 42d", () => {
    const start = daysAgo(30);
    addEvent("Levothyroxine 50mcg", "medication", start);
    addReading("tsh", 2.0, daysAgo(20));
    const r = find(computeRetests(NOW), "tsh")!.reasons.find(x => x.kind === "treatment") as
      Extract<import("../retestEngine").RetestReason, { kind: "treatment" }>;
    expect(r.intervalDays).toBe(42);
    expect(r.eventDate).toBe(start);
  });

  it("T-RT-6: label LIKE matches 'Levothyroxine 50mcg' and 'Synthroid'", () => {
    addEvent("Levothyroxine 50mcg", "medication", daysAgo(10));
    expect(hasReason(computeRetests(NOW), "tsh", "treatment")).toBe(true);

    getDb().prepare("DELETE FROM treatment_records").run();
    addEvent("Synthroid", "medication", daysAgo(10));
    expect(hasReason(computeRetests(NOW), "tsh", "treatment")).toBe(true);
  });

  it("T-RT-6b: a medication treatment_record (not a life_event) triggers the treatment-retest (C2)", () => {
    // The disconnect-fix: interventions live in treatment_records, and the retest engine now
    // reads them via getActiveInterventions — no life_event needed.
    getDb().prepare("INSERT INTO treatment_records (id, type, label, status, start_date) VALUES (?, 'medication', ?, 'active', ?)")
      .run("tr_test_levo", "Levothyroxine 50mcg", daysAgo(30));
    addReading("tsh", 2.0, daysAgo(20));
    expect(hasReason(computeRetests(NOW), "tsh", "treatment")).toBe(true);
    getDb().prepare("DELETE FROM treatment_records WHERE id = 'tr_test_levo'").run();
  });
});

describe("retestEngine — trend", () => {
  it("T-RT-7: 3 monotonic readings >15% emits trend (volatile marker)", () => {
    addReading("fer", 40, daysAgo(120));
    addReading("fer", 60, daysAgo(60));
    addReading("fer", 90, daysAgo(10));
    const r = find(computeRetests(NOW), "fer")!.reasons.find(x => x.kind === "trend") as
      Extract<import("../retestEngine").RetestReason, { kind: "trend" }>;
    expect(r.direction).toBe("up");
    expect(r.readingCount).toBe(3);
  });

  it("T-RT-8: stable marker (likely_changes=0) is skipped for trend", () => {
    addReading("creat", 50, daysAgo(120));
    addReading("creat", 60, daysAgo(60));
    addReading("creat", 75, daysAgo(10));
    expect(hasReason(computeRetests(NOW), "creat", "trend")).toBe(false);
  });

  it("T-RT-9: non-monotonic readings do not emit trend", () => {
    addReading("fer", 40, daysAgo(120));
    addReading("fer", 90, daysAgo(60));
    addReading("fer", 50, daysAgo(10));
    expect(hasReason(computeRetests(NOW), "fer", "trend")).toBe(false);
  });
});

describe("retestEngine — companion gap", () => {
  // Sprint U W2 — companion gaps now derive from RELATIONSHIP_AXES (not PANELS).
  it("T-RT-10: ordering one repro hormone surfaces companion gaps from hormonal_fertility axis", () => {
    addReading("fsh", 8, daysAgo(10)); // amh/lh/e2/prog/tsh have no readings
    const r = find(computeRetests(NOW), "fsh")!.reasons.find(x => x.kind === "companion") as
      Extract<import("../retestEngine").RetestReason, { kind: "companion" }>;
    expect(r).toBeDefined();
    // Axis name surfaces in the companion reason
    expect(r.panelName).toContain("Hormonal");
    // At least one of the missing repro markers shows up
    const missing = new Set(r.missingBiomarkerIds);
    expect([...missing].some(id => ["amh", "lh", "e2", "prog", "tsh"].includes(id))).toBe(true);
  });

  it("T-RT-10b: companion missing list is capped at MAX_COMPANION_MISSING (3)", () => {
    // cardio_metabolic axis has 16 members; ordering LDL alone leaves 15 missing.
    addReading("ldl", 3.0, daysAgo(10));
    const r = find(computeRetests(NOW), "ldl")!.reasons.find(x => x.kind === "companion") as
      Extract<import("../retestEngine").RetestReason, { kind: "companion" }>;
    expect(r).toBeDefined();
    expect(r.missingBiomarkerIds.length).toBeLessThanOrEqual(3);
  });
});

describe("retestEngine — merge, sort, empty", () => {
  it("T-RT-11: same biomarker with stale + severity → one entry, two reasons", () => {
    addReading("vd", 15, daysAgo(400)); // atrisk AND past 365d interval
    const e = find(computeRetests(NOW), "vd")!;
    const kinds = e.reasons.map(r => r.kind).sort();
    expect(kinds).toEqual(["severity", "stale"]);
  });

  it("T-RT-12: entries sorted by ascending earliestDueDate", () => {
    addReading("vd", 15, daysAgo(400));  // severity due ~ -372d (very overdue)
    addReading("ldl", 4.0, daysAgo(20)); // atrisk (>3.0), severity due = -20+28 = +8d
    const entries = computeRetests(NOW);
    const dates = entries.map(e => e.earliestDueDate);
    expect([...dates]).toEqual([...dates].sort());
  });

  it("T-RT-13: empty DB → []", () => {
    expect(computeRetests(NOW)).toEqual([]);
  });
});

describe("retestEngine — templates", () => {
  it("T-RT-14: applyTemplate resolves known and leaves unknown placeholders literal", () => {
    expect(applyTemplate("{a} and {b}", { a: "X" })).toBe("X and {b}");
  });

  it("T-RT-15: NULL retest_templates uses built-in default copy", () => {
    addReading("vd", 50, daysAgo(400)); // stale
    const e = find(computeRetests(NOW), "vd")!;
    expect(e.suggestion).toContain("last tested");
    expect(e.suggestion).toContain("annual");
  });

  it("T-RT-16: custom retest_templates override the default", () => {
    getDb().prepare("UPDATE app_settings SET retest_templates = ? WHERE id = 'default'")
      .run(JSON.stringify({ stale: "RECHECK {biomarker} NOW" }));
    addReading("vd", 50, daysAgo(400));
    expect(find(computeRetests(NOW), "vd")!.suggestion).toBe("RECHECK Vitamin D Total NOW");
  });
});

describe("retestEngine — IVF-stim, direction, qualitative display", () => {
  it("T-RT-17: phase-dependent hormone during IVF stim is suppressed", () => {
    addReadingPhase("e2", 10000, daysAgo(30), "IVF stim"); // >4000 stim ref → atrisk, but suppressed
    expect(find(computeRetests(NOW), "e2")).toBeUndefined();
  });

  it("T-RT-18: out-of-range direction is labelled high/low", () => {
    addReading("ldl", 5.0, daysAgo(30)); // >3.0 ref_max → high
    addReading("vd", 15, daysAgo(30));   // <30 ref_min → low
    const entries = computeRetests(NOW);
    expect(find(entries, "ldl")!.direction).toBe("high");
    expect(find(entries, "vd")!.direction).toBe("low");
  });

  it("T-RT-19: qualitative markers show the result, not the (0) sentinel", () => {
    addQualReading("uclarity", "Cloudy", daysAgo(30)); // expected "Clear" → atrisk
    const e = find(computeRetests(NOW), "uclarity")!;
    expect(e.suggestion).toContain("Cloudy");
    expect(e.suggestion).not.toContain("(0)");
  });
});
