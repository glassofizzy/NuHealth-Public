/**
 * Workstream A/F — interactionFlagsService composes the treatment_records +
 * health_chapters spine + catalog into the engine. Verifies the loader wiring:
 * catalog flags load, allergy avoid_flags load, the flag attaches to BOTH
 * endpoints, inactive treatments are excluded, and DDI fires from catalog data.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { computeEntityFlags, flagsForEntity } from "../interactionFlagsService";

function reset() {
  const db = getDb();
  for (const t of ["treatment_records", "treatment_catalog", "health_chapters", "allergy_ext",
    "entity_links", "test_results", "lab_reports", "user_profile", "health_symptoms"]) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch { /* ignore */ }
  }
}

function addCatalog(opts: { name: string; type?: string; klass?: string | null; flags?: string[]; interactions?: string[] }): string {
  const id = uuid();
  getDb().prepare(
    "INSERT INTO treatment_catalog (id, type, name, class, flags, default_interactions) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, opts.type ?? "medication", opts.name, opts.klass ?? null, JSON.stringify(opts.flags ?? []), JSON.stringify(opts.interactions ?? []));
  return id;
}

function addTreatment(opts: { label: string; catalogId?: string | null; type?: string; status?: string; endDate?: string | null }): string {
  const id = uuid();
  getDb().prepare(
    "INSERT INTO treatment_records (id, catalog_id, type, label, status, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, opts.catalogId ?? null, opts.type ?? "medication", opts.label, opts.status ?? "active", "2026-01-01", opts.endDate ?? null);
  return id;
}

function addAllergy(label: string, allergen: string, avoidFlags: string[]): string {
  const id = uuid();
  getDb().prepare("INSERT INTO health_chapters (id, domain, label, status) VALUES (?, 'allergy', ?, 'active')").run(id, label);
  getDb().prepare("INSERT INTO allergy_ext (health_chapter_id, allergen, avoid_flags) VALUES (?, ?, ?)").run(id, allergen, JSON.stringify(avoidFlags));
  return id;
}

beforeEach(reset);

describe("interactionFlagsService — spine loader", () => {
  it("flags an allergy↔treatment edge and attaches it to BOTH endpoints", () => {
    const cat = addCatalog({ name: "Amoxicillin", klass: "penicillin", flags: ["penicillin"] });
    const txId = addTreatment({ label: "Amoxicillin", catalogId: cat });
    const chId = addAllergy("Penicillin allergy", "Penicillin", ["penicillin"]);

    const flags = computeEntityFlags();
    const onTx = flagsForEntity(flags, "treatment_record", txId);
    const onCh = flagsForEntity(flags, "health_chapter", chId);

    expect(onTx).toHaveLength(1);
    expect(onTx[0].severity).toBe("contra");
    // Same edge surfaces on the chapter too (bidirectional).
    expect(onCh).toHaveLength(1);
    expect(onCh[0].id).toBe(onTx[0].id);
  });

  it("excludes an inactive (completed) treatment", () => {
    const cat = addCatalog({ name: "Amoxicillin", flags: ["penicillin"] });
    addTreatment({ label: "Amoxicillin", catalogId: cat, status: "completed" });
    addAllergy("Penicillin allergy", "Penicillin", ["penicillin"]);
    expect(computeEntityFlags()).toHaveLength(0);
  });

  it("fires a DDI warning from catalog default_interactions", () => {
    const c1 = addCatalog({ name: "Warfarin", klass: "anticoagulant", interactions: ["antiplatelet"] });
    const c2 = addCatalog({ name: "Aspirin", klass: "antiplatelet" });
    const a = addTreatment({ label: "Warfarin", catalogId: c1 });
    const b = addTreatment({ label: "Aspirin", catalogId: c2 });

    const flags = computeEntityFlags();
    const ddi = flags.find(f => f.source === "ddi");
    expect(ddi).toBeDefined();
    expect(ddi!.severity).toBe("warning");
    expect(flagsForEntity(flags, "treatment_record", a)).toHaveLength(1);
    expect(flagsForEntity(flags, "treatment_record", b)).toHaveLength(1);
  });
});
