import "server-only";
import { createHash } from "crypto";
import { getDb, getUserProfile } from "./db";
import { callLLM, isLLMEnabled } from "./aiProvider";
import { getActiveConditions } from "./vaccineDb";
import {
  getSupplementLibraryByCatalog, matchDosing, referencedBiomarkerIds,
  type DosingContext, type MatchedDosing, type DoseGuideline, type SupplementLibraryEntry,
} from "./supplementLibraryEnrich";

/**
 * Personalized supplement dosage insight.
 *
 * A thin narrator over the deterministic `matchDosing` core. Two cached artifacts
 * on treatment_records.attributes:
 *  - `dosage_alert` — deterministic { level, reason, context_hash } (drives the TxRow
 *    dot; recomputed eagerly, no LLM).
 *  - `dosage_insight` — the LLM narrative explaining the alert.
 * Both are keyed by a context_hash so any change to the user's dose, conditions,
 * treatments, biomarkers, weight, symptoms, or reported side effects invalidates them.
 */

export type AlertLevel = "ok" | "info" | "caution" | "warning";

export interface DosageAlert {
  level: AlertLevel;
  reason: string;
  context_hash: string;
  computed_at: string;
}

export interface DosageInsight {
  alert_level: AlertLevel;
  summary: string;
  explanation: string;
  absorption_note: string | null;
  form_note: string | null;
  factors_considered: string[];
  generated_at: string;
  dose_snapshot: string;
  schedule_snapshot: string;
  context_hash: string;
}

export type DosageInsightResult =
  | { type: "insight"; data: DosageInsight }
  | { type: "rx" }                    // not a supplement
  | { type: "pending" }               // library not yet enriched/approved
  | { type: "no_lm" }                 // LLM unavailable
  | { type: "error"; message: string };

interface TreatmentRow {
  id: string;
  type: string;
  label: string;
  dose: string | null;
  schedule: string | null;
  catalog_id: string | null;
  attributes: string;
}


const INSIGHT_PROMPT = `You are a clinical nutrition safety reviewer. A user is taking a supplement — evaluate the dose and schedule for safety and absorption efficiency.

TONE AND VOICE:
- Plain language, scenario-aware, specific. Match this style:
  "When it comes to calcium, your body can only absorb about 500–600 mg of elemental calcium at a single time. Anything more than that is essentially wasted. Check the 'Supplement Facts' label on the back of your bottle: Scenario A (Total Pill Weight): If the label says 'Calcium Citrate 1,200 mg,' it only yields about 250 mg of elemental calcium (since calcium citrate is only 21% pure calcium). If this is the case, it is completely safe... Scenario B (Elemental Calcium): If the label explicitly reads 'Calcium (as calcium citrate)... 1,200 mg', that means you are getting a massive dose of pure calcium... The Fix: split the dose in half."
- When supplement_facts are provided (URL-imported), use the exact elemental amounts — skip the ambiguity analysis.
- ADVISORY ONLY. Never a directive. "discuss with your doctor" where appropriate.

ALERT LEVEL RULES:
- "ok": dose within recommended range, no significant concerns.
- "info": dose fine but there is a useful tip (timing, form, synergy, absorption).
- "caution": dose near UL, or absorption may be significantly suboptimal, or form is poorly absorbed.
- "warning": dose clearly exceeds UL, or absorption window is significantly exceeded in a single dose.

Return ONLY valid JSON (no markdown, no code fences):
{
  "alert_level": "ok" | "info" | "caution" | "warning",
  "summary": "≤80 char headline, e.g. 'Dose may exceed absorption window'",
  "explanation": "3–6 sentence plain-language explanation, scenario-aware",
  "absorption_note": "specific split-dose or timing fix, or null",
  "form_note": "note if their form is suboptimal vs recommended, or null",
  "factors_considered": ["age 52", "female", "CKD noted — UL applies more strictly"]
}`;

function guidelineDoseText(g: DoseGuideline): string {
  if (g.dose_per_kg != null) return `${g.dose_per_kg} ${g.unit}/kg`;
  if (g.dose_min != null && g.dose_max != null && g.dose_min !== g.dose_max) return `${g.dose_min}–${g.dose_max} ${g.unit}`;
  const v = g.dose_min ?? g.dose_max;
  return v != null ? `${v} ${g.unit}` : "—";
}

