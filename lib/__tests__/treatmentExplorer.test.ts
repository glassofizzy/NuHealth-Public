/**
 * Treatment Explorer — deterministic pass, catalog sharing, exclusion
 * invariants, report coercion, and the exploration lifecycle.
 *
 * The LLM stages are NOT exercised here (clinician-review gate covers report
 * quality on live output); these tests prove the plumbing: synthetic-treatment
 * injection into the interaction engine, find-or-create catalog reuse,
 * structural exclusion from treatment queries, coercer clamps, and the
 * run_status / status state machines.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { computeEntityFlags, flagsForEntity } from "../interactionFlagsService";
import { findOrCreateCatalogEntry, createTreatment, getActiveInterventions, mergeRecordAttributes, getTreatment } from "../treatmentDb";
import {
  EXPLORER_SELF_ID, buildSyntheticTreatment, runDeterministicExploration,
  insertExploration, updateExploration, setExplorationStatus, markExplorationConverted,
  deleteExploration, listExplorations, getExploration, parseReportJson,
} from "../treatmentExplorer";
import { coerceExplorerReport, type ProposedTreatment } from "../treatmentExplorerTypes";

function reset() {
  const db = getDb();
  for (const t of ["treatment_explorations", "treatment_records", "treatment_catalog",
    "health_chapters", "allergy_ext", "entity_links",
    "supplement_library", "test_results", "lab_reports", "user_profile", "health_symptoms"]) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch { /* ignore */ }
  }
  // Keep the migration-47 seeded rules (seed_*) — the shared sequential test DB
  // never re-migrates, and conflictDetection/interactionRulesMigration rely on them.
  try { db.prepare("DELETE FROM interaction_rules WHERE id NOT LIKE 'seed_%'").run(); } catch { /* ignore */ }
}

