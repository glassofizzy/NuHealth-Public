import "server-only";
import { getDb } from "./db";
import { v4 as uuid } from "uuid";
import type {
  TreatmentView, TreatmentCatalog, NewTreatment, TreatmentRecord,
  TreatmentGroup, NewStack, TreatmentStatus, TreatmentType,
} from "./treatmentTypes";
import { pauseLogOf, transitionPauseLog } from "./treatmentTypes";

// ── JSON helpers ──────────────────────────────────────────────────────────────

function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== "string" || !s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

function hydrateView(row: Record<string, unknown>): TreatmentView {
  // Pull the catalog enrichment columns out of the row; surface them as a
  // `catalogProfile` ONLY when the enrichment has been reviewed/approved.
  const { default_side_effects, default_interactions, default_contraindications, catalog_flags, enrichment_reviewed, ...rest } = row;
  const reviewed = enrichment_reviewed === 1;
  return {
    ...(rest as Omit<TreatmentView, "reported_side_effects" | "attributes">),
    reported_side_effects: parseJson(rest.reported_side_effects, [] as string[]),
    attributes: parseJson(rest.attributes, {} as Record<string, unknown>),
    catalogProfile: reviewed ? {
      sideEffects: parseJson(default_side_effects, [] as string[]),
      interactions: parseJson(default_interactions, [] as string[]),
      contraindications: parseJson(default_contraindications, [] as string[]),
      flags: parseJson(catalog_flags, [] as string[]),
    } : null,
  } as TreatmentView;
}

const CATALOG_JOIN_COLS = `c.class AS class, c.name AS catalog_name,
    c.default_side_effects AS default_side_effects,
    c.default_interactions AS default_interactions,
    c.default_contraindications AS default_contraindications,
    c.flags AS catalog_flags, c.enrichment_reviewed AS enrichment_reviewed`;

// ── Reads ─────────────────────────────────────────────────────────────────────

/** All treatment records, each hydrated with its catalog's class + name + (approved) reference profile. */
export function getTreatments(): TreatmentView[] {
  const rows = getDb().prepare(`
    SELECT r.*, ${CATALOG_JOIN_COLS}
    FROM treatment_records r
    LEFT JOIN treatment_catalog c ON c.id = r.catalog_id
    ORDER BY (r.start_date IS NULL), r.start_date DESC, r.created_at DESC
  `).all() as Record<string, unknown>[];
  return rows.map(hydrateView);
}

export function getTreatment(id: string): TreatmentView | null {
  const row = getDb().prepare(`
    SELECT r.*, ${CATALOG_JOIN_COLS}
    FROM treatment_records r
    LEFT JOIN treatment_catalog c ON c.id = r.catalog_id
    WHERE r.id = ?
  `).get(id) as Record<string, unknown> | undefined;
  return row ? hydrateView(row) : null;
}

/**
 * C2 — the user's interventions as legacy-kinded rows for the clinical pipeline
 * (insights narration, `hasActiveEvent` detectors, relationshipAxes, retest,
 * correlation, doctor-prep). Interventions canonically live in `treatment_records`;
 * this maps them onto the `medication|supplement|surgery` kinds those engines
 * expect. `vaccine` (own engine) and `physio` are dropped.
 */
export interface InterventionView {
  id: string;
  label: string;
  kind: "medication" | "supplement" | "surgery";
  type: TreatmentType | null;
  dose: string | null;
  schedule: string | null;
  indication: string | null;
  status: TreatmentStatus | null;
  start_date: string | null;
  end_date: string | null;
  source: "treatment";
}

const TYPE_TO_KIND: Record<string, InterventionView["kind"] | undefined> = {
  medication: "medication", injection: "medication",
  supplement: "supplement", procedure: "surgery",
  // vaccine → handled by the vaccine engine; physio → not a pharmacological intervention
};

