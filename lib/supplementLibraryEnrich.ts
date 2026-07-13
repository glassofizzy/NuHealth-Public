import "server-only";
import { getDb } from "./db";
import { callLLM, isLLMEnabled } from "./aiProvider";
import { scrubTextForCloud } from "./piiScrubber";
import { randomUUID } from "crypto";
import { writeContraindicationRules, writeAntagonistRules, generateConditionPattern } from "./supplementInteractionRules";
import type { RuleWriteResult } from "./supplementInteractionRules";

/**
 * Supplement Library enrichment — Workstream B extension for nutrition.
 *
 * LLM-seeds per-compound dosage guidelines, form comparison, use cases,
 * intake guidance (timing/food/antagonists/synergies), and contraindications.
 * Brand alerts are manual-only (admin curated via the CMS).
 *
 * Everything lands enrichment_reviewed=0. The drawer only shows reviewed=1 data.
 */

// ── Predicate-based dosing model ──────────────────────────────────────────────
// Each dose guideline carries a small predicate list evaluated against a
// DosingContext (see matchDosing). Adding a new dosing factor = one enum value
// on DoseFactor + one field on DosingContext — no schema migration.

export type DoseFactor =
  | "age" | "sex" | "life_stage" | "weight_kg" | "biomarker"
  | "active_condition" | "active_treatment" | "goal"
  | "active_symptom" | "reported_side_effect";

export type DoseOp = "eq" | "lt" | "lte" | "gt" | "gte" | "between" | "matches" | "present";

export interface DosePredicate {
  factor: DoseFactor;
  key?: string | null;   // biomarker id ("vitamin_d_25oh"), drug class ("statin"), goal id
  op: DoseOp;
  value?: string | number | [number, number] | null;
}

export type DoseKind = "rda" | "ai" | "general" | "repletion" | "maintenance" | "therapeutic" | "performance";
export type DoseUnit = "mg" | "mcg" | "IU" | "g";
export type EvidenceLevel = "strong" | "moderate" | "weak" | "emerging";

export interface DoseGuideline {
  label: string | null;            // optional override; else derived from kind + conditions
  kind: DoseKind;
  evidence: EvidenceLevel;         // confidence gate — only strong/moderate situational surface
  conditions: DosePredicate[];     // ALL must pass; [] = always-on baseline
  dose_min: number | null;
  dose_max: number | null;         // point dose = min===max
  dose_per_kg: number | null;      // weight-scaled alternative
  unit: DoseUnit;
  ul: number | null;               // per-guideline ceiling, same unit
  protocol_phase: "loading" | "maintenance" | null;
  protocol_note: string | null;    // "20 g/day split 4×5 g for 5–7 days"
  rationale: string | null;        // short "why", for drawer/insight
}

export interface SupplementLibraryEntry {
  id: string;
  compound: string;
  rda_display: string | null;
  dosing_guidelines: DoseGuideline[];
  ul_mg: number | null;
  ul_display: string | null;
  absorption_window_mg: number | null;
  forms: FormVariant[];
  form_recommendation: string | null;
  use_cases: UseCase[];
  intake_guidance: IntakeRule[];
  synergies: NutrientRelation[];
  antagonists: NutrientRelation[];
  contraindications: ContraEntry[];
  brand_alerts: BrandAlert[];
  cms_notes: string | null;
  enrichment_source: string | null;
  enrichment_reviewed: number;
  created_at: string;
  updated_at: string;
}

export interface FormVariant {
  form: string;
  elemental_pct: number | null;
  recommended: boolean;
  absorption_note: string;
}
export interface UseCase { label: string; evidence: "strong" | "moderate" | "weak" | "emerging"; }
export interface IntakeRule { rule: string; reason: string; }
export interface NutrientRelation { compound: string; benefit?: string; effect?: string; }
export interface ContraEntry { condition: string; note: string; severity: "contra" | "warning" | "caution" | "info"; }
export interface BrandAlert {
  brand: string;
  date: string;
  type: "recall" | "contamination" | "complaint" | "advisory";
  note: string;
  source: string;
}

interface EnrichedLibrary {
  rda_display: string | null;
  dosing_guidelines: DoseGuideline[];
  ul_mg: number | null;
  ul_display: string | null;
  absorption_window_mg: number | null;
  forms: FormVariant[];
  form_recommendation: string | null;
  use_cases: UseCase[];
  intake_guidance: IntakeRule[];
  synergies: NutrientRelation[];
  antagonists: NutrientRelation[];
  contraindications: ContraEntry[];
}