function addCatalog(opts: { name: string; type?: string; klass?: string | null; flags?: string[]; interactions?: string[]; contra?: string[]; libraryId?: string | null }): string {
  const id = uuid();
  getDb().prepare(
    "INSERT INTO treatment_catalog (id, type, name, class, flags, default_interactions, default_contraindications, library_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, opts.type ?? "medication", opts.name, opts.klass ?? null,
    JSON.stringify(opts.flags ?? []), JSON.stringify(opts.interactions ?? []),
    JSON.stringify(opts.contra ?? []), opts.libraryId ?? null);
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

function addCondition(label: string): string {
  const id = uuid();
  getDb().prepare("INSERT INTO health_chapters (id, domain, label, status) VALUES (?, 'condition', ?, 'active')").run(id, label);
  return id;
}

function addRule(opts: { scopeType: string; scopeValue: string; trigger: string; severity?: string; description?: string }): void {
  getDb().prepare(
    "INSERT INTO interaction_rules (id, scope_type, scope_value, trigger_pattern, severity, description, requires_active, reviewed) VALUES (?, ?, ?, ?, ?, ?, 1, 1)",
  ).run(uuid(), opts.scopeType, opts.scopeValue, opts.trigger, opts.severity ?? "warning", opts.description ?? "test rule");
}

function addLibrary(opts: {
  compound: string; ulMg?: number | null; reviewed?: number;
  guidelines?: unknown[]; synergies?: unknown[]; antagonists?: unknown[]; contraindications?: unknown[];
}): string {
  const id = `supl_${uuid().replace(/-/g, "").slice(0, 12)}`;
  getDb().prepare(
    "INSERT INTO supplement_library (id, compound, ul_mg, enrichment_reviewed, dosing_guidelines, synergies, antagonists, contraindications) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, opts.compound, opts.ulMg ?? null, opts.reviewed ?? 0,
    JSON.stringify(opts.guidelines ?? []), JSON.stringify(opts.synergies ?? []),
    JSON.stringify(opts.antagonists ?? []), JSON.stringify(opts.contraindications ?? []));
  return id;
}

const baselineGuideline = (min: number, max: number, ul: number | null = null) => ({
  label: null, kind: "maintenance", evidence: "strong", conditions: [],
  dose_min: min, dose_max: max, dose_per_kg: null, unit: "mg", ul,
  protocol_phase: null, protocol_note: null, rationale: null,
});

beforeEach(reset);

// ── Deterministic pass ────────────────────────────────────────────────────────

describe("treatmentExplorer — deterministic pass", () => {
  it("flags a proposed treatment against a logged allergy (contra on exploration:proposed)", () => {
    addCatalog({ name: "Amoxicillin", klass: "penicillin", flags: ["penicillin"] });
    addAllergy("Penicillin allergy", "Penicillin", ["penicillin"]);

    const catalogId = findOrCreateCatalogEntry("medication", "Amoxicillin");
    const det = runDeterministicExploration({ type: "medication", name: "Amoxicillin" }, catalogId);

    expect(det.catalogMatched).toBe(true);
    expect(det.flags).toHaveLength(1);
    expect(det.flags[0].severity).toBe("contra");
    const selfEnd = det.flags[0].a.id === EXPLORER_SELF_ID ? det.flags[0].a : det.flags[0].b;
    expect(selfEnd.id).toBe(EXPLORER_SELF_ID);
    // No treatment record was created anywhere in the check.
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM treatment_records").get()).toEqual({ n: 0 });
  });

  it("find-or-create reuses an existing catalog entry case-insensitively, creates otherwise", () => {
    const existing = addCatalog({ name: "Amoxicillin" });
    expect(findOrCreateCatalogEntry("medication", "amoxicillin")).toBe(existing);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM treatment_catalog").get()).toEqual({ n: 1 });

    const created = findOrCreateCatalogEntry("supplement", "Berberine", "alkaloid");
    expect(created).not.toBe(existing);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM treatment_catalog").get()).toEqual({ n: 2 });
  });

  it("an unmatched name still matches class-scoped rules via inferTreatmentClass", () => {
    // "Spatone" has no catalog entry and no explicit class — the iron inference
    // lets the class-scoped rule fire against the hemochromatosis chapter.
    addCondition("Hemochromatosis");
    addRule({ scopeType: "treatment_class", scopeValue: "iron", trigger: "hemochromatosis", severity: "warning" });

    const det = runDeterministicExploration({ type: "supplement", name: "Spatone" }, null);
    expect(det.catalogMatched).toBe(false);
    expect(det.flags.some(f => f.severity === "warning")).toBe(true);
  });

  it("DDI fires between the proposed treatment's interactions and an active treatment", () => {
    const warfarinCat = addCatalog({ name: "Warfarin", klass: "anticoagulant" });
    addTreatment({ label: "Warfarin", catalogId: warfarinCat });
    const propCat = addCatalog({ name: "Aspirin", klass: "antiplatelet", interactions: ["anticoagulant"] });

    const det = runDeterministicExploration({ type: "medication", name: "Aspirin" }, propCat);
    const ddi = det.flags.find(f => f.source === "ddi");
    expect(ddi).toBeDefined();
    expect(ddi!.severity).toBe("warning");
  });

  it("inactive (completed) treatments don't flag against the proposal", () => {
    const warfarinCat = addCatalog({ name: "Warfarin", klass: "anticoagulant" });
    addTreatment({ label: "Warfarin", catalogId: warfarinCat, status: "completed" });
    const propCat = addCatalog({ name: "Aspirin", klass: "antiplatelet", interactions: ["anticoagulant"] });

    const det = runDeterministicExploration({ type: "medication", name: "Aspirin" }, propCat);
    expect(det.flags.find(f => f.source === "ddi")).toBeUndefined();
  });

  it("supplement dose above UL → warning dosage alert; library data flows with preliminary labeling", () => {
    const libId = addLibrary({
      compound: "Magnesium", ulMg: 350, reviewed: 0,
      guidelines: [baselineGuideline(300, 400)],
      synergies: [{ compound: "Vitamin B6", benefit: "cofactor" }],
      antagonists: [{ compound: "Calcium", effect: "competes for absorption" }],
      contraindications: [{ condition: "Chronic kidney disease", note: "clearance reduced", severity: "warning" }],
    });
    const catId = addCatalog({ name: "Magnesium Glycinate", type: "supplement", libraryId: libId });
    addTreatment({ label: "Calcium Citrate", type: "supplement" });

    const det = runDeterministicExploration({ type: "supplement", name: "Magnesium Glycinate", dose: "500 mg" }, catId);

    expect(det.dosageAlert?.level).toBe("warning");
    expect(det.libraryProfile?.kind).toBe("supplement");
    expect(det.libraryProfile?.preliminary).toBe(true);           // reviewed=0 → labeled, not hidden
    expect(det.libraryProfile?.ul_mg).toBe(350);
    expect(det.helpsWith).toEqual([{ compound: "Vitamin B6", note: "cofactor", activeMatch: null }]);
    expect(det.competesWith).toEqual([{ compound: "Calcium", note: "competes for absorption", activeMatch: "Calcium Citrate" }]);
    expect(det.contraindications).toEqual([{ condition: "Chronic kidney disease", note: "clearance reduced", severity: "warning", preliminary: true }]);
  });

  it("stale biomarker (18-month-old lipid) produces a staleness note; fresh does not", () => {
    const db = getDb();
    db.prepare("INSERT INTO lab_reports (id, report_date) VALUES ('rep_old', '2025-01-05')").run();
    db.prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, 'rep_old', 'ldl', 3.4)").run(uuid());
    db.prepare("INSERT INTO lab_reports (id, report_date) VALUES ('rep_new', '2026-07-01')").run();
    db.prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, 'rep_new', 'crp', 1.1)").run(uuid());

    const det = runDeterministicExploration({ type: "medication", name: "Anything" }, null);
    const ldl = det.staleness.find(sn => sn.biomarkerId === "ldl");
    expect(ldl).toBeDefined();
    expect(ldl!.note).toMatch(/old — guidance may be affected/);
    expect(det.staleness.find(sn => sn.biomarkerId === "crp")).toBeUndefined();
  });
});

