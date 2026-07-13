/**
 * Drug + Procedure/Therapy library enrichment (Meds/Injections & Procedures/Therapy CMS).
 * Verifies: LLM output is coerced/clamped, enrichment lands reviewed=0 and links the
 * catalog WITHOUT feeding the interaction engine (the safety gate), and approval flips
 * reviewed=1 while populating catalog default_* columns + reviewed=1 interaction_rules.
 */
import { vi, describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";

const { callLLM, state } = vi.hoisted(() => ({ callLLM: vi.fn(), state: { enabled: true } }));
vi.mock("../aiProvider", () => ({
  callLLM,
  isLLMEnabled: () => state.enabled,
  GeminiAuthError: class GeminiAuthError extends Error {},
}));
vi.mock("../supplementInteractionRules", async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return { ...actual, generateConditionPattern: vi.fn(async () => ({ pattern: "kidney|renal" })) };
});

import { getDb } from "../db";
import {
  coerceDrugLibrary, enrichDrugLibrary, approveDrugLibraryEntry, getDrugLibraryById,
  getAllDrugLibraryEntries, backfillDrugLibrary, createDrugLibraryEntry,
} from "../drugLibraryEnrich";
import {
  coerceProcedureLibrary, enrichProcedureLibrary, approveProcedureLibraryEntry, getProcedureLibraryById,
} from "../procedureLibraryEnrich";

function addCatalog(name: string, type: string): string {
  const id = uuid();
  getDb().prepare("INSERT INTO treatment_catalog (id, type, name) VALUES (?, ?, ?)").run(id, type, name);
  return id;
}

beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM treatment_catalog").run();
  db.prepare("DELETE FROM drug_library").run();
  db.prepare("DELETE FROM procedure_library").run();
  db.prepare("DELETE FROM interaction_rules WHERE source = 'llm'").run();
  state.enabled = true;
  callLLM.mockReset();
});

const DRUG_JSON = JSON.stringify({
  generic_name: "Atorvastatin",
  brand_names: ["Lipitor"],
  drug_class: "Statin",
  indications: [{ label: "High LDL", evidence: "strong" }, { label: "", evidence: "x" }],
  dosing_guidelines: [{ indication: "High LDL", route: "oral", dose_min: 10, dose_max: 80, unit: "mg", frequency: "once daily", evidence: "strong", conditions: [] }],
  intake_guidance: [{ rule: "With or without food", reason: "not food-dependent" }],
  interactions: [{ drug_or_class: "CYP3A4 inhibitor", severity: "bogus", effect: "raises levels" }],
  contraindications: [{ condition: "Active liver disease", severity: "contra", note: "avoid" }],
  side_effects: [{ effect: "Muscle aches", frequency: "common", serious: false }],
  monitoring: [{ parameter: "LFTs", timing: "baseline", reason: "hepatotoxicity" }],
  alternatives: [{ name: "Rosuvastatin", type: "medication", for_condition: "High LDL", evidence: "strong", note: "higher potency" }],
});

describe("drugLibrary — coerce", () => {
  it("clamps severity, lowercases interaction tokens, drops empty rows", () => {
    const e = coerceDrugLibrary(JSON.parse(DRUG_JSON), "fallback");
    expect(e.indications).toEqual([{ label: "High LDL", evidence: "strong" }]); // empty label dropped
    expect(e.interactions[0]).toMatchObject({ drug_or_class: "cyp3a4 inhibitor", severity: "caution" }); // bogus→caution
    expect(e.alternatives[0].name).toBe("Rosuvastatin");
  });
});

