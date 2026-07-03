/**
 * Pre-migration backup guardrail — before any pending migration mutates a real
 * DB, migrate() snapshots the file into <db-dir>/backups/pre-migration-v<N>-*.db.
 * Tests opt in via PREMIGRATION_BACKUP=1 (normally TEST_DB_PATH skips the hook).
 */

import Database from "better-sqlite3";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

const originalTestDbPath = process.env.TEST_DB_PATH;
let tempDir: string | null = null;

afterEach(() => {
  process.env.TEST_DB_PATH = originalTestDbPath;
  delete process.env.PREMIGRATION_BACKUP;
  vi.resetModules();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

describe("pre-migration backup guardrail", () => {
  it("snapshots the DB before pending migrations run; no snapshot when already current", async () => {
    // Materialise + checkpoint the shared test DB, then copy it (WAL-safe).
    vi.resetModules();
    const { getDb } = await import("../db");
    getDb().pragma("wal_checkpoint(TRUNCATE)");
    vi.resetModules();

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-backup-"));
    const dbPath = path.join(tempDir, "biomarkers.db");
    fs.copyFileSync(originalTestDbPath!, dbPath);
    const raw = new Database(dbPath);
    const current = raw.pragma("user_version", { simple: true }) as number;
    raw.pragma(`user_version = ${current - 1}`); // one pending migration
    raw.close();

    process.env.TEST_DB_PATH = dbPath;
    process.env.PREMIGRATION_BACKUP = "1";
    const db2 = (await import("../db")).getDb();
    expect(db2.pragma("user_version", { simple: true })).toBe(current);

    const backupDir = path.join(tempDir, "backups");
    const snaps = fs.readdirSync(backupDir)
      .filter(f => f.startsWith(`pre-migration-v${current - 1}-`) && f.endsWith(".db"));
    expect(snaps).toHaveLength(1);
    // The snapshot captured the PRE-migration state.
    const snap = new Database(path.join(backupDir, snaps[0]), { readonly: true });
    expect(snap.pragma("user_version", { simple: true })).toBe(current - 1);
    snap.close();
    db2.close();

    // Re-open at current version: no pending migrations → no new snapshot.
    vi.resetModules();
    (await import("../db")).getDb();
    const all = fs.readdirSync(backupDir).filter(f => f.startsWith("pre-migration-") && f.endsWith(".db"));
    expect(all).toHaveLength(1);
  });
});
