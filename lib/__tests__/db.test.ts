/**
 * DB layer tests — resolveRanges(), getAllRangesForBiomarker(), computeStatus()
 *
 * Uses the test DB (/tmp/tide-test.db via TEST_DB_PATH env) which is seeded
 * with all migrations on first getDb() call.  No fixtures written here —
 * these tests assert the seeded reference range data that ships with the app.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resolveRanges, getAllRangesForBiomarker, computeStatus, createIvfCycle, getDb, SCHEMA_VERSION } from "../db";
import type { RefRange } from "../db";

// ── SCHEMA_VERSION lock ────────────────────────────────────────────────────────
// A fully-migrated DB must land exactly on SCHEMA_VERSION. This fails when a
// migration is added without bumping the const — which would silently skip the
// automatic pre-migration backup guardrail.
describe("SCHEMA_VERSION lock", () => {
  it("fully-migrated DB version === SCHEMA_VERSION", () => {
    expect(getDb().pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
  });
});

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Minimal RefRange with wide optimal zone so boundary tests hit ref limits */
function mkRange(overrides: Partial<RefRange>): RefRange {
  return {
    id: "t", biomarker_id: "t",
    ref_min: null, ref_max: null,
    optimal_min: null, optimal_max: null,
    ref_text: null, gender: null,
    age_min: null, age_max: null,
    cycle_phase: null, label: null,
    ref_min_inclusive: 1, ref_max_inclusive: 1,
    ethnicity: null,
    ...overrides,
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// resolveRanges — seeded phase-dependent data
// ══════════════════════════════════════════════════════════════════════════════

describe("resolveRanges — Estradiol (E2) phase rows", () => {
  it("T-DB-1: Follicular → ref_min=0, ref_max=921.2", () => {
    const r = resolveRanges("e2", "Follicular");
    expect(r).not.toBeNull();
    expect(r!.ref_min).toBe(0);
    expect(r!.ref_max).toBe(921.2);
  });

  it("T-DB-2: IVF stim → ref_min=500, ref_max=3500", () => {
    const r = resolveRanges("e2", "IVF stim");
    expect(r).not.toBeNull();
    expect(r!.ref_min).toBe(500);
    expect(r!.ref_max).toBe(3500);
  });
});

describe("resolveRanges — Progesterone phase rows", () => {
  it("T-DB-3: Pregnancy - 1st Trimester → ref_min=8.9, ref_max=468.4", () => {
    const r = resolveRanges("prog", "Pregnancy - 1st Trimester");
    expect(r).not.toBeNull();
    expect(r!.ref_min).toBe(8.9);
    expect(r!.ref_max).toBe(468.4);
  });

  it("T-DB-4: Pregnancy - 2nd Trimester → ref_min=71.6, ref_max=303.1", () => {
    const r = resolveRanges("prog", "Pregnancy - 2nd Trimester");
    expect(r).not.toBeNull();
    expect(r!.ref_min).toBe(71.6);
    expect(r!.ref_max).toBe(303.1);
  });

  it("T-DB-5: Pregnancy - 3rd Trimester → ref_min=88.7, ref_max=771.2", () => {
    const r = resolveRanges("prog", "Pregnancy - 3rd Trimester");
    expect(r).not.toBeNull();
    expect(r!.ref_min).toBe(88.7);
    expect(r!.ref_max).toBe(771.2);
  });
});

describe("resolveRanges — non-phase-dependent marker falls through", () => {
  it("T-DB-6: LDL with Follicular phase → falls through to a non-phase row", () => {
    const withPhase    = resolveRanges("ldl", "Follicular");
    const withoutPhase = resolveRanges("ldl");
    // Must resolve to some row (LDL has a population default)
    expect(withPhase).not.toBeNull();
    // Should match the population default — no phase-specific row for LDL
    expect(withPhase!.cycle_phase).toBeNull();
    expect(withPhase!.ref_max).toBe(withoutPhase!.ref_max);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// resolveRanges — step-2 IVF-stim window inference from ivf_cycles (C1)
// ══════════════════════════════════════════════════════════════════════════════

describe("resolveRanges — step-2 infers 'IVF stim' from the ivf_cycles window (C1)", () => {
  const clean = () => {
    const db = getDb();
    db.prepare("DELETE FROM stim_cycle_days").run();
    db.prepare("DELETE FROM ivf_cycles").run();
    db.prepare("DELETE FROM life_events_archive WHERE id = 'le_orphan_stim'").run();
  };
  beforeEach(clean);
  afterEach(clean);

  it("T-DB-15: result dated inside the cycle span (no saved phase) → IVF stim range", () => {
    createIvfCycle({ name: "ER1", start_date: "2026-03-01", retrieval_date: "2026-03-14", status: "completed" });
    const r = resolveRanges("e2", null, "2026-03-07");
    expect(r).not.toBeNull();
    expect(r!.cycle_phase).toBe("IVF stim");
    expect(r!.ref_min).toBe(500);
    expect(r!.ref_max).toBe(3500);
  });

  it("T-DB-16: result dated after retrieval_date → no phase inferred (e2 has no non-phase default → null)", () => {
    createIvfCycle({ name: "ER1", start_date: "2026-03-01", retrieval_date: "2026-03-14", status: "completed" });
    const r = resolveRanges("e2", null, "2026-04-01");
    expect(r?.cycle_phase ?? null).toBeNull();
  });

  it("T-DB-17: retrieval_date NULL = open window → later dates still match", () => {
    createIvfCycle({ name: "ER2", start_date: "2026-03-01", retrieval_date: null, status: "active" });
    const r = resolveRanges("e2", null, "2026-05-20");
    expect(r).not.toBeNull();
    expect(r!.cycle_phase).toBe("IVF stim");
  });

  it("T-DB-18: overlapping cycles still resolve the IVF stim range (latest start wins)", () => {
    createIvfCycle({ name: "ER1", start_date: "2026-02-20", retrieval_date: "2026-03-10", status: "completed" });
    createIvfCycle({ name: "ER2", start_date: "2026-03-05", retrieval_date: null, status: "active" });
    const r = resolveRanges("e2", null, "2026-03-08");
    expect(r).not.toBeNull();
    expect(r!.cycle_phase).toBe("IVF stim");
  });

  it("T-DB-19: an archived life_events window never drives inference (cutover guard)", () => {
    getDb().prepare(`INSERT INTO life_events_archive (id, label, start_date, end_date, kind, cycle_phase)
                     VALUES ('le_orphan_stim', 'ER old', '2026-03-01', '2026-03-14', 'fertility', 'IVF stim')`).run();
    const r = resolveRanges("e2", null, "2026-03-07");
    expect(r?.cycle_phase ?? null).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// getAllRangesForBiomarker — row counts for seeded data
// ══════════════════════════════════════════════════════════════════════════════

describe("getAllRangesForBiomarker — seeded counts", () => {
  it("T-DB-7: e2 has ≥4 phase rows (Follicular, Mid-cycle, Luteal, IVF stim)", () => {
    const rows = getAllRangesForBiomarker("e2");
    expect(rows.length).toBeGreaterThanOrEqual(4);
    // Every row returned must have a cycle_phase (getAllRangesForBiomarker filters to phase rows)
    for (const r of rows) expect(r.cycle_phase).not.toBeNull();
  });

  it("T-DB-8: prog has ≥6 phase rows (Follicular, Luteal, IVF stim, 3 trimesters)", () => {
    const rows = getAllRangesForBiomarker("prog");
    expect(rows.length).toBeGreaterThanOrEqual(6);
  });

  it("T-DB-9: ldl has 0 phase rows (non-phase-dependent)", () => {
    const rows = getAllRangesForBiomarker("ldl");
    expect(rows.length).toBe(0);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// computeStatus — §21 required cases (supplement the existing computeStatus.test.ts)
// ══════════════════════════════════════════════════════════════════════════════

describe("computeStatus — §21 spec cases", () => {
  // ref=[3.5,7] optimal=[4,6]
  const r = mkRange({ ref_min: 3.5, ref_max: 7, optimal_min: 4, optimal_max: 6 });

  it("T-DB-10: 5.5 within optimal → optimal", () =>
    expect(computeStatus(5.5, r)).toBe("optimal"));

  it("T-DB-11: 6.5 in ref but outside optimal → borderline", () =>
    expect(computeStatus(6.5, r)).toBe("borderline"));

  it("T-DB-12: 7.5 above ref_max → atrisk", () =>
    expect(computeStatus(7.5, r)).toBe("atrisk"));

  it("T-DB-13: 3.0 below ref_min → atrisk", () =>
    expect(computeStatus(3.0, r)).toBe("atrisk"));

  it("T-DB-14: both optimal bounds null → optimal (in-range = optimal, §14)", () => {
    const noOptimal = mkRange({ ref_min: 3.5, ref_max: 7, optimal_min: null, optimal_max: null });
    expect(computeStatus(5.5, noOptimal)).toBe("optimal");
  });
});
