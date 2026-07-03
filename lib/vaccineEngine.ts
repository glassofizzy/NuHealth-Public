// Raw DB row types — JSON array fields are still strings as returned by SQLite.
// vaccineDb.ts provides hydrated versions (parsed arrays) for UI consumption.

export interface Vaccine {
  id: string;
  name: string;
  abbr: string | null;
  type: "live" | "inactivated" | "mrna" | "subunit" | "toxoid" | "unknown";
  diseases: string | null;
  about: string | null;
  formulation: string | null;
  side_effects: string | null;
  interactions: string | null;
  contraindications: string | null;
  flags_contraindicated: string | null; // JSON string[] | null
  sort_order: number;
  created_at?: string;
}

export interface VaccineSchedule {
  id: string;
  vaccine_id: string;
  guideline_id: string;
  doses: number | null;
  booster_months: number | null;
  age_min: number | null;
  age_max: number | null;
  note: string | null;
}

export interface VaccineDose {
  id: string;
  vaccine_id: string;
  dose_num: number | null;
  date: string;
  brand: string | null;
  location: string | null;
  provider: string | null;
  lot_number: string | null;
  file_path: string | null;
  file_hash: string | null;
  effects: string | null;  // JSON string[]
  flagged: string | null;  // JSON string[]
  created_at: string;
}

export interface ConditionRule {
  id: string;
  life_event_kind: string | null;
  label_pattern: string | null;
  flags: string; // JSON string[]
  description: string | null;
}

export interface ActiveCondition {
  id: string;
  kind: string;
  label: string;
  start_date: string;
  end_date: string | null;
}

// ── Output types ──────────────────────────────────────────────────────────────

export type VaxState = "complete" | "due" | "overdue" | "na";

export interface BiomarkerEvidenceItem {
  // Status is computed by the app's own computeStatus (optimal | borderline | atrisk).
  status: "optimal" | "borderline" | "atrisk" | null;
  value: number | null;
  qualitativeResult: string | null; // e.g. "Reactive", "Non Reactive", "Positive"
  resultDate: string | null;        // YYYY-MM-DD report date of this result
  biomarkerName: string;
  unit?: string | null;
}

export interface VaxStatusResult {
  state: VaxState;
  label: string;
  detail: string;
  given: number;
  required: number | null;
  lastDate: string | null;
  nextDue: string | null;
  titerLow?: boolean;
  antibodyDetected?: boolean; // true when serology confirms immunity
  serologyMarker?: string;    // biomarker driving an equivocal/low serology flag
}

export interface VaxGuidance {
  cadence: string;
  who: string;
  sexNote: string | null;
  serology: string | null;
}

export interface ContraFlag {
  vaccine: Vaccine;
  condition: ActiveCondition;
  severity: "block" | "encourage";
  message: string;
}

// ── Pure helpers ──────────────────────────────────────────────────────────────

export function monthsBetween(a: string, b: Date): number {
  const d = new Date(a);
  return (b.getFullYear() - d.getFullYear()) * 12 + (b.getMonth() - d.getMonth());
}

/** Returns doses for a specific vaccine, sorted oldest-first. */
export function dosesFor(vaccineId: string, allDoses: VaccineDose[]): VaccineDose[] {
  return allDoses
    .filter(d => d.vaccine_id === vaccineId)
    .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
}

// ── Status engine ─────────────────────────────────────────────────────────────

// Qualitative positive/negative signals (case-insensitive substring match)
const QUALITATIVE_POSITIVE = ["reactive", "positive", "detected", "present", "immune"];
const QUALITATIVE_NEGATIVE = ["non reactive", "non-reactive", "negative", "not detected", "absent"];

type MarkerState = "immune" | "equivocal" | "low";

/** Classify a single immunity marker's latest result. Qualitative string wins over
 *  computed status; "non reactive" is checked before "reactive" (substring overlap). */
