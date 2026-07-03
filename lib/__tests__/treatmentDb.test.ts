/**
 * treatmentDb integration tests (S1) — catalog find-or-create, record CRUD,
 * entity_links delete-trigger cleanup, and the vaccines read-only adapter.
 * Uses the shared migrated test DB; each test cleans up its own TEST_ rows.
 */

import { describe, it, expect, afterEach } from "vitest";
import { getDb } from "../db";
import {
  createTreatment, getTreatment, getTreatments,
  updateTreatmentRecord, deleteTreatmentRecord, getActiveInterventions,
} from "../treatmentDb";

function db() { return getDb(); }

function wipe() {
  db().prepare("DELETE FROM treatment_records WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
  db().prepare("DELETE FROM treatment_catalog  WHERE name  LIKE 'TEST\\_%' ESCAPE '\\'").run();
}

describe("treatmentDb — createTreatment + catalog find-or-create", () => {
  afterEach(wipe);

  it("T-TDB-01: creates one catalog entry + record, reuses the catalog on a case-insensitive re-add", () => {
    const id1 = createTreatment({ type: "medication", name: "TEST_Atorvastatin", class: "statin", dose: "20mg", schedule: "daily", start_date: "2026-01-15" });
    const id2 = createTreatment({ type: "medication", name: "test_atorvastatin", dose: "40mg" });

    const cats = db().prepare("SELECT id, class FROM treatment_catalog WHERE lower(name) = 'test_atorvastatin'").all() as { id: string; class: string | null }[];
    expect(cats).toHaveLength(1);
    expect(cats[0].class).toBe("statin");

    const v1 = getTreatment(id1)!;
    const v2 = getTreatment(id2)!;
    expect(v1.catalog_id).toBe(cats[0].id);
    expect(v2.catalog_id).toBe(cats[0].id);
  });

  it("T-TDB-02: getTreatment hydrates class + catalog_name + JSON fields and defaults status/label", () => {
    const id = createTreatment({ type: "supplement", name: "TEST_VitD", class: "vitamin", dose: "2000 IU" });
    const v = getTreatment(id)!;
    expect(v.class).toBe("vitamin");
    expect(v.catalog_name).toBe("TEST_VitD");
    expect(v.label).toBe("TEST_VitD");
    expect(v.status).toBe("active");
    expect(Array.isArray(v.reported_side_effects)).toBe(true);
    expect(typeof v.attributes).toBe("object");
  });

  it("T-TDB-03: getTreatments includes newly created records", () => {
    const id = createTreatment({ type: "procedure", name: "TEST_Hysteroscopy" });
    const all = getTreatments();
    expect(all.find(t => t.id === id)).toBeTruthy();
  });
});

describe("treatmentDb — update + delete", () => {
  afterEach(wipe);

  it("T-TDB-04: updateTreatmentRecord patches only the given fields", () => {
    const id = createTreatment({ type: "medication", name: "TEST_Med", dose: "10mg" });
    updateTreatmentRecord(id, { status: "completed", end_date: "2026-06-01", dose: "5mg" });
    const v = getTreatment(id)!;
    expect(v.status).toBe("completed");
    expect(v.end_date).toBe("2026-06-01");
    expect(v.dose).toBe("5mg");
    expect(v.label).toBe("TEST_Med");
  });

  it("T-TDB-05: deleteTreatmentRecord removes the record and the delete-trigger purges its entity_links", () => {
    const id = createTreatment({ type: "medication", name: "TEST_Linked" });
    const bid = (db().prepare("SELECT id FROM biomarkers LIMIT 1").get() as { id: string }).id;
    db().prepare("INSERT INTO entity_links (id,source_type,source_id,target_type,target_id,relation) VALUES (?,?,?,?,?,?)")
      .run("tlink_test_s1", "treatment_record", id, "biomarker", bid, "monitors");

    deleteTreatmentRecord(id);
    expect(getTreatment(id)).toBeNull();
    expect(db().prepare("SELECT id FROM entity_links WHERE id = 'tlink_test_s1'").get()).toBeUndefined();
  });
});

describe("treatmentDb — getActiveInterventions (C2/C5)", () => {
  afterEach(wipe);

  it("T-TDB-INT-1: maps treatment types → legacy kinds; drops vaccine + physio", () => {
    createTreatment({ type: "medication", name: "TEST_Med", dose: "10mg" });
    createTreatment({ type: "injection", name: "TEST_Inj" });
    createTreatment({ type: "supplement", name: "TEST_Supp" });
    createTreatment({ type: "procedure", name: "TEST_Proc" });
    createTreatment({ type: "physio", name: "TEST_Physio" });
    createTreatment({ type: "vaccine", name: "TEST_Vax" });

    const byLabel = new Map(getActiveInterventions().map(i => [i.label, i.kind]));
    expect(byLabel.get("TEST_Med")).toBe("medication");
    expect(byLabel.get("TEST_Inj")).toBe("medication");   // injection → medication
    expect(byLabel.get("TEST_Supp")).toBe("supplement");
    expect(byLabel.get("TEST_Proc")).toBe("surgery");     // procedure → surgery
    expect(byLabel.has("TEST_Physio")).toBe(false);       // physio dropped
    expect(byLabel.has("TEST_Vax")).toBe(false);          // vaccine → own engine
  });

  it("T-TDB-INT-2: a migration-backfilled record (tr_le_ + source_life_event) surfaces exactly once (C5)", () => {
    createTreatment({ type: "medication", name: "TEST_Mirrored" });
    db().prepare("UPDATE treatment_records SET attributes = json_set(attributes,'$.source_life_event','le_gone') WHERE label = 'TEST_Mirrored'").run();
    const mirrored = getActiveInterventions().filter(i => i.label === "TEST_Mirrored");
    expect(mirrored).toHaveLength(1);
    expect(mirrored[0].source).toBe("treatment");
  });
});