const SYSTEM_PROMPT = `You are a clinical nutrition and pharmacology data assistant. Given ONE supplement compound (name, catalog form), return its well-established dosage guidelines, form comparison, use cases, intake timing rules, synergies, antagonists, and condition contraindications. Ground everything in authoritative public sources.

AUTHORITATIVE SOURCES — prefer and cross-check:
NIH Office of Dietary Supplements (ODS), EFSA (European Food Safety Authority), FNB/IOM Dietary Reference Intakes (for RDA + Tolerable Upper Intake Level), ConsumerLab, Natural Medicines Database (where available).

GUARDRAILS:
- ADVISORY ONLY. Every statement is "discuss with your doctor" guidance, never a directive.
- ul_mg must be the Tolerable Upper Intake Level (UL) from FNB/IOM specifically — not a custom number.
- absorption_window_mg: set this when pharmacokinetic data shows absorption efficiency decreases above a per-dose threshold — even if the limit is soft rather than absolute. Examples: calcium ~500 mg elemental per sitting, vitamin C ~500 mg, CoQ10 ~200 mg per meal (dose-dependent saturation), B12 high-dose passive absorption plateau, magnesium ~350 mg per dose (beyond this osmotic effects dominate), iron variable. Return null only when no dose-dependent absorption data exists.
- intake_guidance covers: food co-administration (fat-soluble vitamins need fat), temperature (probiotics — avoid hot liquids within 30 min), timing (B12 in morning, magnesium at night), separation from antagonists (calcium and iron — 2h gap), and beverage interactions (iron and tea/coffee tannins).
- synergies: well-documented nutritional partnerships only (Vitamin D + K2, Iron + Vitamin C, Magnesium + B6, Zinc + Vitamin A).
- antagonists: well-documented competitive absorption (Calcium vs Iron, Zinc vs Copper, Iron vs Tea tannins, Calcium vs Magnesium at very high doses).
- brand_alerts: leave as an empty array — brand safety is curated manually by the admin. Do NOT populate it.
- evidence levels: "strong" = systematic reviews/RCTs, "moderate" = consistent observational data, "weak" = limited/mixed studies, "emerging" = early research only.
- Return null fields rather than guessing. Coverage is less important than accuracy.

Return ONLY valid JSON (no markdown, no code fences):
{
  "rda_display": "Summary note e.g. '1,000–1,200 mg/day adults; 1,300 mg teens'" or null,
  "dosing_guidelines": [
    { "kind": "rda", "evidence": "strong", "conditions": [{"factor":"sex","op":"eq","value":"female"},{"factor":"age","op":"between","value":[19,50]}], "dose_min": 310, "dose_max": 320, "dose_per_kg": null, "unit": "mg", "ul": 350, "protocol_phase": null, "protocol_note": null, "rationale": "FNB/IOM RDA, adult women" },
    { "kind": "rda", "evidence": "strong", "conditions": [{"factor":"sex","op":"eq","value":"male"},{"factor":"age","op":"between","value":[19,50]}], "dose_min": 400, "dose_max": 420, "dose_per_kg": null, "unit": "mg", "ul": 350, "protocol_phase": null, "protocol_note": null, "rationale": "FNB/IOM RDA, adult men" }
  ],
  "ul_mg": 2500,
  "ul_display": "2,500 mg/day (NIH FNB)" or null,
  "absorption_window_mg": 500 or null,
  "forms": [
    { "form": "Calcium Citrate", "elemental_pct": 21, "recommended": true, "absorption_note": "Well-absorbed with or without food" },
    { "form": "Calcium Carbonate", "elemental_pct": 40, "recommended": false, "absorption_note": "Requires stomach acid — take with food" }
  ],
  "form_recommendation": "Calcium citrate is preferred for those with low stomach acid or taking PPIs; calcium carbonate is fine with meals and less expensive." or null,
  "use_cases": [
    { "label": "Bone density", "evidence": "strong" },
    { "label": "Muscle contraction", "evidence": "strong" }
  ],
  "intake_guidance": [
    { "rule": "Split doses above 500 mg elemental", "reason": "Body absorbs at most ~500 mg elemental calcium per sitting; splitting maximises daily uptake" },
    { "rule": "Separate from iron supplements by 2h", "reason": "Calcium competes with iron for intestinal absorption" }
  ],
  "synergies": [
    { "compound": "Vitamin D3", "benefit": "Vitamin D is required for calcium absorption in the gut" }
  ],
  "antagonists": [
    { "compound": "Iron", "effect": "Calcium significantly reduces iron absorption when taken together — space doses by at least 2 hours" }
  ],
  "contraindications": [
    { "condition": "Hypercalcaemia", "note": "Additional calcium supplementation contraindicated — discuss with your doctor", "severity": "warning" },
    { "condition": "Kidney stones (calcium oxalate)", "note": "High-dose calcium supplementation may increase risk — discuss with your doctor", "severity": "caution" }
  ]
}

IMPORTANT for dosing_guidelines — a predicate-based model. Each guideline is a dose (range or
per-kg) that applies only when ALL of its "conditions" predicates match the user:
- kind: "rda"/"ai" for essential-nutrient reference intakes (FNB/IOM); "general" for a non-nutrient
  baseline supplemental dose (e.g. CoQ10 100–200); "repletion" for correcting a deficiency;
  "maintenance" for ongoing upkeep; "therapeutic" for condition-specific doses; "performance".
- evidence: "strong"=systematic reviews/RCTs, "moderate"=consistent data, "weak"=limited/mixed,
  "emerging"=early. Only emit situational (condition/treatment/biomarker) doses you are
  high-confidence about. Symptom-gated rows MUST be "weak" or "emerging".
- conditions: an array of predicates, each { factor, key?, op, value? }. [] = an always-on baseline.
    factor ∈ age | sex | life_stage | weight_kg | biomarker | active_condition | active_treatment
            | goal | active_symptom | reported_side_effect
    op ∈ eq | lt | lte | gt | gte | between | matches | present
    - age/weight_kg: numeric, op between uses value [min,max].
    - sex: value "male"|"female". life_stage: value "pregnant"|"lactating".
    - biomarker: key = biomarker id (e.g. "vitamin_d_25oh","ferritin","vitamin_b12"), op lt/gt/between vs value.
    - active_condition: op "matches", value = plain condition name (e.g. "migraine"). DO NOT write a regex.
    - active_treatment: key = drug/class (e.g. "statin","ppi","metformin"), op "present".
    - reported_side_effect: op "matches", value = effect name (e.g. "diarrhea|loose stool").
    - active_symptom: op "matches", value = symptom (e.g. "fatigue").
- dose_min/dose_max: the dose range in "unit" (equal = point dose). dose_per_kg: weight-scaled
  alternative (leave dose_min/max null when using per-kg). unit ∈ mg|mcg|IU|g (pick the natural unit —
  vit D in IU, B12 in mcg, creatine in g).
- ul: per-guideline ceiling in the same unit, only if it differs from the global ul_mg.
- protocol_phase "loading"|"maintenance" + protocol_note for staged regimens.
- rationale: one short clause explaining when/why this dose applies.
- A reported_side_effect guideline should LOWER the dose or suggest a gentler form (in rationale),
  never raise it.

WORKED EXAMPLES (mirror these shapes for the given compound):
- Vitamin D: baseline { kind:"maintenance", conditions:[], dose_min:1000, dose_max:2000, unit:"IU" };
  repletion { kind:"repletion", evidence:"strong", conditions:[{"factor":"biomarker","key":"vitamin_d_25oh","op":"lt","value":20}], dose_min:50000, unit:"IU", protocol_phase:"loading", protocol_note:"50,000 IU weekly × 8 weeks, then re-test" }.
- CoQ10: { kind:"general", conditions:[], dose_min:100, dose_max:200, unit:"mg" };
  { kind:"therapeutic", evidence:"moderate", conditions:[{"factor":"active_treatment","key":"statin","op":"present"}], dose_min:100, dose_max:200, unit:"mg", rationale:"statins deplete CoQ10" };
  { kind:"therapeutic", evidence:"moderate", conditions:[{"factor":"active_condition","op":"matches","value":"migraine"}], dose_min:300, dose_max:600, unit:"mg" }.
- Creatine: { kind:"performance", conditions:[], dose_per_kg:0.3, unit:"g", protocol_phase:"loading", protocol_note:"0.3 g/kg/day split 4×/day for 5–7 days" };
  { kind:"maintenance", conditions:[], dose_min:3, dose_max:5, unit:"g", protocol_phase:"maintenance" }.
- Magnesium tolerability: { kind:"maintenance", conditions:[{"factor":"reported_side_effect","op":"matches","value":"diarrhea|loose stool"}], dose_min:200, unit:"mg", rationale:"reduce/split or switch to glycinate to ease GI effects" }.
- Symptom (low-evidence): { kind:"repletion", evidence:"weak", conditions:[{"factor":"active_symptom","op":"matches","value":"fatigue"}], ... }.`;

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

