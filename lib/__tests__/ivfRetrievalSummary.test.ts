import { describe, it, expect } from "vitest";
import {
  getRetrievalDisplayState,
  formatBlastocystLabel,
} from "../ivfRetrievalUtils";
import type { RetrievalOutcome } from "../db";

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeOutcome(overrides: Partial<RetrievalOutcome>): RetrievalOutcome {
  return {
    id: "test-id",
    cycle_id: "test-cycle",
    retrieval_date: "2026-03-10",
    eggs_retrieved: 9,
    eggs_mature: 7,
    eggs_fertilized: 6,
    blastocysts: [],
    pgt_a_done: 0,
    euploid_count: null,
    outcome_notes: null,
    discussion_points: [],
    status: "completed",
    created_at: "2026-03-10T10:00:00",
    updated_at: "2026-03-10T10:00:00",
    ...overrides,
  };
}

const ALPHA_OUTCOME = makeOutcome({
  eggs_retrieved: 9,
  eggs_mature: 7,
  eggs_fertilized: 6,
  blastocysts: [
    { day: 5, grade: "6AA", count: 1 },
    { day: 5, grade: "5BB", count: 2 },
    { day: 6, grade: "4BC", count: 1 },
  ],
  pgt_a_done: 1,
  euploid_count: 3,
  discussion_points: ["FET recommended", "PGT in 2 weeks"],
  status: "completed",
});

const BETA_OUTCOME = makeOutcome({
  eggs_retrieved: 15,
  eggs_mature: 12,
  eggs_fertilized: 10,
  blastocysts: [
    { day: 5, grade: "6AA", count: 3 },
    { day: 5, grade: "5AB", count: 2 },
    { day: 6, grade: "5BB", count: 3 },
    { day: 6, grade: "4BC", count: 2 },
  ],
  pgt_a_done: 0,
  discussion_points: [],
  status: "completed",
});

// ── getRetrievalDisplayState ──────────────────────────────────────────────────

describe("getRetrievalDisplayState", () => {
  it("T-SUM-1: completed state has state='completed'", () => {
    const ds = getRetrievalDisplayState(ALPHA_OUTCOME);
    expect(ds.state).toBe("completed");
  });

  it("T-SUM-2: cancelled state has state='cancelled'", () => {
    const cancelled = makeOutcome({ status: "cancelled" });
    const ds = getRetrievalDisplayState(cancelled);
    expect(ds.state).toBe("cancelled");
  });

  it("T-SUM-3: eggs metrics are passed through correctly", () => {
    const ds = getRetrievalDisplayState(ALPHA_OUTCOME);
    expect(ds.eggsRetrieved).toBe(9);
    expect(ds.eggsMature).toBe(7);
    expect(ds.eggsFertilized).toBe(6);
  });

  it("T-SUM-4: showBlastocysts=true when blastocysts present", () => {
    const ds = getRetrievalDisplayState(ALPHA_OUTCOME);
    expect(ds.showBlastocysts).toBe(true);
  });

  it("showBlastocysts=false when blastocysts empty", () => {
    const noBlasts = makeOutcome({ blastocysts: [] });
    const ds = getRetrievalDisplayState(noBlasts);
    expect(ds.showBlastocysts).toBe(false);
  });

  it("T-SUM-5: blastocysts grouped by day", () => {
    const ds = getRetrievalDisplayState(ALPHA_OUTCOME);
    expect(Object.keys(ds.blastocystsByDay)).toHaveLength(2);
    expect(ds.blastocystsByDay[5]).toHaveLength(2);
    expect(ds.blastocystsByDay[6]).toHaveLength(1);
  });

  it("T-SUM-5b: BETA_OUTCOME blastocysts grouped correctly", () => {
    const ds = getRetrievalDisplayState(BETA_OUTCOME);
    expect(ds.blastocystsByDay[5]).toHaveLength(2);
    expect(ds.blastocystsByDay[6]).toHaveLength(2);
  });

  it("T-SUM-6: totalBlastocysts sums all entry counts", () => {
    const ds = getRetrievalDisplayState(ALPHA_OUTCOME); // 1+2+1 = 4
    expect(ds.totalBlastocysts).toBe(4);
  });

  it("BETA totalBlastocysts sums correctly", () => {
    const ds = getRetrievalDisplayState(BETA_OUTCOME); // 3+2+3+2 = 10
    expect(ds.totalBlastocysts).toBe(10);
  });

  it("T-SUM-7: showNextSteps=true when discussion_points present", () => {
    const ds = getRetrievalDisplayState(ALPHA_OUTCOME);
    expect(ds.showNextSteps).toBe(true);
  });

  it("showNextSteps=false when discussion_points empty", () => {
    const ds = getRetrievalDisplayState(BETA_OUTCOME);
    expect(ds.showNextSteps).toBe(false);
  });

  it("warnings propagated from validateRetrievalOutcome", () => {
    const badOutcome = makeOutcome({
      eggs_retrieved: 5,
      eggs_mature: 10, // > retrieved → warning
    });
    const ds = getRetrievalDisplayState(badOutcome);
    expect(ds.warnings.length).toBeGreaterThan(0);
  });

  it("null egg values produce null in display state", () => {
    const noMetrics = makeOutcome({ eggs_retrieved: null, eggs_mature: null, eggs_fertilized: null });
    const ds = getRetrievalDisplayState(noMetrics);
    expect(ds.eggsRetrieved).toBeNull();
    expect(ds.eggsMature).toBeNull();
    expect(ds.eggsFertilized).toBeNull();
  });
});

// ── formatBlastocystLabel ─────────────────────────────────────────────────────

describe("formatBlastocystLabel", () => {
  it("T-SUM-8: count=1 → just the grade string", () => {
    expect(formatBlastocystLabel({ day: 5, grade: "6AA", count: 1 })).toBe("6AA");
  });

  it("T-SUM-9: count>1 → 'N× GRADE'", () => {
    expect(formatBlastocystLabel({ day: 5, grade: "5AA", count: 4 })).toBe("4× 5AA");
  });

  it("count=2 → '2× GRADE'", () => {
    expect(formatBlastocystLabel({ day: 6, grade: "4BC", count: 2 })).toBe("2× 4BC");
  });
});