export function getActiveInterventions(): InterventionView[] {
  // C5: treatment_records is the sole source — migration 54 folded any remaining
  // life_events stragglers in (tr_le_ rows), so no straggler merge is needed.
  const out: InterventionView[] = [];
  for (const r of getTreatments()) {
    const kind = TYPE_TO_KIND[r.type];
    if (!kind) continue;
    // completed/cancelled with no explicit end_date → closed at onset so callers'
    // end_date active/recency checks correctly treat it as ended.
    const endDate = r.end_date ?? ((r.status === "completed" || r.status === "cancelled")
      ? (r.start_date ?? "2000-01-01") : null);
    out.push({
      id: r.id, label: r.label, kind, type: r.type,
      dose: r.dose, schedule: r.schedule, indication: r.indication,
      status: r.status, start_date: r.start_date, end_date: endDate, source: "treatment",
    });
  }
  return out;
}

export function getCatalog(): TreatmentCatalog[] {
  const rows = getDb().prepare(
    "SELECT * FROM treatment_catalog ORDER BY type, sort_order, name"
  ).all() as Record<string, unknown>[];
  return rows.map(r => ({
    ...(r as Omit<TreatmentCatalog, "default_side_effects" | "default_interactions" | "default_contraindications" | "flags">),
    default_side_effects:      parseJson(r.default_side_effects, [] as string[]),
    default_interactions:      parseJson(r.default_interactions, [] as string[]),
    default_contraindications: parseJson(r.default_contraindications, [] as string[]),
    flags:                     parseJson(r.flags, [] as string[]),
  } as TreatmentCatalog));
}

// ── Writes ──────────────────────────────────────────────────────────────────

/** Reuse a catalog entry matching (type, case-insensitive name), else null. */
function findCatalogId(type: string, name: string): string | null {
  const row = getDb().prepare(
    "SELECT id FROM treatment_catalog WHERE type = ? AND lower(name) = lower(?) LIMIT 1"
  ).get(type, name) as { id: string } | undefined;
  return row?.id ?? null;
}

function createCatalog(type: string, name: string, klass: string | null): string {
  const id = uuid();
  getDb().prepare(
    "INSERT INTO treatment_catalog (id, type, name, class) VALUES (?, ?, ?, ?)"
  ).run(id, type, name, klass);
  return id;
}

/**
 * Find a catalog entry by (type, case-insensitive name) or create it — the same
 * find-or-create `createTreatment` uses, exposed for the Treatment Explorer:
 * explored candidates share the catalog (user-agnostic reference data + its
 * enrichment) without ever touching `treatment_records`.
 */
export function findOrCreateCatalogEntry(type: string, name: string, klass?: string | null): string {
  return findCatalogId(type, name) ?? createCatalog(type, name, klass ?? null);
}

/**
 * Create a treatment record. The catalog entry (reusable definition) is found
 * by (type, name) or created on the fly — so the user's personal formulary
 * builds up as they log treatments.
 */