function describeGuideline(g: DoseGuideline): string {
  const bits = [`${g.label ?? g.kind}: ${guidelineDoseText(g)}`];
  if (g.protocol_phase) bits.push(`[${g.protocol_phase}${g.protocol_note ? ` — ${g.protocol_note}` : ""}]`);
  if (g.ul != null) bits.push(`(UL ${g.ul} ${g.unit})`);
  if (g.rationale) bits.push(`— ${g.rationale}`);
  bits.push(`(evidence: ${g.evidence})`);
  return bits.join(" ");
}

function buildPrompt(
  label: string,
  dose: string,
  schedule: string,
  library: SupplementLibraryEntry,
  matched: MatchedDosing,
  ctx: DosingContext,
  supplementFacts: unknown[] | null,
): string {
  const parts: string[] = [];

  parts.push(`Supplement: ${label}`);
  parts.push(`User's logged dose: ${dose}`);
  parts.push(`Schedule: ${schedule || "not specified"}`);

  if (supplementFacts && supplementFacts.length > 0) {
    parts.push(`Supplement Facts (from product label — use these exact amounts):\n${JSON.stringify(supplementFacts, null, 2)}`);
  }

  const lib: string[] = [`Compound: ${library.compound}`];
  if (matched.baseline) lib.push(`Baseline dose for this user: ${describeGuideline(matched.baseline)}`);
  else if (library.rda_display) lib.push(`RDA: ${library.rda_display}`);
  if (matched.situational.length > 0) {
    lib.push(`Situational doses that APPLY to this user (their conditions/treatments/labs matched):\n  ${matched.situational.map(describeGuideline).join("\n  ")}`);
  }
  if (matched.protocol.length > 0) {
    lib.push(`Protocol phases: ${matched.protocol.map(describeGuideline).join(" · ")}`);
  }
  if (library.ul_display) lib.push(`Tolerable Upper Intake Level (UL): ${library.ul_display}`);
  else if (library.ul_mg != null) lib.push(`UL numeric: ${library.ul_mg} mg`);
  if (library.absorption_window_mg != null) lib.push(`Absorption window: ~${library.absorption_window_mg} mg per dose`);
  if (library.form_recommendation) lib.push(`Best-absorbed form: ${library.form_recommendation}`);
  if (library.forms.length > 0) {
    lib.push(`Known forms: ${library.forms.map(f => `${f.form}${f.elemental_pct != null ? ` (${f.elemental_pct}% elemental)` : ""}`).join(", ")}`);
  }
  if (library.intake_guidance.length > 0) {
    lib.push(`Intake guidance: ${library.intake_guidance.map(g => g.rule).join("; ")}`);
  }
  parts.push(`Library data:\n${lib.join("\n")}`);

  const profParts: string[] = [];
  if (ctx.sex) profParts.push(ctx.sex);
  if (ctx.age != null) profParts.push(`age ${ctx.age}`);
  if (ctx.weight_kg != null) profParts.push(`weight ${ctx.weight_kg} kg`);
  if (ctx.life_stage) profParts.push(`life stage: ${ctx.life_stage}`);
  if (profParts.length > 0) parts.push(`User profile: ${profParts.join(", ")}`);

  if (ctx.activeConditions.length > 0) parts.push(`Active health conditions: ${ctx.activeConditions.join(", ")}`);
  if (ctx.activeTreatments.length > 0) parts.push(`Active treatments: ${ctx.activeTreatments.map(t => t.label).join(", ")}`);
  if (ctx.activeSymptoms.length > 0) parts.push(`Reported symptoms (non-specific — hedge): ${ctx.activeSymptoms.join(", ")}`);
  if (ctx.reportedSideEffects.length > 0) parts.push(`Side effects THIS user reported for this supplement: ${ctx.reportedSideEffects.join(", ")}`);

  parts.push("Explain the alert in plain language. Act confidently only on strong/moderate evidence; treat symptom-driven suggestions as hedged. If a situational dose applies, note that their dose may reasonably differ from the baseline.");

  return parts.join("\n\n");
}

// ── Context assembly ──────────────────────────────────────────────────────────