// ── Exclusion invariants ──────────────────────────────────────────────────────

describe("treatmentExplorer — structural exclusion", () => {
  it("an exploration never enters treatment queries or another check's context", () => {
    // A candidate that WOULD contra against the allergy if it were a treatment.
    addCatalog({ name: "Amoxicillin", flags: ["penicillin"] });
    addAllergy("Penicillin allergy", "Penicillin", ["penicillin"]);
    const catalogId = findOrCreateCatalogEntry("medication", "Amoxicillin");
    insertExploration({ type: "medication", name: "Amoxicillin" }, catalogId);

    expect(computeEntityFlags()).toHaveLength(0);          // no flags without the synthetic injection
    expect(getActiveInterventions()).toHaveLength(0);      // not an intervention
    // Another candidate's check doesn't see the stored exploration either:
    const det = runDeterministicExploration({ type: "supplement", name: "Vitamin C" }, null);
    expect(det.flags).toHaveLength(0);
  });

  it("computeEntityFlags without opts is unchanged by the seam (regression)", () => {
    const cat = addCatalog({ name: "Amoxicillin", flags: ["penicillin"] });
    addTreatment({ label: "Amoxicillin", catalogId: cat });
    addAllergy("Penicillin allergy", "Penicillin", ["penicillin"]);
    expect(computeEntityFlags()).toEqual(computeEntityFlags(undefined, undefined, {}));
    expect(computeEntityFlags()).toHaveLength(1);
  });
});

// ── Report coercion ───────────────────────────────────────────────────────────

const SRC = { title: "Magnesium — Fact Sheet", publisher: "NIH ODS", url: "https://ods.od.nih.gov/factsheets/Magnesium-HealthProfessional/" };

