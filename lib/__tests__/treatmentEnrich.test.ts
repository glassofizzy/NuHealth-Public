/**
 * Workstream B — catalog enrichment. Mocks the LLM and verifies: grounded output
 * is coerced + written to the catalog and to reviewed=0 interaction_rules (never
 * auto-approved), the pending list surfaces it, approval flips reviewed=1, and a
 * missing provider degrades gracefully (nothing written).
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";

const { callLLM, state } = vi.hoisted(() => ({
  callLLM: vi.fn(),
  state: { enabled: true },
}));
vi.mock("../aiProvider", () => ({
  callLLM,
  isLLMEnabled: () => state.enabled,
}));

import { getDb } from "../db";
import {
  enrichCatalogEntry, coerceEnrichment, getPendingEnrichments, approveEnrichment,
} from "../treatmentEnrich";

function addCatalog(name: string, klass: string | null = null, type = "medication"): string {
  const id = uuid();
  getDb().prepare("INSERT INTO treatment_catalog (id, type, name, class) VALUES (?, ?, ?, ?)").run(id, type, name, klass);
  return id;
}

beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM treatment_catalog").run();
  db.prepare("DELETE FROM interaction_rules WHERE source = 'llm'").run();
  state.enabled = true;
  callLLM.mockReset();
});

describe("treatmentEnrich — coerce", () => {
  it("clamps severity, lowercases flags/interactions, drops malformed rules", () => {
    const e = coerceEnrichment({
      interactions: ["Warfarin", "ANTIPLATELET", 42, ""],
      contraindications: ["Active bleeding", "  "],
      flags: ["Penicillin", "No Live"],
      conditionRules: [
        { condition_pattern: "pregnan|breastfeed", severity: "bogus", description: "Avoid in pregnancy — discuss with your doctor." },
        { condition_pattern: "x", description: 123 }, // dropped (bad description)
      ],
    });
    expect(e.interactions).toEqual(["warfarin", "antiplatelet"]);
    expect(e.contraindications).toEqual(["Active bleeding"]);
    expect(e.flags).toEqual(["penicillin", "no-live"]);
    expect(e.conditionRules).toHaveLength(1);
    expect(e.conditionRules[0].severity).toBe("caution"); // invalid → default
  });
});

describe("treatmentEnrich — enrich + curate", () => {
  const GOOD = JSON.stringify({
    interactions: ["aspirin", "nsaid"],
    contraindications: ["Active GI bleeding", "Severe hepatic impairment"],
    flags: ["anticoagulant"],
    conditionRules: [
      { condition_pattern: "pregnan", severity: "contra", description: "Avoid in pregnancy — discuss with your doctor." },
    ],
  });

  it("writes reviewed=0 catalog fields + condition rule, surfaces as pending, never auto-approves", async () => {
    const id = addCatalog("Warfarin", "anticoagulant");
    callLLM.mockResolvedValue(GOOD);

    const res = await enrichCatalogEntry(id);
    expect(res.ok).toBe(true);
    expect(res.rules).toBe(1);

    const row = getDb().prepare("SELECT default_interactions, flags, enrichment_source, enrichment_reviewed FROM treatment_catalog WHERE id=?").get(id) as { default_interactions: string; flags: string; enrichment_source: string; enrichment_reviewed: number };
    expect(JSON.parse(row.default_interactions)).toEqual(["aspirin", "nsaid"]);
    expect(row.enrichment_source).toBe("llm");
    expect(row.enrichment_reviewed).toBe(0); // NOT auto-approved

    const rule = getDb().prepare("SELECT severity, reviewed, requires_active FROM interaction_rules WHERE scope_type='catalog_id' AND scope_value=?").get(id) as { severity: string; reviewed: number; requires_active: number };
    expect(rule.severity).toBe("contra");
    expect(rule.reviewed).toBe(0); // engine won't evaluate until curated
    expect(rule.requires_active).toBe(1);

    const pending = getPendingEnrichments();
    expect(pending.find(p => p.id === id)?.ruleCount).toBe(1);
  });

  it("approval flips catalog + rules to reviewed=1", async () => {
    const id = addCatalog("Warfarin", "anticoagulant");
    callLLM.mockResolvedValue(GOOD);
    await enrichCatalogEntry(id);

    const out = approveEnrichment(id);
    expect(out.rules).toBe(1);
    const row = getDb().prepare("SELECT enrichment_reviewed FROM treatment_catalog WHERE id=?").get(id) as { enrichment_reviewed: number };
    expect(row.enrichment_reviewed).toBe(1);
    const rule = getDb().prepare("SELECT reviewed FROM interaction_rules WHERE scope_type='catalog_id' AND scope_value=?").get(id) as { reviewed: number };
    expect(rule.reviewed).toBe(1);
    expect(getPendingEnrichments().find(p => p.id === id)).toBeUndefined();
  });

  it("re-enriching replaces prior unreviewed rules (idempotent)", async () => {
    const id = addCatalog("Warfarin", "anticoagulant");
    callLLM.mockResolvedValue(GOOD);
    await enrichCatalogEntry(id);
    await enrichCatalogEntry(id);
    const n = getDb().prepare("SELECT COUNT(*) c FROM interaction_rules WHERE scope_type='catalog_id' AND scope_value=?").get(id) as { c: number };
    expect(n.c).toBe(1);
  });

  it("degrades gracefully with no provider — nothing written", async () => {
    const id = addCatalog("Warfarin");
    state.enabled = false;
    const res = await enrichCatalogEntry(id);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/no LLM provider/i);
    const row = getDb().prepare("SELECT enrichment_source FROM treatment_catalog WHERE id=?").get(id) as { enrichment_source: string | null };
    expect(row.enrichment_source).toBeNull();
  });

  it("unparseable output writes nothing", async () => {
    const id = addCatalog("Warfarin");
    callLLM.mockResolvedValue("sorry, I could not find data");
    const res = await enrichCatalogEntry(id);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/unparseable/i);
  });
});
