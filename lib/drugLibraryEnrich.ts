import "server-only";
import { getDb, getDrugLibraryPromptOverride } from "./db";
import { callLLM, isLLMEnabled, type LLMMetrics } from "./aiProvider";
import { scrubTextForCloud } from "./piiScrubber";
import { randomUUID } from "crypto";
import { generateConditionPattern } from "./supplementInteractionRules";
import type { RuleWriteResult } from "./supplementInteractionRules";
import { coercePredicate, type DosePredicate } from "./supplementLibraryEnrich";
import { newGenerationId, makeTraceCallback, writeFailureTrace } from "./insightTracer";

/**
 * Drug Library enrichment — shared by medication + injection treatment types
 * (an injection is usually just a parenteral drug). Keyed by generic name.
 *
 * LLM-seeds indications, dosing guidelines (by indication/route, predicate-gated),
 * intake guidance, forms/routes, drug–drug interactions, contraindications,
 * side effects, monitoring, boxed warning, pregnancy/lactation, and well-evidenced
 * alternatives for a condition. Brand alerts are manual-only (admin curated).
 *
 * Safety gate: everything lands enrichment_reviewed=0. The drawer only shows
 * reviewed=1 data, and the interaction engine is only fed catalog default_* columns
 * + interaction_rules on APPROVE (never on enrich) — nothing an unreviewed row emits
 * reaches a user.
 */

// ── Data model ────────────────────────────────────────────────────────────────

export type EvidenceLevel = "strong" | "moderate" | "weak" | "emerging";
export type Severity = "contra" | "warning" | "caution" | "info";
export type AltType = "medication" | "injection" | "supplement" | "procedure" | "therapy" | "lifestyle";

export interface Indication { label: string; evidence: EvidenceLevel; }

export interface DrugDoseGuideline {
  indication: string | null;           // "high LDL cholesterol", null = general
  route: string | null;                // "oral", "subcutaneous", "IM", "IV"
  dose_min: number | null;
  dose_max: number | null;             // point dose = min===max
  unit: string | null;                 // free: "mg", "mcg", "mL", "units", "IU"
  frequency: string | null;            // "once daily", "weekly", "every 2 weeks"
  titration_note: string | null;       // "start 10 mg, titrate to 20 mg after 4 weeks"
  max_daily: number | null;            // ceiling in `unit`
  renal_hepatic_adjustment: string | null;
  evidence: EvidenceLevel;
  conditions: DosePredicate[];         // ALL must pass; [] = general
  rationale: string | null;
}

export interface IntakeRule { rule: string; reason: string; }
export interface FormRoute { route: string; strength: string | null; note: string | null; }
export interface DDInteraction { drug_or_class: string; severity: Severity; effect: string; }
export interface ContraEntry { condition: string; severity: Severity; note: string; }
export interface SideEffect { effect: string; frequency: string | null; serious: boolean; }
export interface Monitoring { parameter: string; timing: string | null; reason: string | null; }
export interface Alternative { name: string; type: AltType; for_condition: string | null; evidence: EvidenceLevel; note: string | null; }
export interface BrandAlert { brand: string; date: string; type: "recall" | "contamination" | "complaint" | "advisory" | "shortage"; note: string; source: string; }

export interface DrugLibraryEntry {
  id: string;
  generic_name: string;
  brand_names: string[];
  drug_class: string | null;
  indications: Indication[];
  dosing_guidelines: DrugDoseGuideline[];
  intake_guidance: IntakeRule[];
  forms_routes: FormRoute[];
  interactions: DDInteraction[];
  contraindications: ContraEntry[];
  side_effects: SideEffect[];
  monitoring: Monitoring[];
  boxed_warning: string | null;
  pregnancy_lactation: string | null;
  alternatives: Alternative[];
  brand_alerts: BrandAlert[];
  cms_notes: string | null;
  enrichment_source: string | null;
  enrichment_reviewed: number;
  created_at: string;
  updated_at: string;
}

interface EnrichedDrug {
  generic_name: string;
  brand_names: string[];
  drug_class: string | null;
  indications: Indication[];
  dosing_guidelines: DrugDoseGuideline[];
  intake_guidance: IntakeRule[];
  forms_routes: FormRoute[];
  interactions: DDInteraction[];
  contraindications: ContraEntry[];
  side_effects: SideEffect[];
  monitoring: Monitoring[];
  boxed_warning: string | null;
  pregnancy_lactation: string | null;
  alternatives: Alternative[];
}