function markerState(ev: BiomarkerEvidenceItem): MarkerState | null {
  const q = (ev.qualitativeResult ?? "").toLowerCase().trim();
  if (q) {
    if (QUALITATIVE_NEGATIVE.some(n => q.includes(n))) return "low";
    if (QUALITATIVE_POSITIVE.some(p => q.includes(p))) return "immune";
  }
  if (ev.status === "optimal") return "immune";
  if (ev.status === "borderline") return "equivocal";
  if (ev.status === "atrisk") return "low";
  return null;
}

interface SerologyVerdict {
  antibodyDetected: boolean;        // a current result confirms immunity
  attention: "equivocal" | "low" | null; // a current result needs a booster/re-test
  marker: string | null;            // biomarker name driving `attention`
  value: number | null;
  unit: string | null;
}

/** Aggregate the vaccine's immunity markers. A result only counts as current evidence
 *  when dated on/after the last dose (or when there are no doses). Pre-dose results are
 *  stale and ignored. Priority for attention: low > equivocal > immune. */
function evalBiomarkerEvidence(
  evidence: Record<string, BiomarkerEvidenceItem>,
  lastDate: string | null,
): SerologyVerdict {
  let antibodyDetected = false;
  let attention: "equivocal" | "low" | null = null;
  let marker: string | null = null;
  let value: number | null = null;
  let unit: string | null = null;

  for (const ev of Object.values(evidence)) {
    const st = markerState(ev);
    if (!st) continue;
    // Stale: result predates the last dose → not current evidence.
    const isCurrent = !lastDate || (ev.resultDate != null && ev.resultDate >= lastDate);
    if (!isCurrent) continue;

    if (st === "immune") {
      antibodyDetected = true;
    } else if (st === "low") {
      // low outranks any existing equivocal
      if (attention !== "low") { attention = "low"; marker = ev.biomarkerName; value = ev.value; unit = ev.unit ?? null; }
    } else if (st === "equivocal") {
      if (attention === null) { attention = "equivocal"; marker = ev.biomarkerName; value = ev.value; unit = ev.unit ?? null; }
    }
  }
  return { antibodyDetected, attention, marker, value, unit };
}

function serologyDetail(attention: "equivocal" | "low", marker: string, value: number | null, unit: string | null): string {
  const v = value != null ? ` (${value}${unit ? ` ${unit}` : ""})` : "";
  return attention === "low"
    ? `${marker} below protective level${v} — booster may be needed`
    : `${marker} equivocal${v} — re-test to confirm immunity`;
}

