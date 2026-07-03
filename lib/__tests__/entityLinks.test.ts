/** S4 — entity_links: integrity, dedup, and the baseline→current biomarker chip. */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getDb } from "../db";
import { assertLinkable, createLink, deleteLink, getBiomarkerChip, getEntityLinks } from "../entityLinks";
import { createTreatment } from "../treatmentDb";

function db() { return getDb(); }

function seed() {
  const d = db();
  d.prepare("INSERT OR IGNORE INTO categories (id,name) VALUES ('test_cat','Test')").run();
  d.prepare("INSERT OR IGNORE INTO biomarkers (id,category_id,name,unit) VALUES ('test_bio','test_cat','TEST Marker','x')").run();
  d.prepare("INSERT OR IGNORE INTO reference_ranges (id,biomarker_id,ref_min,ref_max,optimal_min,optimal_max,label) VALUES ('test_bio_rr','test_bio',0,100,40,60,'Default')").run();
  d.prepare("INSERT OR IGNORE INTO lab_reports (id,report_date) VALUES ('test_rep1','2025-01-01')").run();
  d.prepare("INSERT OR IGNORE INTO lab_reports (id,report_date) VALUES ('test_rep2','2026-01-01')").run();
  d.prepare("INSERT OR IGNORE INTO test_results (id,report_id,biomarker_id,value) VALUES ('test_tr1','test_rep1','test_bio',20)").run(); // below optimal → borderline
  d.prepare("INSERT OR IGNORE INTO test_results (id,report_id,biomarker_id,value) VALUES ('test_tr2','test_rep2','test_bio',50)").run(); // optimal
}
function wipe() {
  const d = db();
  d.prepare("DELETE FROM treatment_records WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
  d.prepare("DELETE FROM treatment_catalog  WHERE name  LIKE 'TEST\\_%' ESCAPE '\\'").run();
  d.prepare("DELETE FROM test_results WHERE id LIKE 'test_tr%'").run();
  d.prepare("DELETE FROM lab_reports  WHERE id LIKE 'test_rep%'").run();
  d.prepare("DELETE FROM reference_ranges WHERE id = 'test_bio_rr'").run();
  d.prepare("DELETE FROM biomarkers WHERE id = 'test_bio'").run(); // trigger purges its links
  d.prepare("DELETE FROM categories WHERE id = 'test_cat'").run();
}

describe("entityLinks", () => {
  beforeEach(seed);
  afterEach(wipe);

  it("T-EL-01: assertLinkable validates real endpoints, rejects unknown type/id", () => {
    expect(assertLinkable("biomarker", "test_bio")).toBe(true);
    expect(assertLinkable("biomarker", "does_not_exist")).toBe(false);
    expect(assertLinkable("bogus_type", "x")).toBe(false);
  });

  it("T-EL-02: createLink inserts, dedups on the UNIQUE edge, and rejects a dangling endpoint", () => {
    const tid = createTreatment({ type: "medication", name: "TEST_LinkMed" });
    const id1 = createLink({ source_type: "treatment_record", source_id: tid, target_type: "biomarker", target_id: "test_bio", relation: "monitors" });
    const id2 = createLink({ source_type: "treatment_record", source_id: tid, target_type: "biomarker", target_id: "test_bio", relation: "monitors" });
    expect(id2).toBe(id1); // idempotent
    expect(() => createLink({ source_type: "treatment_record", source_id: tid, target_type: "biomarker", target_id: "ghost", relation: "monitors" })).toThrow();
    deleteLink(id1);
    expect(db().prepare("SELECT 1 FROM entity_links WHERE id=?").get(id1)).toBeUndefined();
  });

  it("T-EL-03: getBiomarkerChip computes baseline→current + direction + status trend", () => {
    const chip = getBiomarkerChip("test_bio", "2025-06-01")!;
    expect(chip.baseline).toBe(20);
    expect(chip.current).toBe(50);
    expect(chip.direction).toBe("up");
    expect(chip.baseline_status).toBe("borderline");
    expect(chip.current_status).toBe("optimal");
    expect(chip.trend).toBe("improved");
  });

  it("T-EL-04: getEntityLinks resolves the other endpoint + attaches the biomarker chip", () => {
    const tid = createTreatment({ type: "medication", name: "TEST_LinkMed2", start_date: "2025-06-01" });
    createLink({ source_type: "treatment_record", source_id: tid, target_type: "biomarker", target_id: "test_bio", relation: "monitors" });
    const links = getEntityLinks("treatment_record", tid, "2025-06-01");
    const bl = links.find(l => l.other_id === "test_bio");
    expect(bl).toBeTruthy();
    expect(bl!.relation).toBe("monitors");
    expect(bl!.other_label).toBe("TEST Marker");
    expect(bl!.chip?.current).toBe(50);
  });

  it("T-EL-05: getBiomarkerChip on a marker with no results returns an empty (null-value) chip", () => {
    db().prepare("INSERT OR IGNORE INTO biomarkers (id,category_id,name) VALUES ('test_bio_empty','test_cat','TEST Empty')").run();
    const chip = getBiomarkerChip("test_bio_empty")!;
    expect(chip.current).toBeNull();
    expect(chip.baseline).toBeNull();
    db().prepare("DELETE FROM biomarkers WHERE id='test_bio_empty'").run();
  });
});