const DOSE_FACTORS = new Set<DoseFactor>([
  "age", "sex", "life_stage", "weight_kg", "biomarker",
  "active_condition", "active_treatment", "goal", "active_symptom", "reported_side_effect",
]);
const DOSE_OPS = new Set<DoseOp>(["eq", "lt", "lte", "gt", "gte", "between", "matches", "present"]);
const DOSE_KINDS = new Set<DoseKind>(["rda", "ai", "general", "repletion", "maintenance", "therapeutic", "performance"]);
const DOSE_UNITS = new Set<DoseUnit>(["mg", "mcg", "IU", "g"]);
const EVIDENCE = new Set<EvidenceLevel>(["strong", "moderate", "weak", "emerging"]);

export function coercePredicate(v: unknown): DosePredicate | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  if (!DOSE_FACTORS.has(p.factor as DoseFactor)) return null;
  if (!DOSE_OPS.has(p.op as DoseOp)) return null;
  let value: DosePredicate["value"] = null;
  if (Array.isArray(p.value) && p.value.length === 2) value = [Number(p.value[0]), Number(p.value[1])];
  else if (typeof p.value === "number" || typeof p.value === "string") value = p.value;
  return {
    factor: p.factor as DoseFactor,
    key: asStr(p.key),
    op: p.op as DoseOp,
    value,
  };
}

