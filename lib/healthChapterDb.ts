import "server-only";
import { getDb, getInfectionEpisode } from "./db";
import { v4 as uuid } from "uuid";
import type { HealthChapter, ChapterView, AllergyExt, NewChapter } from "./healthChapterTypes";

/** Infection chapters surface their culture + antibiotic sensitivity from the
 *  infection episode. C5: the chapter IS the episode — cultures key to the
 *  chapter id directly (no source_life_event indirection). */
function attachInfection(view: ChapterView): ChapterView {
  if (view.domain !== "infection") return view;
  const ep = getInfectionEpisode(view.id);
  if (!ep?.culture) return view;
  view.infection = {
    culture: {
      organism_name: ep.culture.organism_name, specimen_type: ep.culture.specimen_type,
      growth_result: ep.culture.growth_result, viable_count: ep.culture.viable_count,
      viable_count_unit: ep.culture.viable_count_unit, notes: ep.culture.notes,
    },
    sensitivities: ep.sensitivities.map(s => ({ antibiotic: s.antibiotic, sensitivity_class: s.sensitivity_class })),
  };
  return view;
}

/** Reproductive (Fertility) chapters summarize their IVF cycles for the list card;
 *  the chapter itself routes to the full-page /ivf (S6). */
function attachReproductive(view: ChapterView): ChapterView {
  if (view.domain !== "reproductive") return view;
  const cycles = getDb().prepare(
    "SELECT name, status FROM ivf_cycles WHERE health_chapter_id = ? ORDER BY start_date DESC"
  ).all(view.id) as { name: string; status: string }[];
  view.reproductive = {
    cycle_count: cycles.length,
    latest_status: cycles[0]?.status ?? null,
    latest_name: cycles[0]?.name ?? null,
  };
  return view;
}

function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== "string" || !s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

function hydrate(row: Record<string, unknown>): HealthChapter {
  return {
    ...(row as Omit<HealthChapter, "attributes">),
    attributes: parseJson(row.attributes, {} as Record<string, unknown>),
  } as HealthChapter;
}
function hydrateAllergy(row: Record<string, unknown>): AllergyExt {
  return { ...(row as Omit<AllergyExt, "avoid_flags">), avoid_flags: parseJson(row.avoid_flags, [] as string[]) } as AllergyExt;
}

// ── Reads ─────────────────────────────────────────────────────────────────────

/** Top-level chapters (parent_id NULL), each hydrated with allergy ext + child episodes. */
export function getChapters(): ChapterView[] {
  const db = getDb();
  const all = db.prepare(
    "SELECT * FROM health_chapters ORDER BY (start_date IS NULL), start_date DESC, created_at DESC"
  ).all() as Record<string, unknown>[];
  const allergyBy = new Map<string, AllergyExt>();
  for (const a of db.prepare("SELECT * FROM allergy_ext").all() as Record<string, unknown>[]) {
    allergyBy.set(a.health_chapter_id as string, hydrateAllergy(a));
  }
  const childrenBy = new Map<string, HealthChapter[]>();
  for (const r of all) {
    const pid = r.parent_id as string | null;
    if (pid) (childrenBy.get(pid) ?? childrenBy.set(pid, []).get(pid)!).push(hydrate(r));
  }
  return all.filter(r => !r.parent_id).map(r => attachReproductive(attachInfection({
    ...hydrate(r),
    allergy: allergyBy.get(r.id as string) ?? null,
    episodes: childrenBy.get(r.id as string) ?? [],
  })));
}

export function getChapter(id: string): ChapterView | null {
  const db = getDb();
  const row = db.prepare("SELECT * FROM health_chapters WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const allergy = db.prepare("SELECT * FROM allergy_ext WHERE health_chapter_id = ?").get(id) as Record<string, unknown> | undefined;
  const episodes = db.prepare("SELECT * FROM health_chapters WHERE parent_id = ? ORDER BY (start_date IS NULL), start_date DESC").all(id) as Record<string, unknown>[];
  return attachReproductive(attachInfection({ ...hydrate(row), allergy: allergy ? hydrateAllergy(allergy) : null, episodes: episodes.map(hydrate) }));
}

// ── Writes ──────────────────────────────────────────────────────────────────

export function createChapter(input: NewChapter): string {
  const db = getDb();
  return db.transaction(() => {
    const id = uuid();
    db.prepare(`
      INSERT INTO health_chapters
        (id, domain, subtype, parent_id, label, status, start_date, end_date, severity, provider, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, input.domain, input.subtype ?? null, input.parent_id ?? null, input.label,
      input.status ?? "active", input.start_date ?? null, input.end_date ?? null,
      input.severity ?? null, input.provider ?? null, input.notes ?? null,
    );
    if (input.domain === "allergy") {
      db.prepare(`INSERT INTO allergy_ext (health_chapter_id, allergen, reaction_type, severity) VALUES (?, ?, ?, ?)`)
        .run(id, input.allergen ?? null, input.reaction_type ?? null, input.severity ?? null);
    }
    return id;
  })();
}

const PATCHABLE = new Set(["label", "domain", "subtype", "status", "start_date", "end_date", "severity", "provider", "notes", "parent_id"]);
const ALLERGY_FIELDS = new Set(["allergen", "reaction_type"]);

export function updateChapter(id: string, patch: Record<string, unknown>): void {
  const db = getDb();
  db.transaction(() => {
    const fields = Object.keys(patch).filter(k => PATCHABLE.has(k));
    if (fields.length) {
      const setClause = fields.map(f => `${f} = ?`).join(", ");
      // Date inputs submit "" when cleared — store NULL, never empty string
      // (activeness checks and open-window logic key on NULL).
      const values = fields.map(f =>
        (f === "start_date" || f === "end_date") ? (patch[f] || null) : (patch[f] ?? null));
      db.prepare(`UPDATE health_chapters SET ${setClause} WHERE id = ?`).run(...values, id);
    }
    // Upsert allergy ext when allergy fields are present.
    const aFields = Object.keys(patch).filter(k => ALLERGY_FIELDS.has(k));
    if (aFields.length) {
      const exists = db.prepare("SELECT 1 FROM allergy_ext WHERE health_chapter_id = ?").get(id);
      if (!exists) db.prepare("INSERT INTO allergy_ext (health_chapter_id) VALUES (?)").run(id);
      const setClause = aFields.map(f => `${f} = ?`).join(", ");
      const values = aFields.map(f => patch[f] ?? null);
      db.prepare(`UPDATE allergy_ext SET ${setClause} WHERE health_chapter_id = ?`).run(...values, id);
    }
  })();
}

export function deleteChapter(id: string): void {
  // allergy_ext cascades; child episodes' parent_id is set NULL (they survive); entity_links purged by trigger.
  getDb().prepare("DELETE FROM health_chapters WHERE id = ?").run(id);
}
