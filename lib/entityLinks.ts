import "server-only";
import { getDb, getUserProfile, resolveRanges, computeStatus, getResultsForBiomarker } from "./db";
import { v4 as uuid } from "uuid";
import type { BiomarkerChip, LinkView, LinkStatus } from "./entityLinkTypes";

// Polymorphic endpoint type → real table (for assertLinkable).
const TABLE_FOR: Record<string, string> = {
  treatment_record: "treatment_records",
  treatment_catalog: "treatment_catalog",
  treatment_group: "treatment_groups",
  health_chapter: "health_chapters",
  biomarker: "biomarkers",
};

/** Integrity guard — SQLite can't FK a polymorphic column, so every write passes through here. */
export function assertLinkable(type: string, id: string): boolean {
  const table = TABLE_FOR[type];
  if (!table) return false;
  return !!getDb().prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);
}

export function createLink(input: {
  source_type: string; source_id: string; target_type: string; target_id: string;
  relation: string; role?: string | null; note?: string | null; source?: string;
}): string {
  if (!assertLinkable(input.source_type, input.source_id)) throw new Error(`unlinkable source ${input.source_type}/${input.source_id}`);
  if (!assertLinkable(input.target_type, input.target_id)) throw new Error(`unlinkable target ${input.target_type}/${input.target_id}`);
  const db = getDb();
  const existing = db.prepare(
    `SELECT id FROM entity_links WHERE source_type=? AND source_id=? AND target_type=? AND target_id=? AND relation=?`
  ).get(input.source_type, input.source_id, input.target_type, input.target_id, input.relation) as { id: string } | undefined;
  if (existing) return existing.id; // UNIQUE edge — idempotent
  const id = uuid();
  db.prepare(`INSERT INTO entity_links
    (id, source_type, source_id, target_type, target_id, relation, role, source, note)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    id, input.source_type, input.source_id, input.target_type, input.target_id,
    input.relation, input.role ?? null, input.source ?? "user", input.note ?? null,
  );
  return id;
}

export function deleteLink(id: string): void {
  getDb().prepare("DELETE FROM entity_links WHERE id = ?").run(id);
}

// ── Biomarker before→after chip (from live test_results; the canonical status path) ──
const RANK: Record<LinkStatus, number> = { atrisk: 0, borderline: 1, optimal: 2 };

function statusFor(biomarkerId: string, value: number, cyclePhase: string | null, date: string | null,
  qualitative: string | null, op: string | null): LinkStatus | null {
  const profile = getUserProfile();
  const sex = profile?.sex ?? null;
  const age = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;
  const range = resolveRanges(biomarkerId, cyclePhase, date, sex, age);
  if (!range) return null;
  const bioQual = getDb().prepare("SELECT qualitative_expected FROM biomarkers WHERE id = ?")
    .get(biomarkerId) as { qualitative_expected: string | null } | undefined;
  return computeStatus(value, { ...range, qualitative_expected: bioQual?.qualitative_expected ?? null }, qualitative, op);
}

/** Baseline (reading on/before `sinceDate`, else earliest) → current (latest). Color by status movement. */
export function getBiomarkerChip(biomarkerId: string, sinceDate?: string | null): BiomarkerChip | null {
  const bio = getDb().prepare("SELECT name, unit FROM biomarkers WHERE id = ?")
    .get(biomarkerId) as { name: string; unit: string | null } | undefined;
  if (!bio) return null;
  const empty: BiomarkerChip = {
    biomarker_id: biomarkerId, name: bio.name, unit: bio.unit,
    baseline: null, current: null, baseline_status: null, current_status: null, direction: "flat", trend: "flat",
  };
  const history = getResultsForBiomarker(biomarkerId); // ASC by report_date
  if (history.length === 0) return empty;

  const current = history[history.length - 1];
  let baseline = history[0];
  if (sinceDate) {
    const before = history.filter(h => h.report_date <= sinceDate);
    if (before.length) baseline = before[before.length - 1];
  }
  const sameReading = baseline.report_date === current.report_date && baseline.value === current.value;
  const curStatus = statusFor(biomarkerId, current.value, current.cycle_phase ?? null, current.report_date, current.qualitative_result ?? null, current.value_operator ?? null);
  const baseStatus = sameReading ? null : statusFor(biomarkerId, baseline.value, baseline.cycle_phase ?? null, baseline.report_date, baseline.qualitative_result ?? null, baseline.value_operator ?? null);

  const direction: BiomarkerChip["direction"] = sameReading || current.value === baseline.value ? "flat" : current.value > baseline.value ? "up" : "down";
  let trend: BiomarkerChip["trend"] = "flat";
  if (!sameReading && curStatus && baseStatus) {
    const d = RANK[curStatus] - RANK[baseStatus];
    trend = d > 0 ? "improved" : d < 0 ? "worse" : "flat";
  }
  return {
    biomarker_id: biomarkerId, name: bio.name, unit: bio.unit,
    baseline: sameReading ? null : baseline.value, current: current.value,
    baseline_status: baseStatus, current_status: curStatus, direction, trend,
  };
}

interface RawLink {
  id: string; source_type: string; source_id: string; target_type: string; target_id: string;
  relation: string; role: string | null;
}

/** All edges touching (type,id), resolved to the "other" endpoint (+ chip when it's a biomarker). */
export function getEntityLinks(type: string, id: string, sinceDate?: string | null): LinkView[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT id, source_type, source_id, target_type, target_id, relation, role FROM entity_links
     WHERE (source_type=? AND source_id=?) OR (target_type=? AND target_id=?)`
  ).all(type, id, type, id) as RawLink[];

  return rows.map(r => {
    const isSource = r.source_type === type && r.source_id === id;
    const other_type = isSource ? r.target_type : r.source_type;
    const other_id = isSource ? r.target_id : r.source_id;
    let other_label = other_id;
    let chip: BiomarkerChip | null = null;
    if (other_type === "biomarker") {
      chip = getBiomarkerChip(other_id, sinceDate);
      other_label = chip?.name ?? other_id;
    } else if (other_type === "health_chapter") {
      other_label = (db.prepare("SELECT label FROM health_chapters WHERE id=?").get(other_id) as { label: string } | undefined)?.label ?? other_id;
    } else if (other_type === "treatment_record") {
      other_label = (db.prepare("SELECT label FROM treatment_records WHERE id=?").get(other_id) as { label: string } | undefined)?.label ?? other_id;
    }
    return { id: r.id, relation: r.relation, role: r.role, other_type, other_id, other_label, chip };
  });
}
