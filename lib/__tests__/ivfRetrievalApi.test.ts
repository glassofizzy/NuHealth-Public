/**
 * API route integration tests — /api/ivf/cycles/[id]/retrieval
 *
 * Tests the GET / POST / PATCH route handlers directly (no HTTP server needed).
 * All data writes go to TEST_DB_PATH (/tmp/tide-test.db), never to production.
 *
 * Production DB is at data/biomarkers.db. Tests are isolated by:
 *   1. TEST_DB_PATH env var (set in vitest.config.ts)
 *   2. beforeEach cleanup that truncates all IVF tables in the test DB
 */

import { describe, it, expect, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST, PATCH } from "../../app/api/ivf/cycles/[id]/retrieval/route";
import { createIvfCycle, getDb } from "../db";

// ── Test DB isolation helpers ─────────────────────────────────────────────────

/**
 * Clean only IVF tables in the TEST DB.
 * Production data/biomarkers.db is unaffected — the DB connection
 * uses TEST_DB_PATH (/tmp/tide-test.db) when that env var is set.
 */
function cleanApiTestData() {
  const db = getDb();
  db.prepare("DELETE FROM ivf_retrieval_outcomes").run();
  db.prepare("DELETE FROM stim_cycle_days").run();
  db.prepare("DELETE FROM ivf_cycles").run();
  db.prepare("DELETE FROM lab_reports WHERE id LIKE 'ivf-stim-%'").run();
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Build a mock NextRequest with JSON body. */
function makeRequest(method: string, body?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ivf/cycles/test/retrieval", {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: { "Content-Type": "application/json" },
  });
}

/** Build a mock params object as Next.js App Router provides. */
function makeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

// ── Test fixtures (test-only, not production data) ────────────────────────────

const TEST_OUTCOME_INPUT = {
  retrieval_date: "2026-06-01",
  eggs_retrieved: 10,
  eggs_mature: 8,
  eggs_fertilized: 7,
  blastocysts: [
    { day: 5, grade: "6AA", count: 2 },
    { day: 6, grade: "5BB", count: 1 },
  ],
  pgt_a_done: 0,
  euploid_count: null,
  outcome_notes: "API test outcome",
  discussion_points: ["Consult re: FET"],
  status: "completed" as const,
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /api/ivf/cycles/[id]/retrieval", () => {
  beforeEach(cleanApiTestData);

  it("T-API-1: returns { outcome: null } when no outcome exists", async () => {
    const cycle = createIvfCycle({ name: "API Test Cycle", start_date: "2026-06-01", status: "completed" });
    const res = await GET(makeRequest("GET"), makeParams(cycle.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.outcome).toBeNull();
  });

  it("T-API-2: returns { outcome } after POST creates one", async () => {
    const cycle = createIvfCycle({ name: "API Test Cycle", start_date: "2026-06-01", status: "completed" });
    await POST(makeRequest("POST", { ...TEST_OUTCOME_INPUT }), makeParams(cycle.id));

    const res = await GET(makeRequest("GET"), makeParams(cycle.id));
    const body = await res.json();
    expect(body.outcome).not.toBeNull();
    expect(body.outcome.eggs_retrieved).toBe(10);
  });
});

describe("POST /api/ivf/cycles/[id]/retrieval", () => {
  beforeEach(cleanApiTestData);

  it("T-API-3: creates outcome and returns 201 with { outcome }", async () => {
    const cycle = createIvfCycle({ name: "API Test Cycle", start_date: "2026-06-01", status: "completed" });
    const res = await POST(
      makeRequest("POST", { ...TEST_OUTCOME_INPUT }),
      makeParams(cycle.id),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.outcome.eggs_retrieved).toBe(10);
    expect(body.outcome.eggs_mature).toBe(8);
    expect(body.outcome.blastocysts).toHaveLength(2);
    expect(body.outcome.status).toBe("completed");
  });

  it("T-API-4: nullable retrieval_date is preserved", async () => {
    const cycle = createIvfCycle({ name: "API Test Cycle", start_date: "2026-06-01", status: "completed" });
    const res = await POST(
      makeRequest("POST", { eggs_retrieved: 5, retrieval_date: null }),
      makeParams(cycle.id),
    );
    const body = await res.json();
    expect(body.outcome.retrieval_date).toBeNull();
  });

  it("T-API-5: upsert semantics — second POST updates the record", async () => {
    const cycle = createIvfCycle({ name: "API Test Cycle", start_date: "2026-06-01", status: "completed" });
    await POST(makeRequest("POST", { eggs_retrieved: 5 }), makeParams(cycle.id));
    await POST(makeRequest("POST", { eggs_retrieved: 12 }), makeParams(cycle.id));

    const getRes = await GET(makeRequest("GET"), makeParams(cycle.id));
    const body = await getRes.json();
    expect(body.outcome.eggs_retrieved).toBe(12);

    // Only one record in DB
    const db = getDb();
    const count = (db.prepare("SELECT COUNT(*) as n FROM ivf_retrieval_outcomes WHERE cycle_id = ?")
      .get(cycle.id) as { n: number }).n;
    expect(count).toBe(1);
  });
});

describe("PATCH /api/ivf/cycles/[id]/retrieval", () => {
  beforeEach(cleanApiTestData);

  it("T-API-6: PATCH updates existing outcome", async () => {
    const cycle = createIvfCycle({ name: "API Test Cycle", start_date: "2026-06-01", status: "completed" });
    await POST(makeRequest("POST", { ...TEST_OUTCOME_INPUT }), makeParams(cycle.id));

    const patchRes = await PATCH(
      makeRequest("PATCH", { eggs_fertilized: 9, outcome_notes: "Updated via PATCH" }),
      makeParams(cycle.id),
    );
    expect(patchRes.status).toBe(200);
    const body = await patchRes.json();
    expect(body.outcome.eggs_fertilized).toBe(9);
    expect(body.outcome.outcome_notes).toBe("Updated via PATCH");
  });
});