function validReport(): Record<string, unknown> {
  return {
    summary: "Watch renal function and separate from calcium; discuss with your doctor.",
    watchOuts: [{ title: "Kidney clearance", detail: "Your eGFR is borderline; magnesium clears renally.", severity: "warning", confidence: "high", sources: [SRC], relatesTo: [{ type: "biomarker", id: "egfr", label: "eGFR" }] }],
    recommendedDose: { protocol: "Commonly used maintenance protocol", dose_range: "300–400 mg/day", source: "NIH ODS Magnesium Fact Sheet", confidence: "high" },
    biomarkersToWatch: [
      { biomarkerId: "ldl", name: "LDL", currentValue: "3.4 mmol/L", currentStatus: "borderline", why: "baseline before starting", when: "baseline", sources: [] },
      { biomarkerId: "untested:magnesium_rbc", name: "RBC Magnesium", currentValue: null, currentStatus: null, why: "never tested", when: "baseline", sources: [] },
      { biomarkerId: "not_a_real_marker", name: "Fake", currentValue: "1", currentStatus: null, why: "should drop", when: "baseline", sources: [] },
    ],
    symptomWatchList: [{ symptom: "diarrhea", why: "osmotic effect at higher doses", urgency: "made_up_urgency" }],
    interactionsWithCurrent: [
      { with: "Calcium Citrate", note: "Competes for intestinal absorption — separate by 2h.", severity: "caution", confidence: "high", sources: [SRC] },
      { with: "Ungrounded claim", note: "no source", severity: "warning", confidence: "high", sources: [{ title: "x", publisher: "y", url: "not-a-url" }] },
    ],
    alternatives: [{ name: "Dietary magnesium", type: "lifestyle", why: "food-first option to raise intake", evidence: "consensus", sources: [SRC] }],
    questionsForDoctor: ["Should I baseline RBC magnesium first?"],
  };
}

