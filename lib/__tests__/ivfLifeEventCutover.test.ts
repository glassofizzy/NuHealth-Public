/**
 * Migrations 53 + 54 — the life_events cutover.
 *
 * 53 (C4/C1): straggler 'IVF stim' fertility life_events → deterministic ivf_le_<id>
 *   ivf_cycles rows (life_event_id doubles as the source_life_event dedup marker).
 * 54 (C5): final per-kind catch-up → canonical homes, microbiology_cultures FK repoint
 *   (life_events → health_chapters), RENAME life_events → life_events_archive.
 *
 * Strategy: copy the fully-migrated shared test DB, scrub domain state, recreate the
 * life_events table (the copy is post-54, where it no longer exists), drop the archive,
 * pin user_version, then re-import ../db so the target migrations re-run.
 */

import Database from "better-sqlite3";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
// Const only — safe across vi.resetModules; keeps these tests from breaking on every new migration.
import { SCHEMA_VERSION } from "../db";

const originalTestDbPath = process.env.TEST_DB_PATH;
let tempDir: string | null = null;

afterEach(() => {
  process.env.TEST_DB_PATH = originalTestDbPath;
  vi.resetModules();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

const LIFE_EVENTS_DDL = `
  CREATE TABLE life_events (
    id          TEXT PRIMARY KEY,
    parent_id   TEXT REFERENCES life_events(id) ON DELETE SET NULL,
    label       TEXT NOT NULL,
    start_date  TEXT NOT NULL,
    end_date    TEXT,
    kind        TEXT NOT NULL,
    dose        TEXT,
    notes       TEXT,
    cycle_phase TEXT
  );`;

/** Copy the migrated shared test DB, scrub domain state, restore a pre-cutover
 *  life_events table (+ optionally the OLD-shape cultures table), pin the version. */
async function makeCopy(version: 52 | 53, opts: { oldCultureShape?: boolean } = {}): Promise<string> {
  vi.resetModules();
  const { getDb } = await import("../db");
  // Materialise + fully migrate the shared test DB, then checkpoint the WAL so
  // copyFileSync sees the complete schema (the app runs journal_mode=WAL).
  getDb().pragma("wal_checkpoint(TRUNCATE)");
  vi.resetModules();

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-cutover-"));
  const dbPath = path.join(tempDir, "biomarkers.db");
  fs.copyFileSync(originalTestDbPath!, dbPath);

  const db = new Database(dbPath); // raw connection: FKs OFF by default
  // NB: life_events_archive must be EMPTIED, not dropped — post-54 the ivf_cycles
  // FK clause references it (the RENAME rewrote the schema), so dropping it would
  // break every ivf_cycles insert. Migration 54's defensive fold path (leExists &&
  // archiveExists) is what these re-runs exercise; the primary RENAME path is
  // covered by fertilityUuidCleanup's v31 fixture, where no archive exists.
  db.exec(`
    DELETE FROM sensitivity_results;
    DELETE FROM microbiology_cultures;
    DELETE FROM stim_cycle_days;
    DELETE FROM ivf_cycles;
    DELETE FROM treatment_records;
    DELETE FROM health_chapters;
    DELETE FROM life_events_archive;
    ${LIFE_EVENTS_DDL}
  `);
  if (opts.oldCultureShape) {
    db.exec(`
      DROP TABLE microbiology_cultures;
      CREATE TABLE microbiology_cultures (
        id                TEXT PRIMARY KEY,
        life_event_id     TEXT NOT NULL REFERENCES life_events(id) ON DELETE CASCADE,
        report_id         TEXT REFERENCES lab_reports(id) ON DELETE SET NULL,
        specimen_type     TEXT NOT NULL DEFAULT 'urine',
        organism_name     TEXT,
        viable_count      REAL,
        viable_count_unit TEXT NOT NULL DEFAULT 'CFU/mL',
        growth_result     TEXT NOT NULL DEFAULT 'No Growth',
        notes             TEXT,
        created_at        TEXT DEFAULT (datetime('now'))
      );
    `);
  }
  db.pragma(`user_version = ${version}`);
  db.close();
  return dbPath;
}

async function runMigrations(dbPath: string) {
  process.env.TEST_DB_PATH = dbPath;
  vi.resetModules();
  const { getDb } = await import("../db");
  return getDb();
}

// ── Migration 53 (runs 53 → 54 on the copy) ───────────────────────────────────

describe("migration 53 — straggler IVF-stim life_events → ivf_cycles", () => {
  it("creates a chapter-linked ivf_le_<id> cycle for an unlinked 'IVF stim' event; idempotent on re-run", async () => {
    const dbPath = await makeCopy(52);
    const raw = new Database(dbPath);
    raw.prepare(`INSERT INTO life_events (id, label, start_date, end_date, kind, cycle_phase)
                 VALUES ('le_straggler', 'ER stray', '2026-01-05', '2026-01-19', 'fertility', 'IVF stim')`).run();
    raw.close();

    const db = await runMigrations(dbPath);
    expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);

    const cycle = db.prepare("SELECT * FROM ivf_cycles WHERE id = 'ivf_le_le_straggler'").get() as {
      life_event_id: string; health_chapter_id: string; name: string;
      start_date: string; retrieval_date: string; status: string;
    } | undefined;
    expect(cycle).not.toBeUndefined();
    expect(cycle!.life_event_id).toBe("le_straggler");
    expect(cycle!.name).toBe("ER stray");
    expect(cycle!.status).toBe("completed"); // end_date in the past
    const chapter = db.prepare("SELECT domain FROM health_chapters WHERE id = ?")
      .get(cycle!.health_chapter_id) as { domain: string } | undefined;
    expect(chapter?.domain).toBe("reproductive");
    // Migration 54 then archived the source row.
    expect(db.prepare("SELECT id FROM life_events_archive WHERE id = 'le_straggler'").get()).not.toBeUndefined();

    // Re-run from v52: the pre-54 DDL gate recreates an empty life_events; both
    // migrations no-op — still exactly one cycle and one reproductive chapter.
    db.pragma("user_version = 52");
    db.close();
    const db2 = await runMigrations(dbPath);
    expect((db2.prepare("SELECT COUNT(*) AS n FROM ivf_cycles").get() as { n: number }).n).toBe(1);
    expect((db2.prepare("SELECT COUNT(*) AS n FROM health_chapters WHERE domain = 'reproductive'").get() as { n: number }).n).toBe(1);
    db2.close();
  });

  it("creates no reproductive chapter when there are no straggler fertility events", async () => {
    const dbPath = await makeCopy(52);
    const db = await runMigrations(dbPath);
    expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect((db.prepare("SELECT COUNT(*) AS n FROM health_chapters WHERE domain = 'reproductive'").get() as { n: number }).n).toBe(0);
    db.close();
  });
});

// ── Migration 54 ──────────────────────────────────────────────────────────────

describe("migration 54 — retire life_events (catch-up, culture repoint, archive)", () => {
  it("catches up stragglers per kind into their canonical homes, then archives the table", async () => {
    const dbPath = await makeCopy(53);
    const raw = new Database(dbPath);
    raw.exec(`
      INSERT INTO life_events (id, label, start_date, end_date, kind) VALUES
        ('le_cond', 'Straggler condition', '2025-01-01', NULL, 'condition'),
        ('le_med',  'Straggler med',       '2026-01-01', NULL, 'medication'),
        ('le_odd',  'Unknown kind row',    '2026-02-01', NULL, 'mystery');
      INSERT INTO life_events (id, label, start_date, end_date, kind, cycle_phase) VALUES
        ('le_stim', 'ER stray', '2026-01-05', '2026-01-19', 'fertility', 'IVF stim');
    `);
    raw.close();

    const db = await runMigrations(dbPath);
    expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);

    // Per-kind canonical homes.
    expect(db.prepare("SELECT domain FROM health_chapters WHERE id = 'hc_le_le_cond'").get()).toMatchObject({ domain: "condition" });
    expect(db.prepare("SELECT type FROM treatment_records WHERE id = 'tr_le_le_med'").get()).toMatchObject({ type: "medication" });
    expect(db.prepare("SELECT life_event_id FROM ivf_cycles WHERE id = 'ivf_le_le_stim'").get()).toMatchObject({ life_event_id: "le_stim" });

    // Archive holds everything (incl. the homeless unknown-kind row); live table is gone.
    expect((db.prepare("SELECT COUNT(*) AS n FROM life_events_archive").get() as { n: number }).n).toBe(4);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='life_events'").get()).toBeUndefined();
    db.close();
  });

  it("repoints microbiology_cultures → health_chapters, preserving sensitivities; safety net creates a missing chapter", async () => {
    const dbPath = await makeCopy(53, { oldCultureShape: true });
    const raw = new Database(dbPath);
    raw.exec(`
      INSERT INTO life_events (id, label, start_date, end_date, kind) VALUES
        ('le_uti', 'UTI 2024', '2024-05-20', '2024-05-30', 'infection');
      -- NO hc_le_le_uti chapter seeded: (a1) must create it, proving the catch-up +
      -- the 'hc_le_' || life_event_id backfill line up.
      INSERT INTO microbiology_cultures (id, life_event_id, specimen_type, organism_name, growth_result)
        VALUES ('mc_uti', 'le_uti', 'urine', 'E. coli', 'Growth');
      INSERT INTO sensitivity_results (id, culture_id, antibiotic, sensitivity_class) VALUES
        ('sr_1', 'mc_uti', 'Nitrofurantoin', 'S'),
        ('sr_2', 'mc_uti', 'Ciprofloxacin', 'R');
    `);
    raw.close();

    const db = await runMigrations(dbPath);
    const culture = db.prepare("SELECT health_chapter_id FROM microbiology_cultures WHERE id = 'mc_uti'").get() as { health_chapter_id: string };
    expect(culture.health_chapter_id).toBe("hc_le_le_uti");
    expect(db.prepare("SELECT domain, status FROM health_chapters WHERE id = 'hc_le_le_uti'").get())
      .toMatchObject({ domain: "infection", status: "resolved" });
    expect((db.prepare("SELECT COUNT(*) AS n FROM sensitivity_results WHERE culture_id = 'mc_uti'").get() as { n: number }).n).toBe(2);

    // Double-run: no duplicate chapters/cultures, version stays 54.
    db.pragma("user_version = 53");
    db.close();
    const db2 = await runMigrations(dbPath);
    expect(db2.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect((db2.prepare("SELECT COUNT(*) AS n FROM microbiology_cultures").get() as { n: number }).n).toBe(1);
    expect((db2.prepare("SELECT COUNT(*) AS n FROM health_chapters WHERE id = 'hc_le_le_uti'").get() as { n: number }).n).toBe(1);
    db2.close();
  });
});