describe("drugLibrary — enrich gate + approve", () => {
  it("enrich writes reviewed=0 and does NOT feed the interaction engine", async () => {
    const catId = addCatalog("Atorvastatin 20mg", "medication");
    callLLM.mockResolvedValue(DRUG_JSON);
    const r = await enrichDrugLibrary(catId);
    expect(r.ok).toBe(true);

    const lib = getDrugLibraryById(r.libraryId!)!;
    expect(lib.enrichment_reviewed).toBe(0);
    // catalog is linked but default_interactions stays empty until approval (the gate)
    const cat = getDb().prepare("SELECT drug_library_id, default_interactions FROM treatment_catalog WHERE id = ?").get(catId) as { drug_library_id: string; default_interactions: string };
    expect(cat.drug_library_id).toBe(r.libraryId);
    expect(JSON.parse(cat.default_interactions)).toEqual([]);
  });

  it("approve flips reviewed=1 and writes catalog default_* + reviewed=1 rules", async () => {
    const catId = addCatalog("Atorvastatin 20mg", "medication");
    callLLM.mockResolvedValue(DRUG_JSON);
    const r = await enrichDrugLibrary(catId);
    await approveDrugLibraryEntry(r.libraryId!);

    expect(getDrugLibraryById(r.libraryId!)!.enrichment_reviewed).toBe(1);
    const cat = getDb().prepare("SELECT default_interactions, enrichment_reviewed FROM treatment_catalog WHERE id = ?").get(catId) as { default_interactions: string; enrichment_reviewed: number };
    expect(JSON.parse(cat.default_interactions)).toContain("cyp3a4 inhibitor");
    expect(cat.enrichment_reviewed).toBe(1);
    const rule = getDb().prepare("SELECT reviewed, trigger_pattern FROM interaction_rules WHERE scope_type='catalog_id' AND scope_value=? AND source='llm'").get(catId) as { reviewed: number; trigger_pattern: string } | undefined;
    expect(rule?.reviewed).toBe(1);
    expect(rule?.trigger_pattern).toBe("kidney|renal");
  });

  it("excludes ZZ Demo (verify only) from the list and skips it in backfill", async () => {
    createDrugLibraryEntry("ZZ Demo (verify only)");
    createDrugLibraryEntry("Atorvastatin");
    expect(getAllDrugLibraryEntries().map(e => e.generic_name)).toEqual(["Atorvastatin"]);

    addCatalog("ZZ Demo (verify only)", "medication");
    callLLM.mockResolvedValue(DRUG_JSON);
    const results = await backfillDrugLibrary({ force: true });
    expect(results.find(r => r.name.includes("ZZ Demo"))?.reason).toBe("skipped (demo/test)");
  });

  it("no provider → nothing written", async () => {
    state.enabled = false;
    const catId = addCatalog("Metformin", "medication");
    const r = await enrichDrugLibrary(catId);
    expect(r.ok).toBe(false);
    expect(getDb().prepare("SELECT COUNT(*) c FROM drug_library").get() as { c: number }).toEqual({ c: 0 });
  });
});

const PROC_JSON = JSON.stringify({
  category: "therapy",
  modality: "aesthetic",
  overview: "Fractional laser resurfacing.",
  indications: [{ label: "Acne scarring", evidence: "strong" }],
  preparation: ["Avoid sun 4 weeks", ""],
  what_happens: ["Anaesthetic applied", "Laser pass"],
  typical_course: "1–3 sessions",
  recovery_aftercare: ["Redness 3–7 days"],
  risks_complications: [{ risk: "Hyperpigmentation", severity: "warning", note: "darker skin" }],
  contraindications: [{ condition: "Recent isotretinoin", severity: "contra", note: "defer" }],
  precautions: ["No recent tan"],
  alternatives: [{ name: "Microneedling", type: "therapy", for_condition: "Acne scarring", evidence: "moderate", note: "less downtime" }],
});

describe("procedureLibrary — coerce + gate + approve", () => {
  it("coerce keeps category, drops empty prep entries", () => {
    const e = coerceProcedureLibrary(JSON.parse(PROC_JSON));
    expect(e.category).toBe("therapy");
    expect(e.modality).toBe("aesthetic");
    expect(e.preparation).toEqual(["Avoid sun 4 weeks"]);
  });

  it("physio catalog → category therapy; enrich reviewed=0; approve writes rules", async () => {
    const catId = addCatalog("Fractional CO2 laser", "physio");
    callLLM.mockResolvedValue(PROC_JSON);
    const r = await enrichProcedureLibrary(catId);
    expect(r.ok).toBe(true);
    const lib = getProcedureLibraryById(r.libraryId!)!;
    expect(lib.category).toBe("therapy");
    expect(lib.enrichment_reviewed).toBe(0);

    await approveProcedureLibraryEntry(r.libraryId!);
    expect(getProcedureLibraryById(r.libraryId!)!.enrichment_reviewed).toBe(1);
    const rule = getDb().prepare("SELECT reviewed FROM interaction_rules WHERE scope_type='catalog_id' AND scope_value=? AND source='llm'").get(catId) as { reviewed: number } | undefined;
    expect(rule?.reviewed).toBe(1);
  });
});