export function coerceGuideline(v: unknown): DoseGuideline | null {
  if (!v || typeof v !== "object") return null;
  const g = v as Record<string, unknown>;
  const dose_min = asNum(g.dose_min);
  const dose_max = asNum(g.dose_max);
  const dose_per_kg = asNum(g.dose_per_kg);
  // Must carry at least one dose figure.
  if (dose_min === null && dose_max === null && dose_per_kg === null) return null;
  const conditions = (Array.isArray(g.conditions) ? g.conditions : [])
    .map(coercePredicate)
    .filter((p): p is DosePredicate => p !== null)
    .slice(0, 8);
  const phase = g.protocol_phase === "loading" || g.protocol_phase === "maintenance" ? g.protocol_phase : null;
  return {
    label: asStr(g.label),
    kind: (DOSE_KINDS.has(g.kind as DoseKind) ? g.kind : "general") as DoseKind,
    evidence: (EVIDENCE.has(g.evidence as EvidenceLevel) ? g.evidence : "moderate") as EvidenceLevel,
    conditions,
    dose_min,
    dose_max: dose_max ?? dose_min,
    dose_per_kg,
    unit: (DOSE_UNITS.has(g.unit as DoseUnit) ? g.unit : "mg") as DoseUnit,
    ul: asNum(g.ul),
    protocol_phase: phase,
    protocol_note: asStr(g.protocol_note),
    rationale: asStr(g.rationale),
  };
}

export function coerceSupplementLibrary(parsed: unknown): EnrichedLibrary {
  const o = (parsed ?? {}) as Record<string, unknown>;

  const dosing_guidelines: DoseGuideline[] = (Array.isArray(o.dosing_guidelines) ? o.dosing_guidelines : [])
    .map(coerceGuideline)
    .filter((g): g is DoseGuideline => g !== null)
    .slice(0, 40);

  const forms: FormVariant[] = (Array.isArray(o.forms) ? o.forms : [])
    .filter((f): f is Record<string, unknown> => f && typeof f === "object")
    .map(f => ({
      form: String(f.form ?? "").trim().slice(0, 100),
      elemental_pct: asNum(f.elemental_pct),
      recommended: Boolean(f.recommended),
      absorption_note: String(f.absorption_note ?? "").trim().slice(0, 300),
    }))
    .filter(f => f.form.length > 0)
    .slice(0, 12);

  const evidenceLevels = new Set(["strong", "moderate", "weak", "emerging"]);
  const use_cases: UseCase[] = (Array.isArray(o.use_cases) ? o.use_cases : [])
    .filter((u): u is Record<string, unknown> => u && typeof u === "object")
    .map(u => ({
      label: String(u.label ?? "").trim().slice(0, 100),
      evidence: (evidenceLevels.has(u.evidence as string) ? u.evidence : "moderate") as UseCase["evidence"],
    }))
    .filter(u => u.label.length > 0)
    .slice(0, 20);

  const intake_guidance: IntakeRule[] = (Array.isArray(o.intake_guidance) ? o.intake_guidance : [])
    .filter((r): r is Record<string, unknown> => r && typeof r === "object")
    .map(r => ({
      rule: String(r.rule ?? "").trim().slice(0, 200),
      reason: String(r.reason ?? "").trim().slice(0, 400),
    }))
    .filter(r => r.rule.length > 0)
    .slice(0, 15);

  const synergies: NutrientRelation[] = (Array.isArray(o.synergies) ? o.synergies : [])
    .filter((s): s is Record<string, unknown> => s && typeof s === "object")
    .map(s => ({ compound: String(s.compound ?? "").trim().slice(0, 100), benefit: asStr(s.benefit) ?? undefined }))
    .filter(s => s.compound.length > 0)
    .slice(0, 10);

  const antagonists: NutrientRelation[] = (Array.isArray(o.antagonists) ? o.antagonists : [])
    .filter((a): a is Record<string, unknown> => a && typeof a === "object")
    .map(a => ({ compound: String(a.compound ?? "").trim().slice(0, 100), effect: asStr(a.effect) ?? undefined }))
    .filter(a => a.compound.length > 0)
    .slice(0, 10);

  const severities = new Set(["contra", "warning", "caution", "info"]);
  const contraindications: ContraEntry[] = (Array.isArray(o.contraindications) ? o.contraindications : [])
    .filter((c): c is Record<string, unknown> => c && typeof c === "object")
    .map(c => ({
      condition: String(c.condition ?? "").trim().slice(0, 150),
      note: String(c.note ?? "").trim().slice(0, 400),
      severity: (severities.has(c.severity as string) ? c.severity : "caution") as ContraEntry["severity"],
    }))
    .filter(c => c.condition.length > 0)
    .slice(0, 15);

  return {
    rda_display: asStr(o.rda_display),
    dosing_guidelines,
    ul_mg: asNum(o.ul_mg),
    ul_display: asStr(o.ul_display),
    absorption_window_mg: asNum(o.absorption_window_mg),
    forms,
    form_recommendation: asStr(o.form_recommendation),
    use_cases,
    intake_guidance,
    synergies,
    antagonists,
    contraindications,
  };
}