export function vaxStatus(
  vaccine: Vaccine,
  schedule: VaccineSchedule | null,
  doses: VaccineDose[],
  today: Date,
  userAge: number,
  biomarkerEvidence?: Record<string, BiomarkerEvidenceItem>,
): VaxStatusResult {
  // doses is pre-filtered by the caller; sort oldest-first to find lastDate easily
  const myDoses = [...doses].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const given = myDoses.length;
  const lastDate = myDoses[given - 1]?.date ?? null; // most recent = last element
  void vaccine;

  // Age gating
  if (schedule) {
    if (schedule.age_min != null && userAge < schedule.age_min) {
      return {
        state: "na",
        label: `N/A until age ${schedule.age_min}`,
        detail: `Recommended from age ${schedule.age_min}`,
        given, required: schedule.doses, lastDate, nextDue: null,
      };
    }
    if (schedule.age_max != null && userAge > schedule.age_max && given === 0) {
      return {
        state: "na",
        label: `N/A (max age ${schedule.age_max})`,
        detail: `Recommended up to age ${schedule.age_max}`,
        given, required: schedule.doses, lastDate, nextDue: null,
      };
    }
  }

  // Serology override. Only results dated on/after the last dose count as current
  // evidence (pre-dose results are stale). An equivocal (borderline) or low marker
  // raises the existing "Consider booster" amber state and overrides a dose-based
  // "Complete"; a confirmed marker shows "Immune" only when nothing needs attention.
  const verdict = biomarkerEvidence
    ? evalBiomarkerEvidence(biomarkerEvidence, lastDate)
    : { antibodyDetected: false, attention: null, marker: null, value: null, unit: null } as ReturnType<typeof evalBiomarkerEvidence>;
  const titerLow = verdict.attention !== null;
  const serologyMarker = verdict.marker ?? undefined;
  const serologyDetailText = verdict.attention
    ? serologyDetail(verdict.attention, verdict.marker!, verdict.value, verdict.unit)
    : null;

  if (verdict.antibodyDetected && !titerLow) {
    return {
      state: "complete",
      label: "Immune",
      detail: "Antibody detected in recent lab results",
      given, required: schedule?.doses ?? null, lastDate, nextDue: null, antibodyDetected: true,
    };
  }

  if (!schedule) {
    return { state: "na", label: "N/A", detail: "No schedule for your guideline", given, required: null, lastDate, nextDue: null };
  }

  // ── Annual / periodic boosters (doses = null, booster_months set) ──
  if (schedule.doses == null && schedule.booster_months != null) {
    const bm = schedule.booster_months;
    if (given === 0) {
      return { state: "overdue", label: "Overdue", detail: "No doses on file", given, required: null, lastDate: null, nextDue: null, titerLow: titerLow || undefined };
    }
    const elapsed = monthsBetween(lastDate!, today);
    const nextDue = addMonths(lastDate!, bm);
    if (titerLow) {
      return { state: "due", label: "Consider booster", detail: serologyDetailText ?? "Immunity marker below protective threshold", given, required: null, lastDate, nextDue, titerLow: true, serologyMarker };
    }
    if (elapsed >= bm) {
      return { state: "overdue", label: "Overdue", detail: `Last dose ${elapsed} mo ago (due every ${cadenceStr(bm)})`, given, required: null, lastDate, nextDue };
    }
    const dueSoonThreshold = Math.round(bm * 0.85);
    if (elapsed >= dueSoonThreshold) {
      return { state: "due", label: "Due soon", detail: `Next dose due ${formatDate(nextDue)}`, given, required: null, lastDate, nextDue };
    }
    return { state: "complete", label: "Up to date", detail: `Next due ${formatDate(nextDue)}`, given, required: null, lastDate, nextDue };
  }

  // ── Finite series ──
  const required = schedule.doses ?? 1;
  if (titerLow) {
    return { state: "due", label: "Consider booster", detail: serologyDetailText ?? "Immunity marker below protective threshold", given, required, lastDate, nextDue: null, titerLow: true, serologyMarker };
  }
  if (given >= required) {
    return { state: "complete", label: "Complete", detail: `${given} of ${required} dose${required !== 1 ? "s" : ""} recorded`, given, required, lastDate, nextDue: null };
  }
  const remaining = required - given;
  return {
    state: "due",
    label: given === 0 ? "Not started" : "Incomplete",
    detail: `${remaining} dose${remaining !== 1 ? "s" : ""} remaining`,
    given, required, lastDate, nextDue: null,
  };
}

// ── Contraindication engine ───────────────────────────────────────────────────

