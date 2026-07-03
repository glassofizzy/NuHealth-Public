/**
 * Alias resolution integration tests
 *
 * Tests two things:
 * 1. lookupAlias() + BIOMARKER_ALIASES correctly map extracted lab names to canonical IDs.
 * 2. POST /api/reports correctly deduplicates within a report when two rows alias to
 *    the same canonical biomarker (e.g. "LH" + "Luteinising Hormone" → ONE test_result).
 *
 * Uses the test DB (/tmp/tide-test.db via TEST_DB_PATH env var).
 * Creates/deletes minimal lab_reports + test_results rows; leaves all seed data intact.
 */

import { describe, it, expect, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "../../app/api/reports/route";
import { lookupAlias, getDb } from "../db";
import { BIOMARKER_ALIASES } from "../biomarkerAliases";
import { v4 as uuid } from "uuid";

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * Resolve a lab-extracted name to a canonical biomarker ID using the same
 * two-step lookup the reports route uses: DB aliases first, then static map.
 */
function resolveAlias(name: string): string | undefined {
  const normalized = name.toLowerCase().trim();
  return lookupAlias(normalized) ?? BIOMARKER_ALIASES[normalized] ?? undefined;
}

/** Build a minimal POST /api/reports payload with one or more results. */
function makeReportPayload(
  reportId: string,
  results: Array<{ name: string; value?: number }>
) {
  return {
    reportId,
    reportDate: "2026-05-27",
    labName: "Test Lab",
    results: results.map(r => ({
      biomarkerName: r.name,
      categoryName: "Blood Health",
      value: r.value ?? 5.0,
      unit: "mmol/L",
    })),
  };
}

/** Make a NextRequest carrying a JSON body. */
function makeReq(body: unknown) {
  return new NextRequest("http://localhost/api/reports", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** Count test_results rows saved under a given report. */
function countResults(reportId: string): number {
  return (
    getDb()
      .prepare("SELECT COUNT(*) as n FROM test_results WHERE report_id = ?")
      .get(reportId) as { n: number }
  ).n;
}

/** Get the biomarker_id for the single result saved under reportId. */
function getBiomarkerIds(reportId: string): string[] {
  return (
    getDb()
      .prepare("SELECT biomarker_id FROM test_results WHERE report_id = ?")
      .all(reportId) as { biomarker_id: string }[]
  ).map(r => r.biomarker_id);
}

// ── Cleanup ───────────────────────────────────────────────────────────────────

const createdReports: string[] = [];

afterEach(() => {
  const db = getDb();
  for (const id of createdReports) {
    db.prepare("DELETE FROM test_results WHERE report_id = ?").run(id);
    db.prepare("DELETE FROM lab_reports WHERE id = ?").run(id);
    // Remove any UUID biomarkers that were auto-created (not in seed data)
    // identified by being referenced only in test results — safest: skip for now,
    // pending_biomarkers cleanup handles orphaned entries.
  }
  createdReports.length = 0;
});

/** Create a minimal lab_report row so POST /api/reports can UPDATE it. */
function seedReport(id: string) {
  getDb()
    .prepare("INSERT OR IGNORE INTO lab_reports (id, report_date) VALUES (?, '2026-05-27')")
    .run(id);
  createdReports.push(id);
  return id;
}

// ══════════════════════════════════════════════════════════════════════════════
// Unit-level alias resolution (no HTTP overhead)
// ══════════════════════════════════════════════════════════════════════════════

describe("resolveAlias — canonical ID lookup", () => {
  it("T-ALIAS-1: 'Luteinising Hormone' → lh", () =>
    expect(resolveAlias("Luteinising Hormone")).toBe("lh"));

  it("T-ALIAS-2: 'Estradiol' → e2", () =>
    expect(resolveAlias("Estradiol")).toBe("e2"));

  it("T-ALIAS-3: 'Neutrophils %' (with space) → neut_pct", () =>
    expect(resolveAlias("Neutrophils %")).toBe("neut_pct"));

  it("T-ALIAS-4: 'Neutrophils' (no %) → neut", () =>
    expect(resolveAlias("Neutrophils")).toBe("neut"));
});

// ══════════════════════════════════════════════════════════════════════════════
// Integration — POST /api/reports deduplication
// ══════════════════════════════════════════════════════════════════════════════

describe("POST /api/reports — per-report deduplication", () => {
  it("T-ALIAS-5: ['LH', 'Luteinising Hormone'] in same report → ONE test_result for lh", async () => {
    const reportId = seedReport(uuid());
    const res = await POST(
      makeReq(makeReportPayload(reportId, [
        { name: "LH", value: 3.2 },
        { name: "Luteinising Hormone", value: 3.5 },
      ]))
    );
    expect(res.status).toBe(200);
    const ids = getBiomarkerIds(reportId);
    expect(ids.filter(id => id === "lh")).toHaveLength(1);
    expect(countResults(reportId)).toBe(1);
  });

  it("T-ALIAS-6: ['Neutrophils', 'Neutrophils %'] → TWO test_results (neut + neut_pct)", async () => {
    const reportId = seedReport(uuid());
    const res = await POST(
      makeReq(makeReportPayload(reportId, [
        { name: "Neutrophils",   value: 4.5 },
        { name: "Neutrophils %", value: 60  },
      ]))
    );
    expect(res.status).toBe(200);
    const ids = getBiomarkerIds(reportId);
    expect(ids).toContain("neut");
    expect(ids).toContain("neut_pct");
    expect(countResults(reportId)).toBe(2);
  });

  it("T-ALIAS-7: 'Zonulin' (unknown alias) → creates a new UUID biomarker row", async () => {
    const reportId = seedReport(uuid());
    const res = await POST(
      makeReq(makeReportPayload(reportId, [{ name: "Zonulin", value: 5.4 }]))
    );
    expect(res.status).toBe(200);
    const [biomarkerId] = getBiomarkerIds(reportId);
    expect(biomarkerId).toBeDefined();
    // A canonical biomarker "Zonulin" is not in the seed data — it gets a UUID
    // Verify the UUID biomarker row exists in the DB
    const bio = getDb()
      .prepare("SELECT id, name FROM biomarkers WHERE id = ?")
      .get(biomarkerId) as { id: string; name: string } | undefined;
    expect(bio).toBeDefined();
    expect(bio!.name).toBe("Zonulin");
    // Clean up the auto-created biomarker.
    // Must delete test_results first (FK constraint — no ON DELETE CASCADE on test_results.biomarker_id).
    // afterEach also tries to delete by report_id; that becomes a no-op after this.
    getDb().prepare("DELETE FROM test_results WHERE biomarker_id = ?").run(biomarkerId);
    getDb().prepare("DELETE FROM reference_ranges WHERE biomarker_id = ?").run(biomarkerId);
    getDb().prepare("DELETE FROM pending_biomarkers WHERE biomarker_id = ?").run(biomarkerId);
    getDb().prepare("DELETE FROM biomarkers WHERE id = ?").run(biomarkerId);
  });
});