function inferCompound(catalogName: string): string {
  // Extract canonical compound name from a specific product name.
  // e.g. "Calcium Citrate" → "Calcium", "Magnesium Glycinate" → "Magnesium",
  // "Vitamin D3 5000 IU" → "Vitamin D", "CoQ10" → "CoQ10"
  const name = catalogName.trim();
  const patterns: [RegExp, string][] = [
    [/\bvitamin\s+d3?\b/i, "Vitamin D"],
    [/\bvitamin\s+k2?\b/i, "Vitamin K"],
    [/\bvitamin\s+c\b/i, "Vitamin C"],
    [/\bvitamin\s+b12\b/i, "Vitamin B12"],
    [/\bvitamin\s+b6\b/i, "Vitamin B6"],
    [/\bvitamin\s+b\d+\b/i, "B Vitamins"],
    [/\bvitamin\s+a\b/i, "Vitamin A"],
    [/\bvitamin\s+e\b/i, "Vitamin E"],
    [/\bvitamin\s+(\w+)\b/i, "Vitamin"],
    [/\bcalcium\b/i, "Calcium"],
    [/\bmagnesium\b/i, "Magnesium"],
    [/\bzinc\b/i, "Zinc"],
    [/\biron\b/i, "Iron"],
    [/\bcoq10\b|\bcoenzyme\s*q10\b|\bubiquinol\b|\bubiquinone\b/i, "CoQ10"],
    [/\bomega.?3\b|\bfish\s+oil\b|\bepa\b|\bdha\b/i, "Omega-3"],
    [/\bprobiotic/i, "Probiotics"],
    [/\bfolate\b|\bfolic\s+acid\b/i, "Folate"],
    [/\bmelatonin\b/i, "Melatonin"],
    [/\bselenium\b/i, "Selenium"],
    [/\biodine\b/i, "Iodine"],
    [/\bcholine\b/i, "Choline"],
    [/\basht?agandha\b|\bwithania\b/i, "Ashwagandha"],
    [/\bcurcumin\b|\bturmeric\b/i, "Curcumin"],
    [/\bberberine\b/i, "Berberine"],
    [/\bcollagen\b/i, "Collagen"],
    [/\bglutathione\b/i, "Glutathione"],
    [/\bnac\b|\bn.acetyl.cysteine\b/i, "NAC"],
    [/\bspermidine\b/i, "Spermidine"],
    [/\balpha.lipoic\b|\bala\b/i, "Alpha-Lipoic Acid"],
  ];
  for (const [re, compound] of patterns) {
    if (re.test(name)) return typeof compound === "string" ? compound : name;
  }
  // Fallback: take first word(s) before a salt suffix
  return name.replace(/\s+(citrate|carbonate|glycinate|malate|oxide|sulfate|gluconate|chelate|caps?|tablet|mg|iu|mcg|g\b).*/i, "").trim() || name;
}

interface CatalogRow { id: string; type: string; name: string; class: string | null }

function writeLibraryEntry(libraryId: string, compound: string, enriched: EnrichedLibrary): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(`
      INSERT INTO supplement_library (id, compound, rda_display, dosing_guidelines, ul_mg, ul_display, absorption_window_mg,
        forms, form_recommendation, use_cases, intake_guidance, synergies, antagonists,
        contraindications, enrichment_source, enrichment_reviewed, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'llm', 0, datetime('now'))
      ON CONFLICT(compound) DO UPDATE SET
        rda_display = excluded.rda_display,
        dosing_guidelines = excluded.dosing_guidelines,
        ul_mg = excluded.ul_mg,
        ul_display = excluded.ul_display,
        absorption_window_mg = excluded.absorption_window_mg,
        forms = excluded.forms,
        form_recommendation = excluded.form_recommendation,
        use_cases = excluded.use_cases,
        intake_guidance = excluded.intake_guidance,
        synergies = excluded.synergies,
        antagonists = excluded.antagonists,
        contraindications = excluded.contraindications,
        enrichment_source = 'llm',
        enrichment_reviewed = 0,
        updated_at = datetime('now')
    `).run(
      libraryId, compound,
      enriched.rda_display, JSON.stringify(enriched.dosing_guidelines),
      enriched.ul_mg, enriched.ul_display, enriched.absorption_window_mg,
      JSON.stringify(enriched.forms), enriched.form_recommendation,
      JSON.stringify(enriched.use_cases), JSON.stringify(enriched.intake_guidance),
      JSON.stringify(enriched.synergies), JSON.stringify(enriched.antagonists),
      JSON.stringify(enriched.contraindications),
    );
  })();
}

/**
 * Best-effort: expand each `active_condition` predicate's plain condition name into a
 * robust case-insensitive regex (synonyms/abbreviations) via generateConditionPattern,
 * so matching catches label variants ("CKD" ↔ "chronic kidney disease"). Mutates in place.
 * Failures leave the plain value (still a valid regex). Only expands values without `|`.
 */
export async function ensureIndicationPatterns(guidelines: DoseGuideline[]): Promise<void> {
  for (const g of guidelines) {
    for (const p of g.conditions) {
      if (p.factor !== "active_condition") continue;
      if (typeof p.value !== "string" || !p.value.trim() || p.value.includes("|")) continue;
      try {
        const { pattern } = await generateConditionPattern(p.value);
        if (pattern && pattern.length <= 300) p.value = pattern;
      } catch { /* keep plain value */ }
    }
  }
}