// ── CMS-editable prompt (§8g) ─────────────────────────────────────────────────

export const DRUG_LIBRARY_PROMPT = `You are a clinical pharmacology data assistant. Given ONE drug (generic name, catalog form/class), return its well-established indications, dosing guidelines, intake guidance, forms/routes, drug–drug interactions, contraindications, side effects, monitoring, boxed warning, pregnancy/lactation guidance, and well-evidenced alternatives — grounded in authoritative public sources.

AUTHORITATIVE SOURCES — prefer and cross-check; do not rely on memory alone:
RxNorm / RxNav, DailyMed (SPL labeling), OpenFDA (FDA labeling / boxed warnings / FAERS), DDInter / MED-RT (interactions), and specialty-society treatment guidelines.

GUARDRAILS:
- ADVISORY ONLY. Every statement is "discuss with your doctor" guidance, never a directive to start, stop, or change a dose.
- Dosing is REFERENCE information from labeling — never a personalized prescription. Include the label range; the app never tells a user what to take.
- Only well-established, clinically recognised facts. If uncertain, omit — coverage is less important than correctness. Return null fields rather than guessing.
- boxed_warning: include the FDA boxed ("black box") warning text verbatim-ish if one exists, else null.
- interactions: short drug names or class tokens (e.g. "warfarin", "anticoagulant", "maoi", "cyp3a4 inhibitor"); severity ∈ info|caution|warning|contra.
- side_effects: mark serious=true for the ones a patient must not ignore; frequency is "common"/"uncommon"/"rare" or null.
- alternatives: well-evidenced treatments a clinician might consider for the SAME condition (e.g. atorvastatin → rosuvastatin, ezetimibe, lifestyle for high LDL). type ∈ medication|injection|supplement|procedure|therapy|lifestyle; evidence graded.
- evidence: "strong"=systematic reviews/RCTs/label, "moderate"=consistent data, "weak"=limited/mixed, "emerging"=early.

Return ONLY valid JSON (no markdown, no code fences):
{
  "generic_name": "atorvastatin",
  "brand_names": ["Lipitor"],
  "drug_class": "HMG-CoA reductase inhibitor (statin)",
  "indications": [{ "label": "High LDL cholesterol", "evidence": "strong" }, { "label": "Cardiovascular risk reduction", "evidence": "strong" }],
  "dosing_guidelines": [
    { "indication": "High LDL cholesterol", "route": "oral", "dose_min": 10, "dose_max": 80, "unit": "mg", "frequency": "once daily", "titration_note": "start 10–20 mg, adjust to LDL goal after 4–6 weeks", "max_daily": 80, "renal_hepatic_adjustment": "avoid in active liver disease", "evidence": "strong", "conditions": [], "rationale": "label range, adults" }
  ],
  "intake_guidance": [
    { "rule": "Can be taken with or without food", "reason": "Absorption is not food-dependent" },
    { "rule": "Take in the evening if using a short-acting statin", "reason": "Cholesterol synthesis peaks overnight" }
  ],
  "forms_routes": [{ "route": "oral tablet", "strength": "10/20/40/80 mg", "note": null }],
  "interactions": [{ "drug_or_class": "cyp3a4 inhibitor", "severity": "warning", "effect": "raises statin levels — myopathy risk" }],
  "contraindications": [{ "condition": "Active liver disease", "severity": "contra", "note": "Contraindicated — discuss with your doctor" }],
  "side_effects": [{ "effect": "Muscle aches", "frequency": "common", "serious": false }, { "effect": "Rhabdomyolysis", "frequency": "rare", "serious": true }],
  "monitoring": [{ "parameter": "LFTs (ALT/AST)", "timing": "baseline, then as clinically indicated", "reason": "hepatotoxicity" }, { "parameter": "CK if muscle symptoms", "timing": "as needed", "reason": "myopathy" }],
  "boxed_warning": null,
  "pregnancy_lactation": "Avoid in pregnancy and breastfeeding — discuss with your doctor.",
  "alternatives": [
    { "name": "Rosuvastatin", "type": "medication", "for_condition": "High LDL cholesterol", "evidence": "strong", "note": "higher-potency statin" },
    { "name": "Ezetimibe", "type": "medication", "for_condition": "High LDL cholesterol", "evidence": "moderate", "note": "add-on or statin-intolerant" },
    { "name": "Diet & exercise", "type": "lifestyle", "for_condition": "High LDL cholesterol", "evidence": "strong", "note": "first-line adjunct" }
  ]
}

DOSING PREDICATES (optional per guideline) — each guideline's "conditions" is an array of predicates,
ALL of which must match for the guideline to apply; [] = a general dose. Each predicate is
{ factor, key?, op, value? } with:
  factor ∈ age | sex | life_stage | weight_kg | biomarker | active_condition | active_treatment | goal | active_symptom | reported_side_effect
  op ∈ eq | lt | lte | gt | gte | between | matches | present
Use them only for genuinely condition-specific dosing (e.g. renal dose by eGFR biomarker). Prefer [] otherwise.`;