/** Builds the DosingContext for a treatment record from all available signals. */
export function buildDosingContext(recordAttrs: Record<string, unknown>, referencedBiomarkers: string[]): DosingContext {
  const db = getDb();
  const profile = getUserProfile();

  const age = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;
  const sex = profile?.sex === "F" ? "female" : profile?.sex === "M" ? "male" : null;
  const life_stage = (profile?.life_stage === "pregnant" || profile?.life_stage === "lactating") ? profile.life_stage : null;

  const weightRow = db.prepare(
    `SELECT t.value FROM test_results t JOIN lab_reports r ON r.id = t.report_id
     WHERE t.biomarker_id = 'weight' ORDER BY r.report_date DESC LIMIT 1`
  ).get() as { value: number } | undefined;

  // Latest value per referenced biomarker id.
  const biomarkers: Record<string, number> = {};
  for (const bid of referencedBiomarkers) {
    const r = db.prepare(
      `SELECT t.value FROM test_results t JOIN lab_reports r ON r.id = t.report_id
       WHERE t.biomarker_id = ? AND t.value IS NOT NULL ORDER BY r.report_date DESC LIMIT 1`
    ).get(bid) as { value: number } | undefined;
    if (r && typeof r.value === "number") biomarkers[bid] = r.value;
  }

  const activeConditions = getActiveConditions().map(c => c.label).filter(Boolean);

  const activeTreatments = (db.prepare(`
    SELECT r.label AS label, c.class AS class
    FROM treatment_records r LEFT JOIN treatment_catalog c ON c.id = r.catalog_id
    WHERE r.status IN ('active', 'paused')
  `).all() as { label: string; class: string | null }[])
    .map(t => ({ label: t.label, class: t.class }));

  const goals = [profile?.life_stage, profile?.fertility_goal].filter((g): g is string => !!g);

  const activeSymptoms = (db.prepare(
    "SELECT symptom FROM health_symptoms WHERE active = 1"
  ).all() as { symptom: string }[]).map(s => s.symptom);

  const reportedSideEffects = Array.isArray(recordAttrs.reported_side_effects)
    ? (recordAttrs.reported_side_effects as unknown[]).filter((x): x is string => typeof x === "string")
    : [];

  return {
    age, sex, life_stage,
    weight_kg: weightRow?.value ?? null,
    biomarkers, activeConditions, activeTreatments, goals, activeSymptoms, reportedSideEffects,
  };
}

/** Stable hash of the context slice + dose/schedule that a supplement's insight depends on. */
function computeContextHash(ctx: DosingContext, dose: string, schedule: string): string {
  const canonical = JSON.stringify({
    age: ctx.age, sex: ctx.sex, life_stage: ctx.life_stage, weight_kg: ctx.weight_kg,
    biomarkers: Object.keys(ctx.biomarkers).sort().reduce((a, k) => { a[k] = ctx.biomarkers[k]; return a; }, {} as Record<string, number>),
    conditions: [...ctx.activeConditions].sort(),
    treatments: ctx.activeTreatments.map(t => `${t.label}|${t.class ?? ""}`).sort(),
    goals: [...ctx.goals].sort(),
    symptoms: [...ctx.activeSymptoms].sort(),
    sideEffects: [...ctx.reportedSideEffects].sort(),
    dose, schedule,
  });
  return createHash("sha1").update(canonical).digest("hex").slice(0, 16);
}

// ── Deterministic alert ───────────────────────────────────────────────────────

/** Parses a dose string to a numeric mg value where possible ("500 mg" → 500, "2 g" → 2000). */
function parseDoseMg(dose: string): number | null {
  const m = dose.match(/([\d.]+)\s*(mcg|µg|ug|mg|g|iu)?/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!isFinite(n)) return null;
  const unit = (m[2] ?? "mg").toLowerCase();
  if (unit === "g") return n * 1000;
  if (unit === "mcg" || unit === "µg" || unit === "ug") return n / 1000;
  return n; // mg or IU (compared only against same-unit guidelines)
}

function toMg(value: number, unit: DoseGuideline["unit"]): number {
  if (unit === "g") return value * 1000;
  if (unit === "mcg") return value / 1000;
  return value; // mg / IU
}

function guidelineToMg(g: DoseGuideline, field: "dose_min" | "dose_max"): number | null {
  const v = g[field];
  return v == null ? null : toMg(v, g.unit);
}

/**
 * Deterministic alert from the matched dosing — no LLM. Compares the user's logged
 * dose against UL / absorption window / matched targets.
 */