export interface EnrichLibraryResult { ok: boolean; catalogId: string; name: string; libraryId?: string; reason?: string; }

export async function enrichSupplementLibrary(catalogId: string): Promise<EnrichLibraryResult> {
  const row = getDb().prepare("SELECT id, type, name, class FROM treatment_catalog WHERE id = ?").get(catalogId) as CatalogRow | undefined;
  if (!row) return { ok: false, catalogId, name: "", reason: "catalog entry not found" };
  if (row.type !== "supplement") return { ok: false, catalogId, name: row.name, reason: "not a supplement" };
  if (!isLLMEnabled()) return { ok: false, catalogId, name: row.name, reason: "no LLM provider configured" };

  const compound = inferCompound(row.name);
  const db = getDb();

  // Check if a library entry already exists for this compound.
  let existing = db.prepare("SELECT id FROM supplement_library WHERE lower(compound) = lower(?)").get(compound) as { id: string } | undefined;
  const libraryId = existing?.id ?? `supl_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

  const userContent = scrubTextForCloud(JSON.stringify({ name: row.name, compound, type: row.type, class: row.class ?? null }));
  let raw: string;
  try {
    raw = await callLLM(SYSTEM_PROMPT, userContent, { useSearch: true, jsonMode: true, maxTokens: 8192 });
  } catch (err) {
    return { ok: false, catalogId, name: row.name, reason: err instanceof Error ? err.message : String(err) };
  }

  const parsed = parseLoose(raw);
  if (!parsed) return { ok: false, catalogId, name: row.name, reason: "unparseable LLM output" };

  const enriched = coerceSupplementLibrary(parsed);
  await ensureIndicationPatterns(enriched.dosing_guidelines);
  writeLibraryEntry(libraryId, compound, enriched);

  // Link catalog entry to library entry.
  db.prepare("UPDATE treatment_catalog SET library_id = ? WHERE id = ?").run(libraryId, catalogId);

  return { ok: true, catalogId, name: row.name, libraryId };
}

export async function backfillSupplementLibrary(opts?: { force?: boolean }): Promise<EnrichLibraryResult[]> {
  const db = getDb();
  const rows = db.prepare("SELECT id, type, name, class, library_id FROM treatment_catalog WHERE type = 'supplement' ORDER BY name")
    .all() as (CatalogRow & { library_id: string | null })[];
  const results: EnrichLibraryResult[] = [];
  for (const row of rows) {
    if (row.library_id && !opts?.force) {
      // "Enrich unfilled" also (re)fills entries whose dosing_guidelines are empty —
      // e.g. non-RDA compounds the rda_ranges→v59 migration left with no guideline.
      const lib = db.prepare("SELECT dosing_guidelines FROM supplement_library WHERE id = ?").get(row.library_id) as { dosing_guidelines: string | null } | undefined;
      let guidelines: unknown = [];
      try { guidelines = JSON.parse(lib?.dosing_guidelines || "[]"); } catch { /* treat as empty */ }
      const hasGuidelines = Array.isArray(guidelines) && guidelines.length > 0;
      if (hasGuidelines) {
        results.push({ ok: false, catalogId: row.id, name: row.name, reason: "already enriched (use force)" });
        continue;
      }
    }
    results.push(await enrichSupplementLibrary(row.id));
  }
  return results;
}

// ── Read helpers ──────────────────────────────────────────────────────────────

type RawRow = Record<string, unknown>;

function parseLibraryRow(row: RawRow): SupplementLibraryEntry {
  const j = (s: unknown, fallback: unknown[] = []): unknown[] => {
    try { const v = JSON.parse(s as string); return Array.isArray(v) ? v : fallback; } catch { return fallback; }
  };
  return {
    id: row.id as string,
    compound: row.compound as string,
    rda_display: row.rda_display as string | null,
    dosing_guidelines: j(row.dosing_guidelines) as DoseGuideline[],
    ul_mg: row.ul_mg as number | null,
    ul_display: row.ul_display as string | null,
    absorption_window_mg: row.absorption_window_mg as number | null,
    forms: j(row.forms) as FormVariant[],
    form_recommendation: row.form_recommendation as string | null,
    use_cases: j(row.use_cases) as UseCase[],
    intake_guidance: j(row.intake_guidance) as IntakeRule[],
    synergies: j(row.synergies) as NutrientRelation[],
    antagonists: j(row.antagonists) as NutrientRelation[],
    contraindications: j(row.contraindications) as ContraEntry[],
    brand_alerts: j(row.brand_alerts) as BrandAlert[],
    cms_notes: row.cms_notes as string | null,
    enrichment_source: row.enrichment_source as string | null,
    enrichment_reviewed: row.enrichment_reviewed as number,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

export function getSupplementLibraryByCatalog(catalogId: string, reviewedOnly = false): SupplementLibraryEntry | null {
  const db = getDb();
  const cat = db.prepare("SELECT library_id FROM treatment_catalog WHERE id = ?").get(catalogId) as { library_id: string | null } | undefined;
  if (!cat?.library_id) return null;
  const cond = reviewedOnly ? "AND enrichment_reviewed = 1" : "";
  const row = db.prepare(`SELECT * FROM supplement_library WHERE id = ? ${cond}`).get(cat.library_id) as RawRow | undefined;
  return row ? parseLibraryRow(row) : null;
}

export function getSupplementLibraryById(libraryId: string): SupplementLibraryEntry | null {
  const row = getDb().prepare("SELECT * FROM supplement_library WHERE id = ?").get(libraryId) as RawRow | undefined;
  return row ? parseLibraryRow(row) : null;
}

export function getAllSupplementLibraryEntries(): SupplementLibraryEntry[] {
  const rows = getDb().prepare("SELECT * FROM supplement_library ORDER BY compound ASC").all() as RawRow[];
  return rows.map(parseLibraryRow);
}

export async function approveSupplementLibraryEntry(libraryId: string): Promise<RuleWriteResult> {
  const db = getDb();
  const info = db.prepare("UPDATE supplement_library SET enrichment_reviewed = 1, updated_at = datetime('now') WHERE id = ?").run(libraryId);
  if (info.changes === 0) return { ok: false };

  const rawEntry = db.prepare("SELECT * FROM supplement_library WHERE id = ?").get(libraryId) as RawRow | undefined;
  if (!rawEntry) return { ok: true };
  const entry = parseLibraryRow(rawEntry);

  // Backfill indication patterns for any manually-added condition predicates.
  const before = JSON.stringify(entry.dosing_guidelines);
  await ensureIndicationPatterns(entry.dosing_guidelines);
  if (JSON.stringify(entry.dosing_guidelines) !== before) {
    updateSupplementLibraryEntry(libraryId, { dosing_guidelines: entry.dosing_guidelines });
  }

  // Write Tier-1 interaction rules (reviewed=0 — admin approves each in CMS).
  writeAntagonistRules(entry);
  const contraResult = await writeContraindicationRules(entry);

  return {
    ok: true,
    geminiAuthError: contraResult.geminiAuthError,
    claudeAvailable: contraResult.claudeAvailable,
  };
}

export function updateSupplementLibraryEntry(libraryId: string, patch: Partial<{
  compound: string;
  rda_display: string | null;
  dosing_guidelines: DoseGuideline[];
  ul_mg: number | null;
  ul_display: string | null;
  absorption_window_mg: number | null;
  forms: FormVariant[];
  form_recommendation: string | null;
  use_cases: UseCase[];
  intake_guidance: IntakeRule[];
  synergies: NutrientRelation[];
  antagonists: NutrientRelation[];
  contraindications: ContraEntry[];
  cms_notes: string | null;
}>): { ok: boolean } {
  const db = getDb();
  const allowed = ["compound", "rda_display", "ul_mg", "ul_display", "absorption_window_mg",
    "form_recommendation", "cms_notes"];
  const jsonFields = ["dosing_guidelines", "forms", "use_cases", "intake_guidance", "synergies", "antagonists", "contraindications"];
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (allowed.includes(k)) { sets.push(`${k} = ?`); vals.push(v); }
    else if (jsonFields.includes(k)) { sets.push(`${k} = ?`); vals.push(JSON.stringify(v)); }
  }
  if (sets.length === 0) return { ok: false };
  sets.push("updated_at = datetime('now')");
  vals.push(libraryId);
  const info = db.prepare(`UPDATE supplement_library SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  return { ok: info.changes > 0 };
}

