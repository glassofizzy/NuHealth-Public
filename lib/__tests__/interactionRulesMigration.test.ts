/**
 * Workstream A — migration 47 verification. Confirms interaction_rules was
 * generalized (pattern scope + anticipatory columns + index) and the 4 legacy
 * detectConflicts rules were seeded as curated data.
 */

import { describe, it, expect } from "vitest";
import { getDb } from "../db";

describe("migration 47 — generalized interaction_rules", () => {
  it("bumps user_version to >= 47", () => {
    expect(getDb().pragma("user_version", { simple: true }) as number).toBeGreaterThanOrEqual(47);
  });

  it("adds advisory_subject + requires_active columns", () => {
    const cols = (getDb().prepare("PRAGMA table_info(interaction_rules)").all() as { name: string }[]).map(c => c.name);
    expect(cols).toContain("advisory_subject");
    expect(cols).toContain("requires_active");
  });

  it("accepts the new 'pattern' scope_type (CHECK widened)", () => {
    // The seed rows use scope_type='pattern'; if the CHECK still rejected it the
    // migration transaction would have thrown and user_version would not advance.
    const n = getDb().prepare("SELECT COUNT(*) c FROM interaction_rules WHERE scope_type='pattern'").get() as { c: number };
    expect(n.c).toBeGreaterThan(0);
  });

  it("seeds the 4 legacy rules as curated data (reviewed=1, source=system)", () => {
    const rows = getDb().prepare(
      "SELECT id, severity, requires_active, advisory_subject FROM interaction_rules WHERE source='system' AND reviewed=1 ORDER BY id",
    ).all() as { id: string; severity: string; requires_active: number; advisory_subject: string | null }[];
    const ids = rows.map(r => r.id);
    // 2 statin + 3 exercise + 1 iron + 2 caloric = 8
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(ids).toContain("seed_statin_fertility_cardiometabolic_risk");
    expect(ids).toContain("seed_iron_overload");
    // Anticipatory rules carry an advisory_subject; the active-entity iron rule does not.
    const statin = rows.find(r => r.id === "seed_statin_fertility_cardiometabolic_risk")!;
    expect(statin.requires_active).toBe(0);
    expect(statin.advisory_subject).toMatch(/statins/i);
    const iron = rows.find(r => r.id === "seed_iron_overload")!;
    expect(iron.requires_active).toBe(1);
  });

  it("creates the scope index (idempotent re-run safe)", () => {
    const idx = getDb().prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_interaction_rules_scope'",
    ).get();
    expect(idx).toBeTruthy();
  });
});
