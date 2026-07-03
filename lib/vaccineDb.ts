import "server-only";
import { getDb, getUserProfile, getLatestResults } from "./db";
import { getChapters } from "./healthChapterDb";
import { v4 as uuid } from "uuid";
import { vaxStatus, dosesFor, deriveActiveConditions } from "./vaccineEngine";
import type {
  Vaccine as RawVaccine, VaccineDose as RawVaccineDose, BiomarkerEvidenceItem,
  ActiveCondition,
} from "./vaccineEngine";
export type {
  Vaccine, VaccineGuideline, VaccineSchedule, VaccineDose,
  VaccineBiomarkerLink, VaccineConditionRule, NewDose,
} from "./vaccineTypes";
export { getUserGuidelineId } from "./vaccineTypes";
import { getUserGuidelineId } from "./vaccineTypes";
import type {
  Vaccine, VaccineGuideline, VaccineSchedule, VaccineDose,
  VaccineBiomarkerLink, VaccineConditionRule, NewDose,
} from "./vaccineTypes";

// ── JSON helpers ──────────────────────────────────────────────────────────────

function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

function hydrateVaccine(row: Record<string, unknown>): Vaccine {
  return {
    ...(row as Omit<Vaccine, "diseases" | "side_effects" | "interactions" | "contraindications" | "flags_contraindicated">),
    diseases:             parseJson(row.diseases as string, []),
    side_effects:         parseJson(row.side_effects as string, []),
    interactions:         parseJson(row.interactions as string, []),
    contraindications:    parseJson(row.contraindications as string, []),
    flags_contraindicated: parseJson(row.flags_contraindicated as string, []),
  } as Vaccine;
}

function hydrateDose(row: Record<string, unknown>): VaccineDose {
  return {
    ...(row as Omit<VaccineDose, "effects" | "flagged">),
    effects: parseJson(row.effects as string, []),
    flagged: parseJson(row.flagged as string, []),
  } as VaccineDose;
}

function hydrateRule(row: Record<string, unknown>): VaccineConditionRule {
  return {
    ...(row as Omit<VaccineConditionRule, "flags">),
    flags: parseJson(row.flags as string, []),
  } as VaccineConditionRule;
}

// ── Read helpers ──────────────────────────────────────────────────────────────

export function getVaccines(): Vaccine[] {
  return (getDb().prepare("SELECT * FROM vaccines ORDER BY sort_order, name").all() as Record<string, unknown>[]).map(hydrateVaccine);
}

export function getGuidelines(): VaccineGuideline[] {
  return getDb().prepare("SELECT * FROM vaccine_guidelines ORDER BY id").all() as VaccineGuideline[];
}

export function getSchedules(guidelineId: string): VaccineSchedule[] {
  return getDb().prepare("SELECT * FROM vaccine_schedules WHERE guideline_id = ?").all(guidelineId) as VaccineSchedule[];
}

export function getDoses(): VaccineDose[] {
  return (getDb().prepare("SELECT * FROM vaccine_doses ORDER BY date DESC").all() as Record<string, unknown>[]).map(hydrateDose);
}

export function getDosesForVaccine(vaccineId: string): VaccineDose[] {
  return (getDb().prepare("SELECT * FROM vaccine_doses WHERE vaccine_id = ? ORDER BY date DESC").all(vaccineId) as Record<string, unknown>[]).map(hydrateDose);
}

export function getBiomarkerLinks(vaccineId?: string): VaccineBiomarkerLink[] {
  if (vaccineId) {
    return getDb().prepare("SELECT * FROM vaccine_biomarker_links WHERE vaccine_id = ?").all(vaccineId) as VaccineBiomarkerLink[];
  }
  return getDb().prepare("SELECT * FROM vaccine_biomarker_links").all() as VaccineBiomarkerLink[];
}

export function getConditionRules(): VaccineConditionRule[] {
  return (getDb().prepare("SELECT * FROM vaccine_condition_rules").all() as Record<string, unknown>[]).map(hydrateRule);
}

/**
 * The user's ACTIVE conditions for the contraindication engine — sourced from
 * health_chapters, where conditions/allergies/infections canonically live
 * (life_events retired in C5). Consumed by GET /api/vaccinations →
 * useVaccineData → vaxContraindications.
 */
export function getActiveConditions(): ActiveCondition[] {
  // C5: health_chapters is the sole source — life_events is retired. The engine
  // keeps its (lifeEvents, chapters) signature so its pure tests stand.
  const chapters = getChapters().map(c => ({
    id: c.id, domain: c.domain, label: c.label, status: c.status,
    start_date: c.start_date, end_date: c.end_date,
    allergen: c.allergy?.allergen ?? null,
    source_life_event: (c.attributes as Record<string, unknown> | undefined)?.source_life_event as string | null ?? null,
  }));
  return deriveActiveConditions([], chapters, new Date());
}

// ── Write helpers ─────────────────────────────────────────────────────────────

