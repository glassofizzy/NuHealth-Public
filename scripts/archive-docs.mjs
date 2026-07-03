#!/usr/bin/env node
/**
 * Private versioning for the gitignored process docs (REQUIREMENTS.md, CLAUDE.md,
 * UAT/SPRINT/TESTING notes, docs/). They're deliberately untracked, so git can't
 * recover them if a session mangles one — this snapshots any CHANGED watched file
 * into docs-archive/<name>/<timestamp>-<hash8>.md (docs-archive/ is gitignored too).
 *
 * Runs automatically via the predev/pretest npm hooks; safe to run any time:
 *   node scripts/archive-docs.mjs
 * Change detection is content-hash based — unchanged files are never re-archived.
 * Keeps the 20 most recent snapshots per file. Missing files are skipped silently
 * (so a fresh clone without the private docs works).
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";

const ROOT = process.cwd();
const ARCHIVE = path.join(ROOT, "docs-archive");

/** Watched paths: exact files + one-level globs (prefix*.md). */
const WATCHED = [
  "REQUIREMENTS.md",
  "CLAUDE.md",
  "TESTING.md",
  "UAT_*.md",
  "SPRINT_*.md",
  "docs/*.md",
];

function expand(pattern) {
  if (!pattern.includes("*")) return fs.existsSync(path.join(ROOT, pattern)) ? [pattern] : [];
  const dir = path.dirname(pattern);
  const [prefix, suffix] = path.basename(pattern).split("*");
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs)
    .filter(f => f.startsWith(prefix) && f.endsWith(suffix))
    .map(f => (dir === "." ? f : path.join(dir, f)));
}

let archived = 0;
for (const rel of [...new Set(WATCHED.flatMap(expand))]) {
  const src = path.join(ROOT, rel);
  const content = fs.readFileSync(src);
  const hash = crypto.createHash("sha256").update(content).digest("hex").slice(0, 8);

  // One folder per doc; "/" flattened so docs/TESTING.md → docs__TESTING.md/
  const slot = path.join(ARCHIVE, rel.replaceAll(path.sep, "__"));
  fs.mkdirSync(slot, { recursive: true });

  const snapshots = fs.readdirSync(slot).filter(f => f.endsWith(".md")).sort();
  const latest = snapshots.at(-1);
  if (latest && latest.includes(`-${hash}.md`)) continue; // unchanged since last snapshot

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  fs.writeFileSync(path.join(slot, `${stamp}-${hash}.md`), content);
  archived++;

  for (const old of snapshots.slice(0, Math.max(0, snapshots.length - 19))) {
    fs.unlinkSync(path.join(slot, old)); // keep 20 incl. the one just written
  }
}

if (archived > 0) console.log(`[archive-docs] snapshotted ${archived} changed doc(s) → docs-archive/`);