// ── Predicate matcher ─────────────────────────────────────────────────────────

export interface DosingContext {
  age: number | null;
  sex: "male" | "female" | null;
  life_stage: string | null;
  weight_kg: number | null;
  biomarkers: Record<string, number>;                         // latest value per biomarker id
  activeConditions: string[];                                 // condition labels
  activeTreatments: Array<{ label: string; class: string | null }>;
  goals: string[];
  activeSymptoms: string[];
  reportedSideEffects: string[];                              // per-record
}

export interface MatchedDosing {
  baseline: DoseGuideline | null;
  situational: DoseGuideline[];
  protocol: DoseGuideline[];
  suppressedLowConfidence: number;
}

const DEMOGRAPHIC_FACTORS = new Set<DoseFactor>(["age", "sex", "life_stage", "weight_kg"]);

function textMatch(value: unknown, haystack: string[]): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  let re: RegExp;
  try { re = new RegExp(value, "i"); } catch { re = new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); }
  return haystack.some(h => re.test(h));
}

function numCompare(op: DoseOp, x: number, value: DosePredicate["value"]): boolean {
  if (op === "between" && Array.isArray(value)) return x >= value[0] && x <= value[1];
  const n = typeof value === "number" ? value : NaN;
  if (Number.isNaN(n)) return false;
  switch (op) {
    case "eq": return x === n;
    case "lt": return x < n;
    case "lte": return x <= n;
    case "gt": return x > n;
    case "gte": return x >= n;
    default: return false;
  }
}