export function addDose(dose: NewDose): string {
  const id = uuid();
  getDb().prepare(`
    INSERT INTO vaccine_doses
      (id,vaccine_id,dose_num,date,brand,location,provider,lot_number,file_path,file_hash,effects,flagged)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    id, dose.vaccine_id, dose.dose_num ?? null, dose.date,
    dose.brand ?? null, dose.location ?? null, dose.provider ?? null,
    dose.lot_number ?? null, dose.file_path ?? null, dose.file_hash ?? null,
    JSON.stringify(dose.effects ?? []), JSON.stringify(dose.flagged ?? []),
  );
  return id;
}

export function updateDose(id: string, patch: Partial<Omit<VaccineDose, "id" | "created_at">>): void {
  const fields = Object.keys(patch) as (keyof typeof patch)[];
  if (fields.length === 0) return;
  const setClause = fields.map(f => `${f} = ?`).join(", ");
  const values = fields.map(f => {
    const v = patch[f];
    if (f === "effects" || f === "flagged") return JSON.stringify(v ?? []);
    return v ?? null;
  });
  getDb().prepare(`UPDATE vaccine_doses SET ${setClause} WHERE id = ?`).run(...values, id);
}

export function deleteDose(id: string): void {
  getDb().prepare("DELETE FROM vaccine_doses WHERE id = ?").run(id);
}

// ── Vaccine CRUD (CMS) ──────────────────────────────────────────────────────────

export function deleteVaccine(id: string): void {
  // ON DELETE CASCADE cleans schedules, biomarker links, and doses.
  getDb().prepare("DELETE FROM vaccines WHERE id = ?").run(id);
}

// ── Schedule CRUD (CMS) ─────────────────────────────────────────────────────────

export function addSchedule(s: {
  vaccine_id: string; guideline_id: string;
  doses: number | null; booster_months: number | null;
  age_min: number | null; age_max: number | null; note: string | null;
}): string {
  const id = uuid();
  getDb().prepare(`
    INSERT INTO vaccine_schedules (id,vaccine_id,guideline_id,doses,booster_months,age_min,age_max,note)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(vaccine_id,guideline_id) DO UPDATE SET
      doses=excluded.doses, booster_months=excluded.booster_months,
      age_min=excluded.age_min, age_max=excluded.age_max, note=excluded.note
  `).run(
    id, s.vaccine_id, s.guideline_id,
    s.doses ?? null, s.booster_months ?? null,
    s.age_min ?? null, s.age_max ?? null, s.note ?? null,
  );
  return id;
}

export function updateSchedule(id: string, patch: Partial<Omit<VaccineSchedule, "id" | "vaccine_id" | "guideline_id">>): void {
  const fields = Object.keys(patch) as (keyof typeof patch)[];
  if (fields.length === 0) return;
  const setClause = fields.map(f => `${f} = ?`).join(", ");
  const values = fields.map(f => patch[f] ?? null);
  getDb().prepare(`UPDATE vaccine_schedules SET ${setClause} WHERE id = ?`).run(...values, id);
}

export function deleteSchedule(id: string): void {
  getDb().prepare("DELETE FROM vaccine_schedules WHERE id = ?").run(id);
}

// ── Biomarker link CRUD (CMS) ───────────────────────────────────────────────────

export function addBiomarkerLink(link: {
  vaccine_id: string; biomarker_id: string;
  role: VaccineBiomarkerLink["role"]; note: string | null;
}): string {
  const id = uuid();
  getDb().prepare(`
    INSERT INTO vaccine_biomarker_links (id,vaccine_id,biomarker_id,role,note)
    VALUES (?,?,?,?,?)
    ON CONFLICT(vaccine_id,biomarker_id) DO UPDATE SET role=excluded.role, note=excluded.note
  `).run(id, link.vaccine_id, link.biomarker_id, link.role, link.note ?? null);
  return id;
}

export function updateBiomarkerLink(id: string, patch: { role?: VaccineBiomarkerLink["role"]; note?: string | null }): void {
  const fields = Object.keys(patch) as (keyof typeof patch)[];
  if (fields.length === 0) return;
  const setClause = fields.map(f => `${f} = ?`).join(", ");
  const values = fields.map(f => patch[f] ?? null);
  getDb().prepare(`UPDATE vaccine_biomarker_links SET ${setClause} WHERE id = ?`).run(...values, id);
}

export function deleteBiomarkerLink(id: string): void {
  getDb().prepare("DELETE FROM vaccine_biomarker_links WHERE id = ?").run(id);
}

/** Reverse lookup for the Biomarker CMS: which vaccines reference this biomarker. */
export function getVaccineLinksForBiomarker(biomarkerId: string): {
  id: string; vaccine_id: string; vaccine_name: string;
  role: VaccineBiomarkerLink["role"]; note: string | null;
}[] {
  return getDb().prepare(`
    SELECT l.id, l.vaccine_id, v.name AS vaccine_name, l.role, l.note
    FROM vaccine_biomarker_links l
    JOIN vaccines v ON v.id = l.vaccine_id
    WHERE l.biomarker_id = ?
    ORDER BY v.sort_order, v.name
  `).all(biomarkerId) as {
    id: string; vaccine_id: string; vaccine_name: string;
    role: VaccineBiomarkerLink["role"]; note: string | null;
  }[];
}

// ── Sprint 24-V: vaccine-aware insights context ───────────────────────────────

// vaccineDb returns hydrated types (parsed JSON arrays); the pure engine in
// vaccineEngine.ts works on the raw row shape (JSON still stringified). Mirror
// the converters used in VaccinationsClient so we can reuse vaxStatus/dosesFor.
function toRawVaccine(v: Vaccine): RawVaccine {
  return {
    ...v,
    diseases: JSON.stringify(v.diseases),
    side_effects: JSON.stringify(v.side_effects),
    interactions: JSON.stringify(v.interactions),
    contraindications: JSON.stringify(v.contraindications),
    flags_contraindicated: JSON.stringify(v.flags_contraindicated),
    about: v.about ?? null,
    formulation: v.formulation ?? null,
  };
}
function toRawDose(d: VaccineDose): RawVaccineDose {
  return { ...d, effects: JSON.stringify(d.effects), flagged: JSON.stringify(d.flagged) };
}

/**
 * Compact immunization context for the insights pipeline (Sprint 24-V).
 * Returns a short, self-describing text block covering:
 *   - overdue vaccines for the user's guideline
 *   - doses received in the past 90 days (with the transient-response guardrail)
 *   - immunity-linked biomarkers below their protective threshold (titerLow)
 * Empty string when there is nothing immunization-relevant to report, or when the
 * vaccine tables are absent (older DBs) — insights generation must never break on it.
 */
export function getVaccineContextForInsights(): string {
  try {
    const vaccines = getVaccines();
    if (vaccines.length === 0) return "";

    const profile = getUserProfile();
    const guidelineId = getUserGuidelineId(profile);
    const schedules = getSchedules(guidelineId);
    const scheduleByVaccine = new Map(schedules.map(s => [s.vaccine_id, s]));
    const allDoses = getDoses();
    const today = new Date();
    const userAge = profile?.birth_year ? today.getFullYear() - profile.birth_year : 0;

    // Per-vaccine immunity evidence — mirrors GET /api/vaccinations: latest result
    // per immunity-linked biomarker, status recomputed by getLatestResults().
    const immunityLinks = getBiomarkerLinks().filter(l => l.role === "immunity");
    const evidenceByVaccine: Record<string, Record<string, BiomarkerEvidenceItem>> = {};
    try {
      const latestByBio = new Map(getLatestResults().map(r => [r.biomarker_id, r]));
      for (const link of immunityLinks) {
        const r = latestByBio.get(link.biomarker_id);
        if (!r) continue;
        (evidenceByVaccine[link.vaccine_id] ??= {})[link.biomarker_id] = {
          status: (r.status as "optimal" | "borderline" | "atrisk" | null) ?? null,
          value: r.value,
          qualitativeResult: r.qualitative_result ?? null,
          resultDate: r.report_date,
          biomarkerName: r.biomarker_name,
          unit: r.unit ?? null,
        };
      }
    } catch (evidenceErr) {
      console.error("[getVaccineContextForInsights] evidence build failed:", evidenceErr);
      // Non-fatal — proceed with dose-only status.
    }

    const rawDoses = allDoses.map(toRawDose);
    const overdue: string[] = [];
    const titerLow: string[] = [];
    for (const v of vaccines) {
      const schedule = scheduleByVaccine.get(v.id) ?? null;
      const status = vaxStatus(
        toRawVaccine(v), schedule, dosesFor(v.id, rawDoses), today, userAge, evidenceByVaccine[v.id],
      );
      if (status.state === "overdue") overdue.push(`${v.name} (${status.detail})`);
      if (status.titerLow) titerLow.push(`${v.name}: ${status.detail}`);
    }

    // Doses received in the past 90 days, most recent first.
    const cutoff = new Date(today);
    cutoff.setDate(cutoff.getDate() - 90);
    const cutoffISO = cutoff.toISOString().slice(0, 10);
    const vaccineNameById = new Map(vaccines.map(v => [v.id, v.name]));
    const recentDoses = allDoses
      .filter(d => d.date >= cutoffISO)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .map(d => `${vaccineNameById.get(d.vaccine_id) ?? d.vaccine_id} (${d.date})`);

    if (overdue.length === 0 && titerLow.length === 0 && recentDoses.length === 0) return "";

    const lines: string[] = ["[Immunization status]"];
    if (recentDoses.length > 0) {
      lines.push(
        "NOTE: A transient rise in inflammatory markers (CRP, WBC, ESR) within ~7 days of a dose is an expected vaccine response — do NOT flag it as a concerning inflammatory pattern.",
      );
    }
    if (overdue.length > 0) lines.push(`Overdue vaccines: ${overdue.join("; ")}`);
    if (recentDoses.length > 0) lines.push(`Doses in the past 90 days: ${recentDoses.join("; ")}`);
    if (titerLow.length > 0) lines.push(`Immunity markers below protective threshold: ${titerLow.join("; ")}`);
    return lines.join("\n");
  } catch (err) {
    console.error("[getVaccineContextForInsights] failed:", err);
    return "";
  }
}