export function vaxContraindications(
  vaccines: Vaccine[],
  _schedules: VaccineSchedule[],
  _doses: VaccineDose[],
  activeConditions: ActiveCondition[],
  conditionRules: ConditionRule[],
  _today: Date,
  _userAge: number,
): ContraFlag[] {
  // Map flag codes → triggering conditions
  const flagToConditions = new Map<string, ActiveCondition[]>();

  for (const cond of activeConditions) {
    for (const rule of conditionRules) {
      const kindMatch = !rule.life_event_kind || rule.life_event_kind === cond.kind;
      const labelMatch = !rule.label_pattern || likeMatch(cond.label, rule.label_pattern);
      if (kindMatch && labelMatch) {
        const ruleFlags: string[] = safeParseJson(rule.flags, []);
        for (const flag of ruleFlags) {
          const existing = flagToConditions.get(flag) ?? [];
          if (!existing.includes(cond)) existing.push(cond);
          flagToConditions.set(flag, existing);
        }
      }
    }
  }

  if (flagToConditions.size === 0) return [];

  const flags: ContraFlag[] = [];
  const seen = new Set<string>();

  for (const vaccine of vaccines) {
    const contraFlags: string[] = safeParseJson(vaccine.flags_contraindicated, []);
    for (const flag of contraFlags) {
      const conditions = flagToConditions.get(flag);
      if (!conditions) continue;
      for (const cond of conditions) {
        const key = `${vaccine.id}:${cond.id}:${flag}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const severity: ContraFlag["severity"] = vaccine.type === "live" && flag === "no-live" ? "block" : "encourage";
        const message = severity === "block"
          ? `${vaccine.name} is a live vaccine — defer during ${cond.label}.`
          : `${vaccine.name} is recommended during ${cond.label} — discuss with your doctor.`;
        flags.push({ vaccine, condition: cond, severity, message });
      }
    }
  }

  return flags;
}

// ── Active-condition derivation (feeds vaxContraindications) ───────────────────
// The contraindication engine matches condition rules (life_event_kind + label_pattern)
// against the user's ACTIVE conditions. Those conditions live in two places:
//   • life_events    — the vaccine engine's original source (e.g. a 'fertility' pregnancy)
//   • health_chapters — where conditions/allergies canonically live post-Sprint S3
// This pure mapper unions both into ActiveCondition[] so the drawer/table callouts
// reflect THIS user. Kept pure (no DB) so it is unit-testable; the DB load lives in
// lib/vaccineDb.ts (getActiveConditions).

export interface LifeEventConditionInput {
  id: string;
  kind: string;
  label: string;
  start_date: string;
  end_date: string | null;
}

export interface ChapterConditionInput {
  id: string;
  domain: string;            // condition | infection | msk | allergy | goal | reproductive
  label: string;
  status: string;            // active | monitoring | in_remission | resolved
  start_date: string | null; // onset
  end_date: string | null;   // resolution
  allergen: string | null;   // allergy chapters only
  /** For migration-43 chapter copies: the source `life_events.id`. Lets the union
   *  drop the redundant life_event so a condition present in both tables counts once. */
  source_life_event?: string | null;
}

/** Map a health-chapter domain onto the `life_event_kind` the vaccine rules match on.
 *  `goal` chapters carry no vaccine contraindication, so they are dropped. */
export function chapterDomainToKind(domain: string): string | null {
  switch (domain) {
    case "condition":
    case "infection":
    case "msk":
    case "allergy":
      return "condition";
    case "reproductive":
      return "fertility";
    default:
      return null; // goal (or unknown) — not clinically relevant to a vaccine
  }
}

export function deriveActiveConditions(
  lifeEvents: LifeEventConditionInput[],
  chapters: ChapterConditionInput[],
  today: Date,
): ActiveCondition[] {
  const iso = today.toISOString().slice(0, 10);
  const out: ActiveCondition[] = [];

  // Conditions/infections canonically live in health_chapters post-S3. Drop any
  // life_event that a chapter already mirrors (migration-43 copy) so it counts once;
  // tab-only life_events with no chapter copy still flow through until C3b backfills them.
  const copied = new Set(chapters.map(c => c.source_life_event).filter(Boolean) as string[]);

  // life_events: active when started and not yet ended.
  for (const e of lifeEvents) {
    if (copied.has(e.id)) continue;
    const started = !e.start_date || e.start_date <= iso;
    const notEnded = !e.end_date || e.end_date >= iso;
    if (started && notEnded) {
      out.push({ id: e.id, kind: e.kind, label: e.label, start_date: e.start_date, end_date: e.end_date });
    }
  }

  // health_chapters: skip resolved / ended; map domain → kind. For an allergy, use a
  // synthesized "{allergen} allergy" label so pattern rules like '%egg allergy%' match
  // the structured allergen rather than depending on the free-text chapter title.
  for (const c of chapters) {
    if (c.status === "resolved") continue;
    if (c.end_date && c.end_date < iso) continue;
    const kind = chapterDomainToKind(c.domain);
    if (!kind) continue;
    const label = c.domain === "allergy" && c.allergen ? `${c.allergen} allergy` : c.label;
    out.push({ id: c.id, kind, label, start_date: c.start_date ?? "", end_date: c.end_date });
  }

  return out;
}

// ── Guidance ──────────────────────────────────────────────────────────────────

export interface VaccineGuidanceBiomarkerLink {
  id: string;
  vaccine_id: string;
  biomarker_id: string;
  role: string;
  note: string | null;
  abbr?: string | null;
}

export function vaxGuidance(
  vaccine: Vaccine,
  schedule: VaccineSchedule | null,
  userAge: number,
  userSex: string,
  biomarkerLinks: VaccineGuidanceBiomarkerLink[] | null,
): VaxGuidance {
  const cadence = schedule ? buildCadence(schedule) : "As recommended by your provider";
  const who = buildWho(schedule, userAge);
  const sexNote = buildSexNote(vaccine, userSex);
  const immunityLinks = (biomarkerLinks ?? []).filter(l => l.role === "immunity" && l.abbr);
  const serology = immunityLinks.length > 0
    ? immunityLinks.map(l => l.abbr!).join(", ")
    : null;
  return { cadence, who, sexNote, serology };
}

// ── Private helpers ───────────────────────────────────────────────────────────

function safeParseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

function likeMatch(str: string, pattern: string): boolean {
  const regex = new RegExp(
    "^" + pattern.toLowerCase().replace(/%/g, ".*").replace(/_/g, ".") + "$"
  );
  return regex.test(str.toLowerCase());
}

function addMonths(dateStr: string, months: number): string {
  const d = new Date(dateStr);
  d.setMonth(d.getMonth() + months);
  return d.toISOString().slice(0, 10);
}

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-SG", { year: "numeric", month: "short" });
}

function cadenceStr(months: number): string {
  if (months < 12) return `${months} months`;
  const yr = months / 12;
  return `${yr} year${yr !== 1 ? "s" : ""}`;
}

function buildCadence(schedule: VaccineSchedule): string {
  if (schedule.booster_months != null) {
    const bm = schedule.booster_months;
    if (bm === 12) return "Once a year";
    const yr = bm / 12;
    if (Number.isInteger(yr)) return `Once every ${yr} year${yr !== 1 ? "s" : ""}`;
    return `Every ${cadenceStr(bm)}`;
  }
  if (schedule.doses != null) return `${schedule.doses}-dose series`;
  return "As recommended by your provider";
}

function buildWho(schedule: VaccineSchedule | null, userAge: number): string {
  if (!schedule) return "Recommended per schedule";
  const { age_min, age_max } = schedule;
  if (age_min != null && userAge < age_min) {
    const yearsAway = age_min - userAge;
    return `Eligible from age ${age_min} (${yearsAway} year${yearsAway !== 1 ? "s" : ""} away)`;
  }
  if (age_min != null && userAge >= age_min) {
    if (age_max != null) return `Eligible from age ${age_min} up to age ${age_max}`;
    return `Eligible from age ${age_min}`;
  }
  if (age_max != null) return `Recommended up to age ${age_max}`;
  return "Recommended for all adults";
}

function buildSexNote(vaccine: Vaccine, userSex: string): string | null {
  const id = vaccine.id;
  if (id === "hpv" && (userSex === "F" || userSex.toLowerCase().startsWith("f"))) {
    return "Especially important for cervical cancer prevention.";
  }
  if (id === "mmr" && (userSex === "F" || userSex.toLowerCase().startsWith("f"))) {
    return "Rubella immunity should be confirmed before pregnancy.";
  }
  if (id === "var" && (userSex === "F" || userSex.toLowerCase().startsWith("f"))) {
    return "Confirm immunity before pregnancy — live vaccine is contraindicated during pregnancy.";
  }
  return null;
}