describe("coerceExplorerReport", () => {
  const opts = { validBiomarkerIds: new Set(["ldl", "egfr"]), hasIndication: true };

  it("round-trips a valid report", () => {
    const r = coerceExplorerReport(validReport(), opts)!;
    expect(r.summary).toMatch(/discuss with your doctor/i);
    expect(r.watchOuts).toHaveLength(1);
    expect(r.recommendedDose?.dose_range).toBe("300–400 mg/day");
    expect(r.alternatives).toHaveLength(1);
    expect(r.questionsForDoctor).toHaveLength(1);
  });

  it("drops unknown biomarker ids but keeps untested: entries", () => {
    const r = coerceExplorerReport(validReport(), opts)!;
    expect(r.biomarkersToWatch.map(b => b.biomarkerId)).toEqual(["ldl", "untested:magnesium_rbc"]);
  });

  it("drops ungrounded substantive items (missing/invalid source URL)", () => {
    const r = coerceExplorerReport(validReport(), opts)!;
    expect(r.interactionsWithCurrent).toHaveLength(1);     // the invalid-URL item dropped
    const noSources = validReport();
    (noSources.watchOuts as Record<string, unknown>[])[0].sources = [];
    expect(coerceExplorerReport(noSources, opts)!.watchOuts).toHaveLength(0);
  });

  it("clamps enums to safe fallbacks", () => {
    const r = coerceExplorerReport(validReport(), opts)!;
    expect(r.symptomWatchList[0].urgency).toBe("routine"); // made-up urgency → routine, never urgent
  });

  it("forces alternatives empty without an indication", () => {
    const r = coerceExplorerReport(validReport(), { ...opts, hasIndication: false })!;
    expect(r.alternatives).toEqual([]);
  });

  it("drops recommendedDose below high confidence or without a source", () => {
    const lowConf = validReport();
    (lowConf.recommendedDose as Record<string, unknown>).confidence = "moderate";
    expect(coerceExplorerReport(lowConf, opts)!.recommendedDose).toBeNull();

    const noSource = validReport();
    (noSource.recommendedDose as Record<string, unknown>).source = "";
    expect(coerceExplorerReport(noSource, opts)!.recommendedDose).toBeNull();
  });

  it("returns null on garbage or a missing summary", () => {
    expect(coerceExplorerReport(null, opts)).toBeNull();
    expect(coerceExplorerReport("nope", opts)).toBeNull();
    expect(coerceExplorerReport({ watchOuts: [] }, opts)).toBeNull();
  });

  it("parseReportJson preserves https:// source URLs (shared parseLLMJson mangles them)", () => {
    // Regression: the shared parseLLMJson strips //-comments, which truncates
    // every https:// URL mid-string — the explorer uses its own strict parser.
    const raw = "```json\n" + JSON.stringify(validReport()) + "\n```";
    const r = coerceExplorerReport(parseReportJson(raw), opts)!;
    expect(r).not.toBeNull();
    expect(r.watchOuts[0].sources[0].url).toMatch(/^https:\/\/ods\.od\.nih\.gov\//);
  });
});

// ── Lifecycle ─────────────────────────────────────────────────────────────────

describe("treatmentExplorer — lifecycle", () => {
  const proposed: ProposedTreatment = { type: "supplement", name: "Berberine", dose: "500 mg", indication: "glucose support" };

  it("insert → running; result update → complete; rerun resets without new rows", () => {
    const id = insertExploration(proposed, null);
    let row = getExploration(id)!;
    expect(row.status).toBe("explored");
    expect(row.run_status).toBe("running");
    expect(row.proposed.name).toBe("Berberine");

    updateExploration(id, { narrative_error: null, run_status: "complete", generation_id: "gen1" });
    row = getExploration(id)!;
    expect(row.run_status).toBe("complete");
    expect(row.generation_id).toBe("gen1");

    // Retry path: back to running with a fresh generation; still one row.
    updateExploration(id, { run_status: "running", narrative_error: null, generation_id: "gen2" });
    expect(getExploration(id)!.generation_id).toBe("gen2");
    expect(listExplorations()).toHaveLength(1);
  });

  it("error state carries a classified narrative_error", () => {
    const id = insertExploration(proposed, null);
    updateExploration(id, { run_status: "error", narrative_error: "gemini_auth" });
    const row = getExploration(id)!;
    expect(row.run_status).toBe("error");
    expect(row.narrative_error).toBe("gemini_auth");
  });

  it("archive / unarchive flips status", () => {
    const id = insertExploration(proposed, null);
    setExplorationStatus(id, "archived");
    expect(getExploration(id)!.status).toBe("archived");
    setExplorationStatus(id, "explored");
    expect(getExploration(id)!.status).toBe("explored");
  });

  it("convert stamps the record and flips the exploration (Add to record)", () => {
    const explorationId = insertExploration(proposed, null);
    // The route path: createTreatment (explicit status pick) → stamp → convert.
    const recordId = createTreatment({ type: "supplement", name: "Berberine", status: "active", dose: "500 mg" });
    mergeRecordAttributes(recordId, { exploration_id: explorationId });
    markExplorationConverted(explorationId, recordId);

    const row = getExploration(explorationId)!;
    expect(row.status).toBe("converted");
    expect(row.converted_record_id).toBe(recordId);
    expect(getTreatment(recordId)!.attributes.exploration_id).toBe(explorationId);
  });

  it("discard deletes the exploration row", () => {
    const id = insertExploration(proposed, null);
    expect(deleteExploration(id)).toBe(true);
    expect(getExploration(id)).toBeNull();
    expect(deleteExploration(id)).toBe(false);
  });

  it("listExplorations returns newest-first", () => {
    const a = insertExploration({ type: "supplement", name: "A" }, null);
    getDb().prepare("UPDATE treatment_explorations SET created_at = '2026-07-01 00:00:00' WHERE id = ?").run(a);
    const b = insertExploration({ type: "supplement", name: "B" }, null);
    expect(listExplorations().map(r => r.id)).toEqual([b, a]);
  });
});