export function createTreatment(input: NewTreatment): string {
  const db = getDb();
  return db.transaction(() => {
    const klass = input.class ?? null;
    const catalogId = findOrCreateCatalogEntry(input.type, input.name, klass);
    const id = uuid();
    db.prepare(`
      INSERT INTO treatment_records
        (id, catalog_id, group_id, type, label, status, start_date, end_date, dose, schedule, indication, provider, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, catalogId, input.group_id ?? null, input.type, input.name,
      input.status ?? "active",
      input.start_date || null, input.end_date || null,
      input.dose ?? null, input.schedule ?? null,
      input.indication ?? null, input.provider ?? null, input.notes ?? null,
    );
    return id;
  })();
}

const PATCHABLE: (keyof TreatmentRecord)[] = [
  "label", "status", "start_date", "end_date", "dose", "schedule",
  "indication", "provider", "location", "notes", "subtype", "group_id",
];

export function updateTreatmentRecord(
  id: string,
  patch: Partial<Pick<TreatmentRecord, typeof PATCHABLE[number]>>,
): void {
  const fields = (Object.keys(patch) as (keyof TreatmentRecord)[]).filter(f => PATCHABLE.includes(f));

  // Server-owned: when `status` transitions in/out of "paused", maintain the
  // append-only attributes.pause_log. `attributes` is deliberately NOT client-
  // patchable — the pause window is derived from the transition, not hand-written.
  let attributesJson: string | undefined;
  if (typeof patch.status === "string") {
    const cur = getDb().prepare(
      "SELECT status, end_date, attributes FROM treatment_records WHERE id = ?"
    ).get(id) as { status: TreatmentStatus; end_date: string | null; attributes: string | null } | undefined;
    if (cur && cur.status !== patch.status) {
      const attrs = parseJson<Record<string, unknown>>(cur.attributes, {});
      const log = pauseLogOf(attrs);
      const today = new Date().toISOString().slice(0, 10);
      // Close a pause on completion at the course's end date; else close/open at today.
      const closeDate = patch.status === "completed" ? ((patch.end_date ?? cur.end_date) ?? undefined) : undefined;
      const next = transitionPauseLog(log, cur.status, patch.status, today, closeDate);
      if (next !== log) { attrs.pause_log = next; attributesJson = JSON.stringify(attrs); }
    }
  }

  const setParts = fields.map(f => `${f} = ?`);
  // Date inputs submit "" when cleared — store NULL, never empty string
  // (isActivelyTaken and recency checks key on NULL).
  const values: unknown[] = fields.map(f =>
    (f === "start_date" || f === "end_date") ? (patch[f] || null) : (patch[f] ?? null));
  if (attributesJson !== undefined) { setParts.push("attributes = ?"); values.push(attributesJson); }
  if (setParts.length === 0) return;
  getDb().prepare(`UPDATE treatment_records SET ${setParts.join(", ")} WHERE id = ?`).run(...values, id);
}

export function deleteTreatmentRecord(id: string): void {
  // AFTER DELETE trigger purges any entity_links referencing this record.
  getDb().prepare("DELETE FROM treatment_records WHERE id = ?").run(id);
}

export function mergeRecordAttributes(id: string, patch: Record<string, unknown>): void {
  const db = getDb();
  const row = db.prepare("SELECT attributes FROM treatment_records WHERE id = ?").get(id) as { attributes: string | null } | undefined;
  if (!row) return;
  const attrs = parseJson<Record<string, unknown>>(row.attributes, {});
  db.prepare("UPDATE treatment_records SET attributes = ? WHERE id = ?").run(JSON.stringify({ ...attrs, ...patch }), id);
}

// ── Stacks (treatment_groups) ─────────────────────────────────────────────────

export function getStacks(): TreatmentGroup[] {
  return getDb().prepare("SELECT * FROM treatment_groups ORDER BY created_at DESC").all() as TreatmentGroup[];
}

export function createStack(input: NewStack): string {
  const id = uuid();
  getDb().prepare(
    "INSERT INTO treatment_groups (id, type, label, status, notes) VALUES (?, ?, ?, 'active', ?)"
  ).run(id, input.type ?? "stack", input.label, input.notes ?? null);
  return id;
}

const STACK_PATCHABLE = new Set(["label", "status", "start_date", "end_date", "notes", "type"]);

export function updateStack(id: string, patch: Record<string, unknown>): void {
  const fields = Object.keys(patch).filter(k => STACK_PATCHABLE.has(k));
  if (fields.length === 0) return;
  const setClause = fields.map(f => `${f} = ?`).join(", ");
  const values = fields.map(f => patch[f] ?? null);
  getDb().prepare(`UPDATE treatment_groups SET ${setClause} WHERE id = ?`).run(...values, id);
}

export function deleteStack(id: string): void {
  // group_id FK ON DELETE SET NULL ungroups members (they survive standalone);
  // the AFTER DELETE trigger purges any entity_links on the group.
  getDb().prepare("DELETE FROM treatment_groups WHERE id = ?").run(id);
}

/** Bulk-end a stack: complete every still-current member, and mark the stack done.
 *  Returns the number of member records ended. */
export function endStack(id: string, endDate: string): number {
  const db = getDb();
  return db.transaction(() => {
    const res = db.prepare(`
      UPDATE treatment_records
      SET status = 'completed', end_date = COALESCE(end_date, ?)
      WHERE group_id = ? AND status NOT IN ('completed', 'cancelled')
    `).run(endDate, id);
    db.prepare(
      "UPDATE treatment_groups SET status = 'completed', end_date = COALESCE(end_date, ?) WHERE id = ?"
    ).run(endDate, id);
    return res.changes;
  })();
}

