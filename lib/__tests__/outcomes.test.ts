/** S8 — outcome tracking: live baseline→current + % change, retest/empty state,
 *  auto-recorded immutable snapshots (sync), and delete-trigger purge.
 *  Uses isolated `oc_` fixture ids so per-reading snapshots stay deterministic. */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getDb } from "../db";
import { createTreatment, deleteTreatmentRecord } from "../treatmentDb";
import { createLink } from "../entityLinks";
import { getOutcomesForTreatment, syncOutcomeSnapshots, getRecordedOutcomes } from "../outcomes";

function db() { return getDb(); }

function seed() {
  const d = db();
  d.prepare("INSERT OR IGNORE INTO categories (id,name) VALUES ('oc_cat','OC Test')").run();
  d.prepare("INSERT OR IGNORE INTO biomarkers (id,category_id,name,unit) VALUES ('oc_bio','oc_cat','OC Marker','x')").run();
  d.prepare("INSERT OR IGNORE INTO reference_ranges (id,biomarker_id,ref_min,ref_max,optimal_min,optimal_max,label) VALUES ('oc_rr','oc_bio',0,100,40,60,'Default')").run();
  d.prepare("INSERT OR IGNORE INTO lab_reports (id,report_date) VALUES ('oc_rep1','2025-01-01')").run();
  d.prepare("INSERT OR IGNORE INTO lab_reports (id,report_date) VALUES ('oc_rep2','2026-01-01')").run();
  d.prepare("INSERT OR IGNORE INTO test_results (id,report_id,biomarker_id,value) VALUES ('oc_tr1','oc_rep1','oc_bio',20)").run(); // borderline
  d.prepare("INSERT OR IGNORE INTO test_results (id,report_id,biomarker_id,value) VALUES ('oc_tr2','oc_rep2','oc_bio',50)").run(); // optimal
}
function wipe() {
  const d = db();
  d.prepare("DELETE FROM outcome_observations WHERE biomarker_id='oc_bio'").run();
  d.prepare("DELETE FROM treatment_records WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
  d.prepare("DELETE FROM test_results WHERE id LIKE 'oc_tr%'").run();
  d.prepare("DELETE FROM lab_reports  WHERE id LIKE 'oc_rep%'").run();
  d.prepare("DELETE FROM reference_ranges WHERE id = 'oc_rr'").run();
  d.prepare("DELETE FROM biomarkers WHERE id = 'oc_bio'").run();
  d.prepare("DELETE FROM categories WHERE id = 'oc_cat'").run();
}

function linkedTreatment(start: string): string {
  const tid = createTreatment({ type: "medication", name: "TEST_OutcomeMed", start_date: start });
  createLink({ source_type: "treatment_record", source_id: tid, target_type: "biomarker", target_id: "oc_bio", relation: "monitors" });
  return tid;
}

describe("outcomes (S8)", () => {
  beforeEach(seed);
  afterEach(wipe);

  it("T-OC-01: getOutcomesForTreatment computes baseline→current, % change, trend, retest", () => {
    const tid = linkedTreatment("2025-06-01");
    const o = getOutcomesForTreatment(tid, "2025-06-01").find(x => x.biomarker_id === "oc_bio")!;
    expect(o.baseline_value).toBe(20);
    expect(o.current_value).toBe(50);
    expect(o.pct_change).toBeCloseTo(150);          // (50-20)/20
    expect(o.direction).toBe("up");
    expect(o.trend).toBe("improved");
    expect(o.baseline_status).toBe("borderline");
    expect(o.current_status).toBe("optimal");
    expect(o.has_reading_since_start).toBe(true);
    expect(o.freshness).not.toBeNull();
    expect(o.readings.length).toBe(2);
  });

  it("T-OC-02: syncOutcomeSnapshots auto-appends a snapshot per post-start reading, idempotently", () => {
    const tid = linkedTreatment("2025-06-01");
    syncOutcomeSnapshots(tid, "2025-06-01");
    let recs = getRecordedOutcomes(tid);
    expect(recs).toHaveLength(1);              // one post-start reading (2026-01-01)
    expect(recs[0].baseline_value).toBe(20);   // baseline pinned at/before start
    expect(recs[0].current_value).toBe(50);
    expect(recs[0].current_date).toBe("2026-01-01");
    expect(recs[0].pct_change).toBeCloseTo(150);
    expect(recs[0].name).toBe("OC Marker");
    syncOutcomeSnapshots(tid, "2025-06-01");   // re-run = no duplicate
    recs = getRecordedOutcomes(tid);
    expect(recs).toHaveLength(1);
  });

  it("T-OC-03: deleting the treatment purges its recorded outcomes (trigger)", () => {
    const tid = linkedTreatment("2025-06-01");
    syncOutcomeSnapshots(tid, "2025-06-01");
    expect(getRecordedOutcomes(tid)).toHaveLength(1);
    deleteTreatmentRecord(tid);
    expect(getRecordedOutcomes(tid)).toHaveLength(0);
  });

  it("T-OC-04: empty state — treatment started after the latest reading: no reading since start + no snapshot", () => {
    const tid = linkedTreatment("2026-06-01");
    const o = getOutcomesForTreatment(tid, "2026-06-01").find(x => x.biomarker_id === "oc_bio")!;
    expect(o.has_reading_since_start).toBe(false);
    syncOutcomeSnapshots(tid, "2026-06-01");
    expect(getRecordedOutcomes(tid)).toHaveLength(0);  // no post-start reading → nothing recorded
  });
});
