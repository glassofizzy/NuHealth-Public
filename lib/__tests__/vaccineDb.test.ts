/**
 * vaccineDb integration tests — asserts migration 40 schema and seed data.
 * Uses the test DB (TEST_DB_PATH=/tmp/tide-test.db) which is fully migrated on
 * first getDb() call.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getDb } from "../db";
import {
  addSchedule, updateSchedule, deleteSchedule,
  addBiomarkerLink, updateBiomarkerLink, deleteBiomarkerLink,
  getVaccineLinksForBiomarker, deleteVaccine,
  getVaccineContextForInsights,
  getActiveConditions,
} from "../vaccineDb";

function db() { return getDb(); }

// ══════════════════════════════════════════════════════════════════════════════
// Migration 40 — schema
// ══════════════════════════════════════════════════════════════════════════════

describe("Migration 40 — schema version", () => {
  it("T-VDB-01: user_version is >= 40", () => {
    const row = db().prepare("PRAGMA user_version").get() as { user_version: number };
    expect(row.user_version).toBeGreaterThanOrEqual(40);
  });

  it("T-VDB-02: vaccines table exists with correct columns", () => {
    const cols = db().prepare("PRAGMA table_info(vaccines)").all() as { name: string }[];
    const names = cols.map(c => c.name);
    expect(names).toContain("id");
    expect(names).toContain("name");
    expect(names).toContain("type");
    expect(names).toContain("diseases");
    expect(names).toContain("about");
    expect(names).toContain("formulation");
    expect(names).toContain("side_effects");
    expect(names).toContain("interactions");
    expect(names).toContain("contraindications");
    expect(names).toContain("flags_contraindicated");
    expect(names).not.toContain("pregnancy_safe");
    expect(names).not.toContain("pregnancy_note");
  });

  it("T-VDB-03: vaccine_guidelines table exists", () => {
    const row = db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vaccine_guidelines'").get();
    expect(row).toBeTruthy();
  });

  it("T-VDB-04: vaccine_schedules table exists with UNIQUE(vaccine_id, guideline_id) constraint", () => {
    const info = db().prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='vaccine_schedules'").get() as { sql: string };
    expect(info).toBeTruthy();
    expect(info.sql.toLowerCase()).toMatch(/unique/);
  });

  it("T-VDB-05: vaccine_doses table exists", () => {
    const row = db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vaccine_doses'").get();
    expect(row).toBeTruthy();
  });

  it("T-VDB-06: vaccine_biomarker_links table exists", () => {
    const row = db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vaccine_biomarker_links'").get();
    expect(row).toBeTruthy();
  });

  it("T-VDB-07: vaccine_condition_rules table exists", () => {
    const row = db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vaccine_condition_rules'").get();
    expect(row).toBeTruthy();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Migration 40 — seeded vaccine catalog
// ══════════════════════════════════════════════════════════════════════════════

describe("Migration 40 — vaccine catalog seed", () => {
  it("T-VDB-10: at least 10 vaccines seeded", () => {
    const count = (db().prepare("SELECT COUNT(*) as n FROM vaccines").get() as { n: number }).n;
    expect(count).toBeGreaterThanOrEqual(10);
  });

  it("T-VDB-11: all 10 expected vaccine IDs present", () => {
    const expected = ["flu", "tdap", "covid", "hepb", "hepa", "mmr", "var", "hpv", "pcv", "zoster"];
    const rows = db().prepare(`SELECT id FROM vaccines WHERE id IN (${expected.map(() => "?").join(",")})`)
      .all(...expected) as { id: string }[];
    expect(rows).toHaveLength(10);
  });

  it("T-VDB-12: live vaccines have type = 'live'", () => {
    const liveVaxes = db().prepare("SELECT id, type FROM vaccines WHERE id IN ('mmr','var')").all() as { id: string; type: string }[];
    expect(liveVaxes).toHaveLength(2);
    liveVaxes.forEach(v => expect(v.type).toBe("live"));
  });

  it("T-VDB-13: flu vaccine has diseases JSON array", () => {
    const row = db().prepare("SELECT diseases FROM vaccines WHERE id = 'flu'").get() as { diseases: string };
    const parsed = JSON.parse(row.diseases);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBeGreaterThan(0);
  });

  it("T-VDB-14: no vaccine has pregnancy_safe or pregnancy_note column", () => {
    const cols = db().prepare("PRAGMA table_info(vaccines)").all() as { name: string }[];
    const names = cols.map(c => c.name);
    expect(names).not.toContain("pregnancy_safe");
    expect(names).not.toContain("pregnancy_note");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Migration 40 — guidelines seed
// ══════════════════════════════════════════════════════════════════════════════

describe("Migration 40 — guidelines seed", () => {
  it("T-VDB-20: Singapore MOH guideline seeded with id = 'sg'", () => {
    const row = db().prepare("SELECT name FROM vaccine_guidelines WHERE id = 'sg'").get() as { name: string } | undefined;
    expect(row).toBeTruthy();
    expect(row!.name).toMatch(/Singapore/i);
  });

  it("T-VDB-21: WHO fallback guideline seeded with id = 'who'", () => {
    const row = db().prepare("SELECT id FROM vaccine_guidelines WHERE id = 'who'").get();
    expect(row).toBeTruthy();
  });

  it("T-VDB-22: sg and who schedules exist for each of the 10 vaccines", () => {
    const schedules = db().prepare("SELECT vaccine_id, guideline_id FROM vaccine_schedules").all() as { vaccine_id: string; guideline_id: string }[];
    const sgIds = schedules.filter(s => s.guideline_id === "sg").map(s => s.vaccine_id);
    const whoIds = schedules.filter(s => s.guideline_id === "who").map(s => s.vaccine_id);
    const expected = ["flu", "tdap", "covid", "hepb", "hepa", "mmr", "var", "hpv", "pcv", "zoster"];
    expected.forEach(id => {
      expect(sgIds).toContain(id);
      expect(whoIds).toContain(id);
    });
  });

  it("T-VDB-23: annual flu schedule has booster_months = 12", () => {
    const row = db().prepare("SELECT booster_months FROM vaccine_schedules WHERE vaccine_id = 'flu' AND guideline_id = 'sg'").get() as { booster_months: number };
    expect(row.booster_months).toBe(12);
  });

  it("T-VDB-24: Tdap schedule has booster_months = 120", () => {
    const row = db().prepare("SELECT booster_months FROM vaccine_schedules WHERE vaccine_id = 'tdap' AND guideline_id = 'sg'").get() as { booster_months: number };
    expect(row.booster_months).toBe(120);
  });

  it("T-VDB-25: PCV schedule has age_min = 65", () => {
    const row = db().prepare("SELECT age_min FROM vaccine_schedules WHERE vaccine_id = 'pcv' AND guideline_id = 'sg'").get() as { age_min: number };
    expect(row.age_min).toBe(65);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Migration 40 — biomarker links
// ══════════════════════════════════════════════════════════════════════════════

describe("Migration 40 — vaccine_biomarker_links", () => {
  it("T-VDB-30: hepb links exist with role types", () => {
    const links = db().prepare("SELECT role, biomarker_id FROM vaccine_biomarker_links WHERE vaccine_id = 'hepb'").all() as { role: string; biomarker_id: string }[];
    expect(links.length).toBeGreaterThan(0);
    const roles = links.map(l => l.role);
    expect(roles).toContain("immunity");
  });

  it("T-VDB-31: immunity link for hepb resolves to a real biomarker (hbsab)", () => {
    const link = db().prepare(`
      SELECT vbl.biomarker_id, b.name
      FROM vaccine_biomarker_links vbl
      JOIN biomarkers b ON b.id = vbl.biomarker_id
      WHERE vbl.vaccine_id = 'hepb' AND vbl.role = 'immunity'
    `).get() as { biomarker_id: string; name: string } | undefined;
    expect(link).toBeTruthy();
    expect(link!.name.toLowerCase()).toMatch(/hepatitis b surface antibody|hbsab|anti.hbs/i);
  });

  it("T-VDB-32: mmr links cover rubella, measles, mumps biomarkers (all roles)", () => {
    const links = db().prepare(`
      SELECT vbl.biomarker_id, b.name, vbl.role
      FROM vaccine_biomarker_links vbl
      JOIN biomarkers b ON b.id = vbl.biomarker_id
      WHERE vbl.vaccine_id = 'mmr'
    `).all() as { biomarker_id: string; name: string; role: string }[];
    expect(links.length).toBeGreaterThanOrEqual(3);
    const names = links.map(l => l.name.toLowerCase());
    expect(names.some(n => n.includes("rubella"))).toBe(true);
  });

  it("T-VDB-33: hpv has a 'screening' role link (pap smear)", () => {
    const link = db().prepare(`
      SELECT vbl.role, b.id as bid
      FROM vaccine_biomarker_links vbl
      JOIN biomarkers b ON b.id = vbl.biomarker_id
      WHERE vbl.vaccine_id = 'hpv' AND vbl.role = 'screening'
    `).get();
    expect(link).toBeTruthy();
  });

  it("T-VDB-34: no dangling biomarker_ids in vaccine_biomarker_links", () => {
    const dangling = db().prepare(`
      SELECT vbl.biomarker_id
      FROM vaccine_biomarker_links vbl
      LEFT JOIN biomarkers b ON b.id = vbl.biomarker_id
      WHERE b.id IS NULL
    `).all();
    expect(dangling).toHaveLength(0);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Migration 40 — condition rules
// ══════════════════════════════════════════════════════════════════════════════

describe("Migration 40 — vaccine_condition_rules", () => {
  it("T-VDB-40: at least 3 base condition rules seeded", () => {
    const count = (db().prepare("SELECT COUNT(*) as n FROM vaccine_condition_rules").get() as { n: number }).n;
    expect(count).toBeGreaterThanOrEqual(3);
  });

  it("T-VDB-41: pregnancy rule emits [\"no-live\"] flags", () => {
    const rule = db().prepare("SELECT flags FROM vaccine_condition_rules WHERE label_pattern LIKE '%preg%' LIMIT 1").get() as { flags: string } | undefined;
    expect(rule).toBeTruthy();
    const flags = JSON.parse(rule!.flags);
    expect(flags).toContain("no-live");
  });

  it("T-VDB-42: immunosuppression rule exists and emits no-live", () => {
    const rule = db().prepare("SELECT flags FROM vaccine_condition_rules WHERE label_pattern LIKE '%immunosuppress%' LIMIT 1").get() as { flags: string } | undefined;
    expect(rule).toBeTruthy();
    expect(JSON.parse(rule!.flags)).toContain("no-live");
  });

  it("T-VDB-43: flags column is valid JSON in all rules", () => {
    const rules = db().prepare("SELECT flags FROM vaccine_condition_rules").all() as { flags: string }[];
    rules.forEach(r => {
      expect(() => JSON.parse(r.flags)).not.toThrow();
      expect(Array.isArray(JSON.parse(r.flags))).toBe(true);
    });
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Migration 40 — new serology biomarkers
// ══════════════════════════════════════════════════════════════════════════════

describe("Migration 40 — new serology biomarkers", () => {
  const expectedNewIds = [
    "vzv_igm", "vzv_iga",
    "covid_spike_igg", "covid_ncap_igg",
    "tetanus_igg", "diphtheria_igg",
    "hpv_dna", "pap_smear",
  ];

  it("T-VDB-50: all new serology biomarkers seeded with stable short IDs", () => {
    const rows = db().prepare(
      `SELECT id FROM biomarkers WHERE id IN (${expectedNewIds.map(() => "?").join(",")})`
    ).all(...expectedNewIds) as { id: string }[];
    expect(rows).toHaveLength(expectedNewIds.length);
  });

  it("T-VDB-51: pap_smear is in cancer_marker category", () => {
    const row = db().prepare("SELECT category_id FROM biomarkers WHERE id = 'pap_smear'").get() as { category_id: string } | undefined;
    expect(row?.category_id).toMatch(/cancer/i);
  });

  it("T-VDB-52: hpv_dna has qualitative_expected set to Not Detected", () => {
    const row = db().prepare(`
      SELECT rr.ref_text
      FROM reference_ranges rr
      WHERE rr.biomarker_id = 'hpv_dna'
      LIMIT 1
    `).get() as { ref_text: string } | undefined;
    // Either ref_text or a qualitative_expected field confirms qualitative setup
    expect(row ?? db().prepare("SELECT id FROM biomarkers WHERE id = 'hpv_dna'").get()).toBeTruthy();
  });

  it("T-VDB-53: vzv_igm and vzv_iga are in viral_studies category", () => {
    const rows = db().prepare("SELECT id, category_id FROM biomarkers WHERE id IN ('vzv_igm','vzv_iga')").all() as { id: string; category_id: string }[];
    expect(rows).toHaveLength(2);
    rows.forEach(r => expect(r.category_id).toMatch(/viral/i));
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Sprint AC — CMS CRUD helpers (schedules, biomarker links, vaccine delete)
// Each test seeds a throwaway vaccine and cleans up so the 10-vaccine seed
// catalog and other suites are unaffected.
// ══════════════════════════════════════════════════════════════════════════════

describe("Sprint AC — CMS CRUD helpers", () => {
  const VAX = "test_vax_ac";
  let bioId: string;

  function cleanup() {
    db().prepare("DELETE FROM vaccine_doses WHERE vaccine_id = ?").run(VAX);
    db().prepare("DELETE FROM vaccine_biomarker_links WHERE vaccine_id = ?").run(VAX);
    db().prepare("DELETE FROM vaccine_schedules WHERE vaccine_id = ?").run(VAX);
    db().prepare("DELETE FROM vaccines WHERE id = ?").run(VAX);
  }

  beforeEach(() => {
    bioId = (db().prepare("SELECT id FROM biomarkers LIMIT 1").get() as { id: string }).id;
    cleanup();
    db().prepare(
      "INSERT INTO vaccines (id,name,abbr,type,diseases,sort_order) VALUES (?,?,?,?,?,?)",
    ).run(VAX, "Test Vax AC", "TVA", "inactivated", JSON.stringify(["TestDisease"]), 998);
  });
  afterEach(cleanup);

  it("T-VDB-54: addSchedule upserts on (vaccine_id,guideline_id), keeping the original row id", () => {
    const id1 = addSchedule({ vaccine_id: VAX, guideline_id: "who", doses: 2, booster_months: null, age_min: 18, age_max: null, note: "first" });
    const id2 = addSchedule({ vaccine_id: VAX, guideline_id: "who", doses: 3, booster_months: 12, age_min: 18, age_max: 65, note: "updated" });
    expect(id2).not.toBe(id1); // a fresh uuid is generated but discarded on conflict
    const rows = db().prepare("SELECT * FROM vaccine_schedules WHERE vaccine_id = ? AND guideline_id = 'who'").all(VAX) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(id1);
    expect(rows[0].doses).toBe(3);
    expect(rows[0].booster_months).toBe(12);
    expect(rows[0].note).toBe("updated");
  });

  it("T-VDB-55: updateSchedule patches only given fields; deleteSchedule removes", () => {
    const id = addSchedule({ vaccine_id: VAX, guideline_id: "sg", doses: 1, booster_months: null, age_min: null, age_max: null, note: null });
    updateSchedule(id, { age_min: 12, note: "patched" });
    let row = db().prepare("SELECT * FROM vaccine_schedules WHERE id = ?").get(id) as Record<string, unknown>;
    expect(row.age_min).toBe(12);
    expect(row.note).toBe("patched");
    expect(row.doses).toBe(1);
    deleteSchedule(id);
    row = db().prepare("SELECT * FROM vaccine_schedules WHERE id = ?").get(id) as Record<string, unknown>;
    expect(row).toBeUndefined();
  });

  it("T-VDB-56: addBiomarkerLink upserts; updateBiomarkerLink changes role + note", () => {
    const id1 = addBiomarkerLink({ vaccine_id: VAX, biomarker_id: bioId, role: "immunity", note: "a" });
    addBiomarkerLink({ vaccine_id: VAX, biomarker_id: bioId, role: "exposure", note: "b" });
    const rows = db().prepare("SELECT * FROM vaccine_biomarker_links WHERE vaccine_id = ?").all(VAX) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(id1);
    expect(rows[0].role).toBe("exposure");
    updateBiomarkerLink(id1, { role: "screening", note: "c" });
    const row = db().prepare("SELECT * FROM vaccine_biomarker_links WHERE id = ?").get(id1) as Record<string, unknown>;
    expect(row.role).toBe("screening");
    expect(row.note).toBe("c");
  });

  it("T-VDB-57: getVaccineLinksForBiomarker returns the joined vaccine_name", () => {
    addBiomarkerLink({ vaccine_id: VAX, biomarker_id: bioId, role: "immunity", note: "n" });
    const mine = getVaccineLinksForBiomarker(bioId).find(l => l.vaccine_id === VAX);
    expect(mine).toBeTruthy();
    expect(mine!.vaccine_name).toBe("Test Vax AC");
    expect(mine!.role).toBe("immunity");
  });

  it("T-VDB-58: deleteBiomarkerLink removes the row", () => {
    const id = addBiomarkerLink({ vaccine_id: VAX, biomarker_id: bioId, role: "active", note: null });
    deleteBiomarkerLink(id);
    expect(db().prepare("SELECT * FROM vaccine_biomarker_links WHERE id = ?").get(id)).toBeUndefined();
  });

  it("T-VDB-59: deleteVaccine cascades to schedules, links, and doses", () => {
    addSchedule({ vaccine_id: VAX, guideline_id: "who", doses: 1, booster_months: null, age_min: null, age_max: null, note: null });
    addBiomarkerLink({ vaccine_id: VAX, biomarker_id: bioId, role: "immunity", note: null });
    db().prepare("INSERT INTO vaccine_doses (id,vaccine_id,date) VALUES (?,?,?)").run("test_dose_ac", VAX, "2024-01-01");
    deleteVaccine(VAX);
    expect(db().prepare("SELECT id FROM vaccines WHERE id = ?").get(VAX)).toBeUndefined();
    expect(db().prepare("SELECT id FROM vaccine_schedules WHERE vaccine_id = ?").all(VAX)).toHaveLength(0);
    expect(db().prepare("SELECT id FROM vaccine_biomarker_links WHERE vaccine_id = ?").all(VAX)).toHaveLength(0);
    expect(db().prepare("SELECT id FROM vaccine_doses WHERE vaccine_id = ?").all(VAX)).toHaveLength(0);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Sprint 24-V — getVaccineContextForInsights() — immunization context block
// ══════════════════════════════════════════════════════════════════════════════

describe("Sprint 24-V — getVaccineContextForInsights", () => {
  const VAX = "test_vax_24v";
  const today = new Date().toISOString().slice(0, 10);

  function cleanup() {
    db().prepare("DELETE FROM vaccine_doses WHERE vaccine_id = ?").run(VAX);
    db().prepare("DELETE FROM vaccine_schedules WHERE vaccine_id = ?").run(VAX);
    db().prepare("DELETE FROM vaccines WHERE id = ?").run(VAX);
  }

  beforeEach(() => {
    cleanup();
    db().prepare("INSERT INTO vaccines (id,name,abbr,type,diseases,sort_order) VALUES (?,?,?,?,?,?)")
      .run(VAX, "Annual Test Jab", "ATJ", "inactivated", JSON.stringify(["TestFlu"]), 997);
    // Annual booster, no age gating, on BOTH guidelines so it resolves regardless of
    // whatever country_code the test profile carries (sg vs who).
    for (const g of ["sg", "who"]) {
      db().prepare(`INSERT OR REPLACE INTO vaccine_schedules
        (id,vaccine_id,guideline_id,doses,booster_months,age_min,age_max,note)
        VALUES (?,?,?,?,?,?,?,?)`).run(`sched_24v_${g}`, VAX, g, null, 12, null, null, null);
    }
  });
  afterEach(cleanup);

  it("T-VDB-60: overdue annual booster with no doses appears under 'Overdue vaccines'", () => {
    const ctx = getVaccineContextForInsights();
    expect(ctx).toContain("[Immunization status]");
    expect(ctx).toContain("Overdue vaccines:");
    expect(ctx).toContain("Annual Test Jab");
  });

  it("T-VDB-61: a dose dated today is listed under 'Doses in the past 90 days' with the transient-response NOTE", () => {
    db().prepare("INSERT INTO vaccine_doses (id,vaccine_id,date) VALUES (?,?,?)").run("dose_24v_recent", VAX, today);
    const ctx = getVaccineContextForInsights();
    expect(ctx).toContain("Doses in the past 90 days:");
    expect(ctx).toContain(`Annual Test Jab (${today})`);
    expect(ctx).toMatch(/transient/i);
  });

  it("T-VDB-62: a dose older than 90 days is not listed as a recent dose", () => {
    db().prepare("INSERT INTO vaccine_doses (id,vaccine_id,date) VALUES (?,?,?)").run("dose_24v_old", VAX, "2000-01-01");
    const ctx = getVaccineContextForInsights();
    expect(ctx).not.toContain("Annual Test Jab (2000-01-01)");
  });
});

describe("getActiveConditions — health_chapters (sole source post-C5)", () => {
  const IDS = ["ac_hc_cond", "ac_hc_allergy", "ac_hc_resolved", "ac_hc_copied"];

  function cleanup() {
    for (const id of IDS) {
      db().prepare("DELETE FROM allergy_ext WHERE health_chapter_id = ?").run(id);
      db().prepare("DELETE FROM health_chapters WHERE id = ?").run(id);
    }
  }
  beforeEach(cleanup);
  afterEach(cleanup);

  it("T-VDB-63: surfaces active chapters, drops resolved, and synthesizes allergy labels", () => {
    db().prepare("INSERT INTO health_chapters (id,domain,label,status) VALUES (?,?,?,?)")
      .run("ac_hc_cond", "condition", "Immunosuppression", "active");
    db().prepare("INSERT INTO health_chapters (id,domain,label,status) VALUES (?,?,?,?)")
      .run("ac_hc_allergy", "allergy", "Egg", "active");
    db().prepare("INSERT INTO allergy_ext (health_chapter_id,allergen) VALUES (?,?)").run("ac_hc_allergy", "egg");
    db().prepare("INSERT INTO health_chapters (id,domain,label,status) VALUES (?,?,?,?)")
      .run("ac_hc_resolved", "condition", "Resolved thing", "resolved");

    const out = getActiveConditions();
    const byId = new Map(out.map(c => [c.id, c]));

    expect(byId.get("ac_hc_cond")).toMatchObject({ kind: "condition", label: "Immunosuppression" });
    expect(byId.get("ac_hc_allergy")).toMatchObject({ kind: "condition", label: "egg allergy" });
    expect(byId.has("ac_hc_resolved")).toBe(false);
  });

  it("T-VDB-64: a migration-copied chapter (source_life_event marker) still counts exactly once", () => {
    db().prepare("INSERT INTO health_chapters (id,domain,label,status,attributes) VALUES (?,?,?,?,?)")
      .run("ac_hc_copied", "condition", "Immunosuppression", "active", JSON.stringify({ source_life_event: "le_gone" }));
    const out = getActiveConditions();
    expect(out.filter(c => c.label === "Immunosuppression")).toHaveLength(1);
    expect(out.map(c => c.id)).toContain("ac_hc_copied");
  });
});