export function resolveDrugLibraryPrompt(): string {
  return getDrugLibraryPromptOverride() ?? DRUG_LIBRARY_PROMPT;
}

// ── Parse / coerce ────────────────────────────────────────────────────────────

function parseLoose(raw: string): unknown | null {
  const cleaned = raw.replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "").trim();
  try { return JSON.parse(cleaned); } catch { /* fall through */ }
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* ignore */ } }
  return null;
}

function asStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function asNum(v: unknown): number | null {
  return typeof v === "number" && isFinite(v) ? v : null;
}
const EVIDENCE = new Set<EvidenceLevel>(["strong", "moderate", "weak", "emerging"]);
const SEVERITIES = new Set<Severity>(["contra", "warning", "caution", "info"]);
const ALT_TYPES = new Set<AltType>(["medication", "injection", "supplement", "procedure", "therapy", "lifestyle"]);

function coerceEvidence(v: unknown): EvidenceLevel {
  return EVIDENCE.has(v as EvidenceLevel) ? (v as EvidenceLevel) : "moderate";
}
function coerceSeverity(v: unknown): Severity {
  return SEVERITIES.has(v as Severity) ? (v as Severity) : "caution";
}
function strArray(v: unknown, cap: number): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map(s => s.trim().slice(0, 120)).slice(0, cap);
}
function objArray(v: unknown): Record<string, unknown>[] {
  return (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

export function coerceDrugLibrary(parsed: unknown, fallbackName: string): EnrichedDrug {
  const o = (parsed ?? {}) as Record<string, unknown>;

  const indications: Indication[] = objArray(o.indications)
    .map(i => ({ label: String(i.label ?? "").trim().slice(0, 120), evidence: coerceEvidence(i.evidence) }))
    .filter(i => i.label.length > 0).slice(0, 20);

  const dosing_guidelines: DrugDoseGuideline[] = objArray(o.dosing_guidelines)
    .map(g => {
      const dose_min = asNum(g.dose_min), dose_max = asNum(g.dose_max);
      const conditions = objArray(g.conditions).map(coercePredicate).filter((p): p is DosePredicate => p !== null).slice(0, 8);
      return {
        indication: asStr(g.indication),
        route: asStr(g.route),
        dose_min,
        dose_max: dose_max ?? dose_min,
        unit: asStr(g.unit),
        frequency: asStr(g.frequency),
        titration_note: asStr(g.titration_note),
        max_daily: asNum(g.max_daily),
        renal_hepatic_adjustment: asStr(g.renal_hepatic_adjustment),
        evidence: coerceEvidence(g.evidence),
        conditions,
        rationale: asStr(g.rationale),
      };
    })
    // Keep a guideline if it carries any dose figure OR a titration/frequency note.
    .filter(g => g.dose_min !== null || g.dose_max !== null || g.max_daily !== null || g.titration_note !== null || g.frequency !== null)
    .slice(0, 30);

  const intake_guidance: IntakeRule[] = objArray(o.intake_guidance)
    .map(r => ({ rule: String(r.rule ?? "").trim().slice(0, 200), reason: String(r.reason ?? "").trim().slice(0, 400) }))
    .filter(r => r.rule.length > 0).slice(0, 15);

  const forms_routes: FormRoute[] = objArray(o.forms_routes)
    .map(f => ({ route: String(f.route ?? "").trim().slice(0, 100), strength: asStr(f.strength), note: asStr(f.note) }))
    .filter(f => f.route.length > 0).slice(0, 12);

  const interactions: DDInteraction[] = objArray(o.interactions)
    .map(x => ({ drug_or_class: String(x.drug_or_class ?? "").trim().toLowerCase().slice(0, 100), severity: coerceSeverity(x.severity), effect: String(x.effect ?? "").trim().slice(0, 300) }))
    .filter(x => x.drug_or_class.length > 0).slice(0, 40);

  const contraindications: ContraEntry[] = objArray(o.contraindications)
    .map(c => ({ condition: String(c.condition ?? "").trim().slice(0, 150), severity: coerceSeverity(c.severity), note: String(c.note ?? "").trim().slice(0, 400) }))
    .filter(c => c.condition.length > 0).slice(0, 20);

  const side_effects: SideEffect[] = objArray(o.side_effects)
    .map(s => ({ effect: String(s.effect ?? "").trim().slice(0, 150), frequency: asStr(s.frequency), serious: Boolean(s.serious) }))
    .filter(s => s.effect.length > 0).slice(0, 30);

  const monitoring: Monitoring[] = objArray(o.monitoring)
    .map(m => ({ parameter: String(m.parameter ?? "").trim().slice(0, 150), timing: asStr(m.timing), reason: asStr(m.reason) }))
    .filter(m => m.parameter.length > 0).slice(0, 15);

  const alternatives: Alternative[] = objArray(o.alternatives)
    .map(a => ({
      name: String(a.name ?? "").trim().slice(0, 120),
      type: (ALT_TYPES.has(a.type as AltType) ? a.type : "medication") as AltType,
      for_condition: asStr(a.for_condition),
      evidence: coerceEvidence(a.evidence),
      note: asStr(a.note),
    }))
    .filter(a => a.name.length > 0).slice(0, 20);

  return {
    generic_name: asStr(o.generic_name) ?? fallbackName,
    brand_names: strArray(o.brand_names, 15),
    drug_class: asStr(o.drug_class),
    indications,
    dosing_guidelines,
    intake_guidance,
    forms_routes,
    interactions,
    contraindications,
    side_effects,
    monitoring,
    boxed_warning: asStr(o.boxed_warning),
    pregnancy_lactation: asStr(o.pregnancy_lactation),
    alternatives,
  };
}

// ── DB write / read ───────────────────────────────────────────────────────────

interface CatalogRow { id: string; type: string; name: string; class: string | null }
type RawRow = Record<string, unknown>;

function j<T>(s: unknown, fallback: T): T {
  try { const v = JSON.parse(s as string); return Array.isArray(v) ? (v as T) : fallback; } catch { return fallback; }
}

function parseRow(row: RawRow): DrugLibraryEntry {
  return {
    id: row.id as string,
    generic_name: row.generic_name as string,
    brand_names: j(row.brand_names, [] as string[]),
    drug_class: row.drug_class as string | null,
    indications: j(row.indications, [] as Indication[]),
    dosing_guidelines: j(row.dosing_guidelines, [] as DrugDoseGuideline[]),
    intake_guidance: j(row.intake_guidance, [] as IntakeRule[]),
    forms_routes: j(row.forms_routes, [] as FormRoute[]),
    interactions: j(row.interactions, [] as DDInteraction[]),
    contraindications: j(row.contraindications, [] as ContraEntry[]),
    side_effects: j(row.side_effects, [] as SideEffect[]),
    monitoring: j(row.monitoring, [] as Monitoring[]),
    boxed_warning: row.boxed_warning as string | null,
    pregnancy_lactation: row.pregnancy_lactation as string | null,
    alternatives: j(row.alternatives, [] as Alternative[]),
    brand_alerts: j(row.brand_alerts, [] as BrandAlert[]),
    cms_notes: row.cms_notes as string | null,
    enrichment_source: row.enrichment_source as string | null,
    enrichment_reviewed: row.enrichment_reviewed as number,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

function writeEntry(libraryId: string, e: EnrichedDrug): void {
  getDb().prepare(`
    INSERT INTO drug_library (id, generic_name, brand_names, drug_class, indications, dosing_guidelines,
      intake_guidance, forms_routes, interactions, contraindications, side_effects, monitoring,
      boxed_warning, pregnancy_lactation, alternatives, enrichment_source, enrichment_reviewed, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'llm', 0, datetime('now'))
    ON CONFLICT(generic_name) DO UPDATE SET
      brand_names = excluded.brand_names,
      drug_class = excluded.drug_class,
      indications = excluded.indications,
      dosing_guidelines = excluded.dosing_guidelines,
      intake_guidance = excluded.intake_guidance,
      forms_routes = excluded.forms_routes,
      interactions = excluded.interactions,
      contraindications = excluded.contraindications,
      side_effects = excluded.side_effects,
      monitoring = excluded.monitoring,
      boxed_warning = excluded.boxed_warning,
      pregnancy_lactation = excluded.pregnancy_lactation,
      alternatives = excluded.alternatives,
      enrichment_source = 'llm',
      enrichment_reviewed = 0,
      updated_at = datetime('now')
  `).run(
    libraryId, e.generic_name, JSON.stringify(e.brand_names), e.drug_class,
    JSON.stringify(e.indications), JSON.stringify(e.dosing_guidelines),
    JSON.stringify(e.intake_guidance), JSON.stringify(e.forms_routes),
    JSON.stringify(e.interactions), JSON.stringify(e.contraindications),
    JSON.stringify(e.side_effects), JSON.stringify(e.monitoring),
    e.boxed_warning, e.pregnancy_lactation, JSON.stringify(e.alternatives),
  );
}

export function getDrugLibraryById(libraryId: string): DrugLibraryEntry | null {
  const row = getDb().prepare("SELECT * FROM drug_library WHERE id = ?").get(libraryId) as RawRow | undefined;
  return row ? parseRow(row) : null;
}

export function getDrugLibraryByCatalog(catalogId: string, reviewedOnly = false): DrugLibraryEntry | null {
  const db = getDb();
  const cat = db.prepare("SELECT drug_library_id FROM treatment_catalog WHERE id = ?").get(catalogId) as { drug_library_id: string | null } | undefined;
  if (!cat?.drug_library_id) return null;
  const cond = reviewedOnly ? "AND enrichment_reviewed = 1" : "";
  const row = db.prepare(`SELECT * FROM drug_library WHERE id = ? ${cond}`).get(cat.drug_library_id) as RawRow | undefined;
  return row ? parseRow(row) : null;
}

/** Demo/test rows never get enriched or shown (matches treatmentEnrich's skip-list). */
const SKIP_NAME = /\bdemo\b|verify only|test entry/i;

export function getAllDrugLibraryEntries(): DrugLibraryEntry[] {
  const rows = getDb().prepare("SELECT * FROM drug_library ORDER BY generic_name ASC").all() as RawRow[];
  return rows.map(parseRow).filter(e => !SKIP_NAME.test(e.generic_name));
}

export function createDrugLibraryEntry(genericName: string): { ok: boolean; id?: string; reason?: string } {
  const db = getDb();
  const name = genericName.trim();
  if (!name) return { ok: false, reason: "generic name required" };
  const existing = db.prepare("SELECT id FROM drug_library WHERE lower(generic_name) = lower(?)").get(name) as { id: string } | undefined;
  if (existing) return { ok: false, reason: "already exists" };
  const id = `drug_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  db.prepare("INSERT INTO drug_library (id, generic_name) VALUES (?, ?)").run(id, name);
  return { ok: true, id };
}

const JSON_FIELDS = new Set(["brand_names", "indications", "dosing_guidelines", "intake_guidance",
  "forms_routes", "interactions", "contraindications", "side_effects", "monitoring", "alternatives", "brand_alerts"]);
const TEXT_FIELDS = new Set(["generic_name", "drug_class", "boxed_warning", "pregnancy_lactation", "cms_notes"]);

export function updateDrugLibraryEntry(libraryId: string, patch: Record<string, unknown>): { ok: boolean } {
  const db = getDb();
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (TEXT_FIELDS.has(k)) { sets.push(`${k} = ?`); vals.push(v ?? null); }
    else if (JSON_FIELDS.has(k)) { sets.push(`${k} = ?`); vals.push(JSON.stringify(v)); }
  }
  if (sets.length === 0) return { ok: false };
  sets.push("updated_at = datetime('now')");
  vals.push(libraryId);
  const info = db.prepare(`UPDATE drug_library SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  return { ok: info.changes > 0 };
}

export function deleteDrugLibraryEntry(libraryId: string): { ok: boolean } {
  const db = getDb();
  db.prepare("UPDATE treatment_catalog SET drug_library_id = NULL WHERE drug_library_id = ?").run(libraryId);
  const info = db.prepare("DELETE FROM drug_library WHERE id = ?").run(libraryId);
  return { ok: info.changes > 0 };
}

export function addDrugBrandAlert(libraryId: string, alert: BrandAlert): { ok: boolean } {
  const db = getDb();
  const row = db.prepare("SELECT brand_alerts FROM drug_library WHERE id = ?").get(libraryId) as { brand_alerts: string } | undefined;
  if (!row) return { ok: false };
  const alerts = j<BrandAlert[]>(row.brand_alerts, []);
  alerts.push(alert);
  db.prepare("UPDATE drug_library SET brand_alerts = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(alerts), libraryId);
  return { ok: true };
}

export function removeDrugBrandAlert(libraryId: string, idx: number): { ok: boolean } {
  const db = getDb();
  const row = db.prepare("SELECT brand_alerts FROM drug_library WHERE id = ?").get(libraryId) as { brand_alerts: string } | undefined;
  if (!row) return { ok: false };
  const alerts = j<BrandAlert[]>(row.brand_alerts, []);
  if (idx < 0 || idx >= alerts.length) return { ok: false };
  alerts.splice(idx, 1);
  db.prepare("UPDATE drug_library SET brand_alerts = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(alerts), libraryId);
  return { ok: true };
}

// ── Enrich (traced) ───────────────────────────────────────────────────────────

export interface EnrichDrugResult { ok: boolean; catalogId: string; name: string; libraryId?: string; reason?: string; }

/** Extract a generic-name key from a product/catalog name (LLM canonicalises further). */
function inferGeneric(catalogName: string): string {
  return catalogName.trim()
    // strip trailing dose/form noise: "Atorvastatin 20mg tablet" → "Atorvastatin"
    .replace(/\s+\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|units?)\b.*/i, "")
    .replace(/\s+(tablet|capsule|caps?|injection|vial|pen|solution|oral|sc|im|iv)\b.*/i, "")
    .trim() || catalogName.trim();
}

export async function enrichDrugLibrary(catalogId: string): Promise<EnrichDrugResult> {
  const db = getDb();
  const row = db.prepare("SELECT id, type, name, class FROM treatment_catalog WHERE id = ?").get(catalogId) as CatalogRow | undefined;
  if (!row) return { ok: false, catalogId, name: "", reason: "catalog entry not found" };
  if (row.type !== "medication" && row.type !== "injection") return { ok: false, catalogId, name: row.name, reason: "not a medication/injection" };
  if (!isLLMEnabled()) return { ok: false, catalogId, name: row.name, reason: "no LLM provider configured" };

  const generic = inferGeneric(row.name);
  const existing = db.prepare("SELECT id FROM drug_library WHERE lower(generic_name) = lower(?)").get(generic) as { id: string } | undefined;
  const libraryId = existing?.id ?? `drug_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

  const systemPrompt = resolveDrugLibraryPrompt();
  const userContent = scrubTextForCloud(JSON.stringify({ name: row.name, generic, type: row.type, class: row.class ?? null }));
  const traceOpts = {
    generationId: newGenerationId(), reportId: null, stage: "drug_library_enrich" as const,
    systemPrompt, userMessage: userContent, maxTokens: 8192,
  };

  let metrics: LLMMetrics | undefined;
  let raw: string;
  try {
    raw = await callLLM(systemPrompt, userContent, { useSearch: true, jsonMode: true, maxTokens: 8192, onMetrics: m => { metrics = m; } });
  } catch (err) {
    writeFailureTrace(traceOpts, err);
    return { ok: false, catalogId, name: row.name, reason: err instanceof Error ? err.message : String(err) };
  }

  const parsed = parseLoose(raw);
  if (!parsed) {
    if (metrics) { const t = makeTraceCallback(traceOpts); t(Object.assign(metrics, { response: raw })); }
    return { ok: false, catalogId, name: row.name, reason: "unparseable LLM output" };
  }
  if (metrics) { const t = makeTraceCallback(traceOpts); t(Object.assign(metrics, { response: raw })); }

  const enriched = coerceDrugLibrary(parsed, generic);
  writeEntry(libraryId, enriched);
  db.prepare("UPDATE treatment_catalog SET drug_library_id = ? WHERE id = ?").run(libraryId, catalogId);
  return { ok: true, catalogId, name: row.name, libraryId };
}

export async function backfillDrugLibrary(opts?: { force?: boolean }): Promise<EnrichDrugResult[]> {
  const db = getDb();
  const rows = db.prepare("SELECT id, type, name, class, drug_library_id FROM treatment_catalog WHERE type IN ('medication','injection') ORDER BY name")
    .all() as (CatalogRow & { drug_library_id: string | null })[];
  const results: EnrichDrugResult[] = [];
  for (const row of rows) {
    if (SKIP_NAME.test(row.name)) { results.push({ ok: false, catalogId: row.id, name: row.name, reason: "skipped (demo/test)" }); continue; }
    if (row.drug_library_id && !opts?.force) {
      const lib = db.prepare("SELECT indications FROM drug_library WHERE id = ?").get(row.drug_library_id) as { indications: string | null } | undefined;
      const hasData = Array.isArray(j(lib?.indications, [] as unknown[])) && j(lib?.indications, [] as unknown[]).length > 0;
      if (hasData) { results.push({ ok: false, catalogId: row.id, name: row.name, reason: "already enriched (use force)" }); continue; }
    }
    results.push(await enrichDrugLibrary(row.id));
  }
  return results;
}

// ── Approve — flips the safety gate and feeds the interaction engine ──────────

/**
 * On approve: flip the library entry to reviewed=1, then (and only then) populate the
 * catalog's default_* columns + interaction_rules for every linked catalog entry so the
 * existing interaction engine begins evaluating them. Nothing reaches the engine before this.
 */
export async function approveDrugLibraryEntry(libraryId: string): Promise<RuleWriteResult> {
  const db = getDb();
  const info = db.prepare("UPDATE drug_library SET enrichment_reviewed = 1, updated_at = datetime('now') WHERE id = ?").run(libraryId);
  if (info.changes === 0) return { ok: false };

  const entry = getDrugLibraryById(libraryId);
  if (!entry) return { ok: true };

  const linked = db.prepare("SELECT id FROM treatment_catalog WHERE drug_library_id = ?").all(libraryId) as { id: string }[];
  if (linked.length === 0) return { ok: true };

  const interactionTokens = entry.interactions.map(i => i.drug_or_class);
  const contraStrings = entry.contraindications.map(c => c.condition);
  const sideEffectStrings = entry.side_effects.map(s => s.effect);
  const flags = entry.drug_class ? [entry.drug_class.toLowerCase().replace(/\s+/g, "-").slice(0, 40)] : [];

  // Catalog default_* columns (drive the DDI/flag matchers directly — reviewed=1 now).
  const updCat = db.prepare(
    "UPDATE treatment_catalog SET default_side_effects = ?, default_interactions = ?, default_contraindications = ?, flags = ?, enrichment_source = 'llm', enrichment_reviewed = 1 WHERE id = ?",
  );
  for (const cat of linked) {
    updCat.run(JSON.stringify(sideEffectStrings), JSON.stringify(interactionTokens), JSON.stringify(contraStrings), JSON.stringify(flags), cat.id);
  }

  // Condition-contraindication interaction_rules (reviewed=1 — the human just approved the entry).
  const relevant = entry.contraindications.filter(c => c.severity === "warning" || c.severity === "contra");
  const ins = db.prepare(`
    INSERT OR REPLACE INTO interaction_rules
      (id, scope_type, scope_value, trigger_pattern, severity, flags, description, advisory_subject, requires_active, source, reviewed)
    VALUES (?, 'catalog_id', ?, ?, ?, '[]', ?, NULL, 1, 'llm', 1)
  `);
  let geminiAuthError = false, claudeAvailable: boolean | undefined;
  for (let ci = 0; ci < relevant.length; ci++) {
    const c = relevant[ci];
    const gen = await generateConditionPattern(c.condition);
    if (gen.geminiAuthError) { geminiAuthError = true; claudeAvailable = gen.claudeAvailable; }
    const description = `${entry.generic_name}: ${c.note || c.condition} — discuss with your doctor.`;
    for (const cat of linked) {
      ins.run(`drug_contra_${libraryId.slice(-8)}_${ci}_${cat.id.slice(-8)}`, cat.id, gen.pattern, c.severity === "contra" ? "contra" : "warning", description);
    }
  }

  return { ok: true, geminiAuthError: geminiAuthError || undefined, claudeAvailable: geminiAuthError ? claudeAvailable : undefined };
}