/**
 * Evaluates one predicate against the context.
 * Null-policy: demographic predicates with unknown context PASS (degrade gracefully);
 * situational predicates with absent data FAIL (require positive evidence to fire).
 */
function evalPredicate(p: DosePredicate, ctx: DosingContext): boolean {
  const demographicUnknownPass = DEMOGRAPHIC_FACTORS.has(p.factor);
  switch (p.factor) {
    case "age":
      return ctx.age == null ? demographicUnknownPass : numCompare(p.op, ctx.age, p.value);
    case "weight_kg":
      return ctx.weight_kg == null ? demographicUnknownPass : numCompare(p.op, ctx.weight_kg, p.value);
    case "sex":
      return ctx.sex == null ? true : ctx.sex === p.value;
    case "life_stage":
      return ctx.life_stage == null ? true : ctx.life_stage === p.value;
    case "biomarker": {
      if (!p.key || !(p.key in ctx.biomarkers)) return false;
      return numCompare(p.op, ctx.biomarkers[p.key], p.value);
    }
    case "active_condition":
      return textMatch(p.value, ctx.activeConditions);
    case "active_treatment": {
      const needle = p.key ?? (typeof p.value === "string" ? p.value : "");
      if (!needle) return false;
      const hay = ctx.activeTreatments.flatMap(t => [t.label, t.class ?? ""]);
      return textMatch(needle, hay);
    }
    case "goal":
      return textMatch(p.key ?? p.value, ctx.goals);
    case "active_symptom":
      return textMatch(p.value, ctx.activeSymptoms);
    case "reported_side_effect":
      return textMatch(p.value, ctx.reportedSideEffects);
    default:
      return false;
  }
}

function guidelineMatches(g: DoseGuideline, ctx: DosingContext): boolean {
  return g.conditions.every(p => evalPredicate(p, ctx));
}

/** A guideline is "situational" if any predicate is non-demographic. */
function isSituational(g: DoseGuideline): boolean {
  return g.conditions.some(p => !DEMOGRAPHIC_FACTORS.has(p.factor));
}

/**
 * Matches all dosing guidelines against a user context, splitting the results into
 * baseline (demographic/always-on) + situational (highlighted, high-confidence only)
 * + protocol (loading/maintenance). Weak/emerging situational matches are suppressed.
 */
export function matchDosing(guidelines: DoseGuideline[], ctx: DosingContext): MatchedDosing {
  const matched = (guidelines ?? []).filter(g => guidelineMatches(g, ctx));

  const protocol = matched.filter(g => g.protocol_phase !== null);

  // Baseline: matched, no situational predicate, not a protocol row.
  const baselineCandidates = matched
    .filter(g => !isSituational(g) && g.protocol_phase === null)
    .map(g => ({ g, score: g.conditions.length }))
    .sort((a, b) => b.score - a.score);
  const baseline = baselineCandidates[0]?.g ?? null;

  // Situational: has a situational predicate, not a protocol row.
  const situationalAll = matched.filter(g => isSituational(g) && g.protocol_phase === null);
  const situational = situationalAll
    .filter(g => g.evidence === "strong" || g.evidence === "moderate")
    .sort((a, b) => b.conditions.length - a.conditions.length);
  const suppressedLowConfidence = situationalAll.length - situational.length;

  return { baseline, situational, protocol, suppressedLowConfidence };
}

/** Biomarker ids referenced by any guideline's predicates (for context assembly + invalidation). */
export function referencedBiomarkerIds(guidelines: DoseGuideline[]): string[] {
  const ids = new Set<string>();
  for (const g of guidelines ?? []) {
    for (const p of g.conditions) {
      if (p.factor === "biomarker" && p.key) ids.add(p.key);
    }
  }
  return [...ids];
}

export function addBrandAlert(libraryId: string, alert: BrandAlert): { ok: boolean } {
  const db = getDb();
  const row = db.prepare("SELECT brand_alerts FROM supplement_library WHERE id = ?").get(libraryId) as { brand_alerts: string } | undefined;
  if (!row) return { ok: false };
  let alerts: BrandAlert[] = [];
  try { alerts = JSON.parse(row.brand_alerts); if (!Array.isArray(alerts)) alerts = []; } catch { alerts = []; }
  alerts.push(alert);
  db.prepare("UPDATE supplement_library SET brand_alerts = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(alerts), libraryId);
  return { ok: true };
}

export function removeBrandAlert(libraryId: string, idx: number): { ok: boolean } {
  const db = getDb();
  const row = db.prepare("SELECT brand_alerts FROM supplement_library WHERE id = ?").get(libraryId) as { brand_alerts: string } | undefined;
  if (!row) return { ok: false };
  let alerts: BrandAlert[] = [];
  try { alerts = JSON.parse(row.brand_alerts); if (!Array.isArray(alerts)) alerts = []; } catch { alerts = []; }
  if (idx < 0 || idx >= alerts.length) return { ok: false };
  alerts.splice(idx, 1);
  db.prepare("UPDATE supplement_library SET brand_alerts = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(alerts), libraryId);
  return { ok: true };
}