export function computeDosageAlert(
  matched: MatchedDosing,
  userDose: string,
  library: SupplementLibraryEntry,
): { level: AlertLevel; reason: string } {
  const doseMg = parseDoseMg(userDose);

  // Lowest applicable UL (per-guideline override else global), in mg.
  const uls: number[] = [];
  for (const g of [matched.baseline, ...matched.situational, ...matched.protocol]) {
    if (g?.ul != null) uls.push(toMg(g.ul, g.unit));
  }
  if (library.ul_mg != null) uls.push(library.ul_mg);
  const ul = uls.length > 0 ? Math.min(...uls) : null;

  if (doseMg != null && ul != null && doseMg > ul) {
    return { level: "warning", reason: `Your dose (${userDose}) exceeds the upper limit (${ul} mg/day).` };
  }
  if (doseMg != null && library.absorption_window_mg != null && doseMg > library.absorption_window_mg) {
    return { level: "caution", reason: `Above the ~${library.absorption_window_mg} mg per-dose absorption window — splitting may help.` };
  }

  // A situational dose applies — surface it.
  if (matched.situational.length > 0) {
    const s = matched.situational[0];
    return { level: "info", reason: `A condition-specific dose may apply${s.rationale ? `: ${s.rationale}` : ""} (${guidelineDoseText(s)}).` };
  }

  // Compare to baseline target range if we can.
  if (doseMg != null && matched.baseline) {
    const lo = guidelineToMg(matched.baseline, "dose_min");
    const hi = guidelineToMg(matched.baseline, "dose_max");
    if (hi != null && doseMg > hi * 1.5) {
      return { level: "caution", reason: `Your dose is well above the usual ${guidelineDoseText(matched.baseline)}.` };
    }
    if (lo != null && doseMg < lo * 0.5) {
      return { level: "info", reason: `Your dose is below the usual ${guidelineDoseText(matched.baseline)}.` };
    }
  }

  return { level: "ok", reason: "Dose is within the usual range." };
}

function parseLoose(raw: string): unknown | null {
  const cleaned = raw.replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "").trim();
  try { return JSON.parse(cleaned); } catch { /* fall through */ }
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* ignore */ } }
  return null;
}

function coerceDosageInsight(parsed: unknown, dose: string, schedule: string, contextHash: string, alertLevel: AlertLevel): DosageInsight | null {
  const o = parsed as Record<string, unknown>;
  if (!o || typeof o !== "object") return null;
  const levels = new Set(["ok", "info", "caution", "warning"]);
  const alert_level = (levels.has(o.alert_level as string) ? o.alert_level : alertLevel) as AlertLevel;
  const summary = typeof o.summary === "string" ? o.summary.trim().slice(0, 120) : "";
  const explanation = typeof o.explanation === "string" ? o.explanation.trim().slice(0, 2000) : "";
  if (!summary || !explanation) return null;
  return {
    alert_level,
    summary,
    explanation,
    absorption_note: typeof o.absorption_note === "string" && o.absorption_note.trim() ? o.absorption_note.trim().slice(0, 500) : null,
    form_note: typeof o.form_note === "string" && o.form_note.trim() ? o.form_note.trim().slice(0, 400) : null,
    factors_considered: Array.isArray(o.factors_considered)
      ? o.factors_considered.filter((x): x is string => typeof x === "string").slice(0, 10)
      : [],
    generated_at: new Date().toISOString(),
    dose_snapshot: dose,
    schedule_snapshot: schedule,
    context_hash: contextHash,
  };
}

/** Loads a record + parsed attrs + reviewed library entry, or a typed non-result. */
function loadSupplementRecord(treatmentId: string):
  | { ok: true; row: TreatmentRow; attrs: Record<string, unknown>; library: SupplementLibraryEntry }
  | { ok: false; result: DosageInsightResult } {
  const db = getDb();
  const row = db.prepare(
    "SELECT id, type, label, dose, schedule, catalog_id, attributes FROM treatment_records WHERE id = ?"
  ).get(treatmentId) as TreatmentRow | undefined;
  if (!row) return { ok: false, result: { type: "error", message: "treatment not found" } };
  if (row.type !== "supplement") return { ok: false, result: { type: "rx" } };
  let attrs: Record<string, unknown> = {};
  try { attrs = JSON.parse(row.attributes) || {}; } catch { /* ignore */ }
  if (!row.catalog_id) return { ok: false, result: { type: "pending" } };
  const library = getSupplementLibraryByCatalog(row.catalog_id, true);
  if (!library) return { ok: false, result: { type: "pending" } };
  return { ok: true, row, attrs, library };
}

function persistAttrs(treatmentId: string, attrs: Record<string, unknown>): void {
  getDb().prepare("UPDATE treatment_records SET attributes = ? WHERE id = ?")
    .run(JSON.stringify(attrs), treatmentId);
}

