import Database from "better-sqlite3";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
// Const only — safe across vi.resetModules; keeps this test from breaking on every new migration.
import { SCHEMA_VERSION } from "../db";

const LEGACY_TESTO = "bc968fec-787f-4bd1-a0fe-22d578936a42";
const LEGACY_DHEAS = "a46bd6c2-c41a-47ee-8e28-2407bd4b5283";
const LEGACY_PROLACTIN = "4df55936-73bc-47de-bac9-8ca4af44c45f";

const originalTestDbPath = process.env.TEST_DB_PATH;
let tempDir: string | null = null;

function createV31LegacyDb(dbPath: string) {
  const db = new Database(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE categories (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT,
      created_at  TEXT DEFAULT (datetime('now')),
      sort_order  INTEGER
    );

    CREATE TABLE biomarkers (
      id               TEXT PRIMARY KEY,
      category_id      TEXT REFERENCES categories(id),
      name             TEXT NOT NULL,
      unit             TEXT,
      description      TEXT,
      phase_dependent  INTEGER DEFAULT 0,
      gender_dependent INTEGER DEFAULT 0,
      likely_changes   INTEGER DEFAULT 0,
      created_at       TEXT DEFAULT (datetime('now')),
      qualitative_expected TEXT,
      retest_interval_days INTEGER,
      volatility_class TEXT,
      sort_order INTEGER
    );

    CREATE TABLE reference_ranges (
      id           TEXT PRIMARY KEY,
      biomarker_id TEXT REFERENCES biomarkers(id) ON DELETE CASCADE,
      ref_min      REAL,
      ref_max      REAL,
      optimal_min  REAL,
      optimal_max  REAL,
      ref_text     TEXT,
      gender       TEXT,
      age_min      INTEGER,
      age_max      INTEGER,
      cycle_phase  TEXT,
      label        TEXT,
      ref_min_inclusive INTEGER DEFAULT 1,
      ref_max_inclusive INTEGER DEFAULT 1,
      ethnicity TEXT
    );

    CREATE TABLE lab_reports (
      id          TEXT PRIMARY KEY,
      report_date TEXT NOT NULL,
      lab_name    TEXT,
      file_path   TEXT,
      file_hash   TEXT UNIQUE,
      created_at  TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE test_results (
      id           TEXT PRIMARY KEY,
      report_id    TEXT REFERENCES lab_reports(id) ON DELETE CASCADE,
      biomarker_id TEXT REFERENCES biomarkers(id),
      value        REAL NOT NULL,
      status       TEXT,
      cycle_phase  TEXT,
      cycle_day    INTEGER,
      notes        TEXT,
      created_at   TEXT DEFAULT (datetime('now')),
      lab_ref_text TEXT,
      lab_flag     TEXT,
      lab_unit     TEXT,
      value_operator TEXT,
      qualitative_result TEXT
    );

    CREATE TABLE pending_biomarkers (
      id           TEXT PRIMARY KEY,
      raw_name     TEXT NOT NULL,
      unit         TEXT,
      proposed     TEXT NOT NULL,
      llm_source   TEXT,
      created_at   TEXT DEFAULT (datetime('now')),
      status       TEXT DEFAULT 'pending',
      biomarker_id TEXT
    );

    CREATE TABLE biomarker_aliases (
      alias        TEXT NOT NULL PRIMARY KEY,
      biomarker_id TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE
    );

    CREATE TABLE biomarker_panels (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL UNIQUE,
      description TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE biomarker_panel_members (
      panel_id     TEXT NOT NULL REFERENCES biomarker_panels(id) ON DELETE CASCADE,
      biomarker_id TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
      PRIMARY KEY (panel_id, biomarker_id)
    );

    CREATE TABLE biomarker_correlations (
      id           TEXT PRIMARY KEY,
      biomarker_id TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
      related_id   TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
      direction    TEXT NOT NULL CHECK(direction IN ('positive','negative')),
      note         TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(biomarker_id, related_id)
    );

    INSERT INTO categories (id, name, sort_order) VALUES ('hormones', 'Hormones', 1);
    INSERT INTO biomarkers (id, category_id, name, unit, sort_order) VALUES
      ('shbg', 'hormones', 'Sex Hormone Binding Globulin (SHBG)', 'nmol/L', 1),
      ('lh', 'hormones', 'Luteinising Hormone (LH)', 'IU/L', 2),
      ('${LEGACY_TESTO}', 'hormones', 'Testosterone, Total', 'ng/mL', 3),
      ('${LEGACY_DHEAS}', 'hormones', 'Dehydroepiandrosterone Sulfate (DHEAS)', 'ug/dL', 4),
      ('${LEGACY_PROLACTIN}', 'hormones', 'Prolactin', 'ug/L', 5);

    INSERT INTO reference_ranges (id, biomarker_id, ref_min, ref_max) VALUES
      ('legacy_testo_range', '${LEGACY_TESTO}', NULL, NULL),
      ('legacy_dheas_range', '${LEGACY_DHEAS}', 60.9, 337.0),
      ('legacy_prolactin_range', '${LEGACY_PROLACTIN}', 4.8, 23.3);

    INSERT INTO lab_reports (id, report_date, lab_name) VALUES ('report_1', '2026-05-25', 'Legacy Lab');
    INSERT INTO test_results (id, report_id, biomarker_id, value, status) VALUES
      ('tr_testo', 'report_1', '${LEGACY_TESTO}', 0.406, 'optimal'),
      ('tr_dheas', 'report_1', '${LEGACY_DHEAS}', 157, 'optimal'),
      ('tr_prolactin', 'report_1', '${LEGACY_PROLACTIN}', 20.8, 'optimal');

    INSERT INTO pending_biomarkers (id, raw_name, unit, proposed, status, biomarker_id) VALUES
      ('pending_testo', 'Testosterone', 'ng/mL', '{}', 'approved', '${LEGACY_TESTO}'),
      ('pending_dheas', 'DHEAS', 'ug/dL', '{}', 'approved', '${LEGACY_DHEAS}'),
      ('pending_prolactin', 'Prolactin', 'ug/L', '{}', 'approved', '${LEGACY_PROLACTIN}');

    INSERT INTO biomarker_aliases (alias, biomarker_id) VALUES
      ('legacy testosterone', '${LEGACY_TESTO}'),
      ('legacy dheas', '${LEGACY_DHEAS}'),
      ('legacy prolactin', '${LEGACY_PROLACTIN}');

    INSERT INTO biomarker_correlations (id, biomarker_id, related_id, direction, note) VALUES
      ('legacy_corr', '${LEGACY_TESTO}', 'shbg', 'negative', 'legacy');

    CREATE TABLE app_settings (
      id TEXT PRIMARY KEY DEFAULT 'default',
      insights_prompt TEXT,
      enrich_prompt TEXT,
      updated_at TEXT DEFAULT (datetime('now')),
      retest_templates TEXT,
      correlation_templates TEXT,
      freshness_windows TEXT,
      freshness_prompt_addition TEXT,
      temporal_compatibility_prompt_addition TEXT
    );
    INSERT OR IGNORE INTO app_settings (id) VALUES ('default');

    CREATE TABLE scan_findings (
      id           TEXT PRIMARY KEY,
      report_id    TEXT REFERENCES lab_reports(id) ON DELETE SET NULL,
      scan_date    TEXT,
      finding_type TEXT NOT NULL,
      finding_num  INTEGER,
      dim_x        REAL,
      dim_y        REAL,
      dim_z        REAL,
      mean_mm      REAL,
      volume_cm3   REAL,
      location     TEXT,
      subtype      TEXT,
      figo_class   TEXT,
      cavity_impact TEXT,
      notes        TEXT,
      created_at   TEXT DEFAULT (datetime('now'))
    );

    PRAGMA user_version = 31;
  `);
  db.close();
}

afterEach(async () => {
  process.env.TEST_DB_PATH = originalTestDbPath;
  vi.resetModules();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

describe("migration 32 — live fertility UUID cleanup", () => {
  it("canonicalises legacy fertility UUID biomarkers without seeding bhcg or inhibin_b", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-v32-"));
    const dbPath = path.join(tempDir, "biomarkers.db");
    createV31LegacyDb(dbPath);

    process.env.TEST_DB_PATH = dbPath;
    vi.resetModules();
    const { getDb } = await import("../db");
    const db = getDb();

    expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    // C5: life_events was created by the pre-54 migration gate, then archived by 54.
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='life_events'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='life_events_archive'").get()).not.toBeUndefined();
    const mcCols = (db.prepare("PRAGMA table_info(microbiology_cultures)").all() as { name: string }[]).map(c => c.name);
    expect(mcCols).toContain("health_chapter_id");

    const legacyCount = db.prepare("SELECT COUNT(*) AS n FROM biomarkers WHERE id IN (?, ?, ?)")
      .get(LEGACY_TESTO, LEGACY_DHEAS, LEGACY_PROLACTIN) as { n: number };
    expect(legacyCount.n).toBe(0);

    const canonical = db.prepare("SELECT id, unit FROM biomarkers WHERE id IN ('testo','dheas','prolactin') ORDER BY id")
      .all() as { id: string; unit: string }[];
    expect(canonical).toEqual([
      { id: "dheas", unit: "μmol/L" },
      { id: "prolactin", unit: "ug/L" },
      { id: "testo", unit: "nmol/L" },
    ]);

    const testo = db.prepare("SELECT value, lab_unit FROM test_results WHERE id = 'tr_testo'")
      .get() as { value: number; lab_unit: string };
    expect(testo.value).toBeCloseTo(0.406 * 3.467, 3);
    expect(testo.lab_unit).toBe("ng/mL");

    const dheas = db.prepare("SELECT value, lab_unit FROM test_results WHERE id = 'tr_dheas'")
      .get() as { value: number; lab_unit: string };
    expect(dheas.value).toBeCloseTo(157 * 0.02714, 3);
    expect(dheas.lab_unit).toBe("ug/dL");

    const prolactin = db.prepare("SELECT biomarker_id, value, lab_unit FROM test_results WHERE id = 'tr_prolactin'")
      .get() as { biomarker_id: string; value: number; lab_unit: string | null };
    expect(prolactin).toEqual({ biomarker_id: "prolactin", value: 20.8, lab_unit: null });

    const prolactinRange = db.prepare("SELECT ref_min, ref_max, gender FROM reference_ranges WHERE id = 'prolactin_F'")
      .get() as { ref_min: number; ref_max: number; gender: string };
    expect(prolactinRange).toEqual({ ref_min: 4.8, ref_max: 23.3, gender: "F" });

    const pendingIds = db.prepare("SELECT biomarker_id FROM pending_biomarkers ORDER BY id")
      .all() as { biomarker_id: string }[];
    expect(pendingIds.map(r => r.biomarker_id)).toEqual(["dheas", "prolactin", "testo"]);

    const deferredCount = db.prepare("SELECT COUNT(*) AS n FROM biomarkers WHERE id IN ('bhcg','inhibin_b')")
      .get() as { n: number };
    expect(deferredCount.n).toBe(0);

    db.close();
  });
});
