import { describe, it, expect, beforeEach } from "vitest";
import { getDb } from "../db";
import {
  createIvfCycle,
  getRetrievalOutcome,
  upsertRetrievalOutcome,
  deleteIvfCycle,
} from "../db";
import type { RetrievalOutcomeInput } from "../db";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const CYCLE_DATA = {
  name: "Retrieval Test Cycle",
  start_date: "2026-03-01",
  status: "completed" as const,
};

const ALPHA_OUTCOME: RetrievalOutcomeInput = {
  cycle_id: "",           // filled in per-test
  retrieval_date: "2026-03-10",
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
  outcome_notes: "Excellent response",
  discussion_points: ["FET recommended", "PGT results expected in 2 weeks"],
  status: "completed",
};

const BETA_OUTCOME: RetrievalOutcomeInput = {
  cycle_id: "",
  retrieval_date: "2026-04-15",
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
  euploid_count: null,
  outcome_notes: null,
  discussion_points: [],
  status: "completed",
};

// ── Cleanup ────────────────────────────────────────────────────────────────────

function cleanRetrieval() {
  const db = getDb();
  db.prepare("DELETE FROM ivf_retrieval_outcomes").run();
  db.prepare("DELETE FROM stim_cycle_days").run();
  db.prepare("DELETE FROM ivf_cycles").run();
  db.prepare("DELETE FROM lab_reports WHERE id LIKE 'ivf-stim-%'").run();
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("ivf_retrieval_outcomes migration", () => {
  it("T-RET-1: ivf_retrieval_outcomes table exists after migration v19", () => {
    const db = getDb();
    const table = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='ivf_retrieval_outcomes'"
    ).get() as { name: string } | undefined;
    expect(table?.name).toBe("ivf_retrieval_outcomes");
  });
});

describe("upsertRetrievalOutcome", () => {
  beforeEach(cleanRetrieval);

  it("T-RET-2: creates a new outcome record", () => {
    const cycle = createIvfCycle({ ...CYCLE_DATA });
    const input = { ...ALPHA_OUTCOME, cycle_id: cycle.id };
    const outcome = upsertRetrievalOutcome(input);

    expect(outcome.id).toBeTruthy();
    expect(outcome.cycle_id).toBe(cycle.id);
    expect(outcome.eggs_retrieved).toBe(9);
    expect(outcome.eggs_mature).toBe(7);
    expect(outcome.eggs_fertilized).toBe(6);
    expect(outcome.pgt_a_done).toBe(1);
    expect(outcome.euploid_count).toBe(3);
    expect(outcome.status).toBe("completed");
    expect(outcome.retrieval_date).toBe("2026-03-10");
    expect(outcome.outcome_notes).toBe("Excellent response");
  });

  it("T-RET-3: updates existing outcome (upsert semantics)", () => {
    const cycle = createIvfCycle({ ...CYCLE_DATA });
    upsertRetrievalOutcome({ ...ALPHA_OUTCOME, cycle_id: cycle.id });

    // Update egg counts
    const updated = upsertRetrievalOutcome({
      cycle_id: cycle.id,
      eggs_retrieved: 11,
      eggs_mature: 9,
      eggs_fertilized: 8,
    });

    expect(updated.eggs_retrieved).toBe(11);
    expect(updated.eggs_mature).toBe(9);
    expect(updated.eggs_fertilized).toBe(8);

    // Only one record should exist
    const db = getDb();
    const count = (db.prepare(
      "SELECT COUNT(*) as n FROM ivf_retrieval_outcomes WHERE cycle_id = ?"
    ).get(cycle.id) as { n: number }).n;
    expect(count).toBe(1);
  });

  it("T-RET-4: blastocysts JSON round-trips correctly", () => {
    const cycle = createIvfCycle({ ...CYCLE_DATA });
    const outcome = upsertRetrievalOutcome({ ...BETA_OUTCOME, cycle_id: cycle.id });

    expect(outcome.blastocysts).toHaveLength(4);
    expect(outcome.blastocysts[0]).toEqual({ day: 5, grade: "6AA", count: 3 });
    expect(outcome.blastocysts[1]).toEqual({ day: 5, grade: "5AB", count: 2 });
    expect(outcome.blastocysts[2]).toEqual({ day: 6, grade: "5BB", count: 3 });
    expect(outcome.blastocysts[3]).toEqual({ day: 6, grade: "4BC", count: 2 });
  });
});

describe("getRetrievalOutcome", () => {
  beforeEach(cleanRetrieval);

  it("T-RET-5: returns null when no outcome recorded", () => {
    const cycle = createIvfCycle({ ...CYCLE_DATA });
    expect(getRetrievalOutcome(cycle.id)).toBeNull();
  });

  it("returns the outcome after upsert", () => {
    const cycle = createIvfCycle({ ...CYCLE_DATA });
    upsertRetrievalOutcome({ ...ALPHA_OUTCOME, cycle_id: cycle.id });

    const outcome = getRetrievalOutcome(cycle.id);
    expect(outcome).not.toBeNull();
    expect(outcome!.eggs_retrieved).toBe(9);
    expect(outcome!.discussion_points).toEqual(["FET recommended", "PGT results expected in 2 weeks"]);
  });

  it("nullable retrieval_date is preserved correctly", () => {
    const cycle = createIvfCycle({ ...CYCLE_DATA });
    upsertRetrievalOutcome({
      cycle_id: cycle.id,
      retrieval_date: null,
      eggs_retrieved: 5,
    });
    const outcome = getRetrievalOutcome(cycle.id);
    expect(outcome!.retrieval_date).toBeNull();
  });
});

describe("cascade delete", () => {
  beforeEach(cleanRetrieval);

  it("T-RET-6: deleting the cycle also removes the retrieval outcome", () => {
    const cycle = createIvfCycle({ ...CYCLE_DATA });
    upsertRetrievalOutcome({ ...ALPHA_OUTCOME, cycle_id: cycle.id });

    // Verify it exists
    expect(getRetrievalOutcome(cycle.id)).not.toBeNull();

    deleteIvfCycle(cycle.id);

    // Should be gone
    expect(getRetrievalOutcome(cycle.id)).toBeNull();
  });
});