export async function generateDosageInsight(
  treatmentId: string,
  opts?: { forceClaude?: boolean; forceRefresh?: boolean },
): Promise<DosageInsightResult> {
  const loaded = loadSupplementRecord(treatmentId);
  if (!loaded.ok) return loaded.result;
  const { row, attrs, library } = loaded;

  const dose = row.dose ?? "";
  const schedule = row.schedule ?? "";

  // Build context + deterministic match/alert (cheap, no LLM).
  const ctx = buildDosingContext(attrs, referencedBiomarkerIds(library.dosing_guidelines));
  const contextHash = computeContextHash(ctx, dose, schedule);
  const matched = matchDosing(library.dosing_guidelines, ctx);
  const alert = computeDosageAlert(matched, dose, library);

  // Always keep the deterministic alert fresh.
  attrs.dosage_alert = { level: alert.level, reason: alert.reason, context_hash: contextHash, computed_at: new Date().toISOString() } satisfies DosageAlert;

  // Return cached narrative if context unchanged and not forcing refresh.
  if (!opts?.forceRefresh) {
    const cached = attrs.dosage_insight as DosageInsight | undefined;
    if (cached && cached.context_hash === contextHash) {
      persistAttrs(treatmentId, attrs);
      return { type: "insight", data: cached };
    }
  }

  if (!isLLMEnabled()) { persistAttrs(treatmentId, attrs); return { type: "no_lm" }; }

  const supplementFacts = Array.isArray(attrs.supplement_facts) ? attrs.supplement_facts as unknown[] : null;
  const userContent = buildPrompt(row.label, dose, schedule, library, matched, ctx, supplementFacts);

  let raw: string;
  try {
    raw = await callLLM(INSIGHT_PROMPT, userContent, { jsonMode: true, maxTokens: 4096, forceClaude: opts?.forceClaude });
  } catch (err) {
    persistAttrs(treatmentId, attrs); // keep the alert even if the narrative fails
    return { type: "error", message: err instanceof Error ? err.message : "LLM call failed" };
  }

  const parsed = parseLoose(raw);
  const insight = parsed ? coerceDosageInsight(parsed, dose, schedule, contextHash, alert.level) : null;
  if (!insight) { persistAttrs(treatmentId, attrs); return { type: "error", message: "invalid insight structure returned by LLM" }; }

  attrs.dosage_insight = insight;
  persistAttrs(treatmentId, attrs);
  return { type: "insight", data: insight };
}

// ── Change-gated alert refresh ────────────────────────────────────────────────

interface RefreshOpts {
  /** Restrict to supplements whose guidelines reference one of these biomarker ids. */
  biomarkerIds?: string[];
  /** Regenerate the narrative in the background for supplements whose alert changed. */
  regenerateNarrative?: boolean;
}

/**
 * Recomputes the deterministic dosage_alert for affected active supplements after a
 * context change (new chapter / treatment / biomarker). Writes the new alert only when
 * it actually changed, and (best-effort) kicks a background narrative regen for those.
 * Never blocks on the LLM — the alert is the synchronous guarantee.
 */
export function refreshDosageAlerts(opts?: RefreshOpts): void {
  const db = getDb();
  const rows = db.prepare(
    "SELECT id, type, label, dose, schedule, catalog_id, attributes FROM treatment_records WHERE type = 'supplement' AND status IN ('active', 'paused')"
  ).all() as TreatmentRow[];

  for (const row of rows) {
    if (!row.catalog_id) continue;
    const library = getSupplementLibraryByCatalog(row.catalog_id, true);
    if (!library) continue;

    const refIds = referencedBiomarkerIds(library.dosing_guidelines);
    // Targeted biomarker refresh: skip supplements that don't reference the uploaded markers.
    if (opts?.biomarkerIds && opts.biomarkerIds.length > 0 && !refIds.some(id => opts.biomarkerIds!.includes(id))) continue;

    let attrs: Record<string, unknown> = {};
    try { attrs = JSON.parse(row.attributes) || {}; } catch { /* ignore */ }

    const dose = row.dose ?? "";
    const schedule = row.schedule ?? "";
    const ctx = buildDosingContext(attrs, refIds);
    const contextHash = computeContextHash(ctx, dose, schedule);

    const prev = attrs.dosage_alert as DosageAlert | undefined;
    if (prev && prev.context_hash === contextHash) continue; // nothing changed

    const matched = matchDosing(library.dosing_guidelines, ctx);
    const alert = computeDosageAlert(matched, dose, library);
    attrs.dosage_alert = { level: alert.level, reason: alert.reason, context_hash: contextHash, computed_at: new Date().toISOString() } satisfies DosageAlert;
    persistAttrs(row.id, attrs);

    // Best-effort background narrative regen (fire-and-forget). The alert above is
    // already persisted, so correctness never depends on this completing.
    if (opts?.regenerateNarrative !== false && isLLMEnabled()) {
      void generateDosageInsight(row.id, { forceRefresh: true }).catch(() => { /* ignore */ });
    }
  }
}
