import "server-only";
import { getDb, getProcedureLibraryPromptOverride } from "./db";
import { callLLM, isLLMEnabled, type LLMMetrics } from "./aiProvider";
import { scrubTextForCloud } from "./piiScrubber";
import { randomUUID } from "crypto";
import { generateConditionPattern } from "./supplementInteractionRules";
import type { RuleWriteResult } from "./supplementInteractionRules";
import { newGenerationId, makeTraceCallback, writeFailureTrace } from "./insightTracer";
import type { EvidenceLevel, Severity, AltType, Indication, Alternative } from "./drugLibraryEnrich";

/**
 * Procedure/Therapy Library enrichment — shared by the `procedure` and `physio`
 * (UI "Therapy") treatment types. Keyed by name + a category discriminator.
 *
 * Therapy is broad: aesthetic/dermatologic (facial laser/IPL), physical
 * (physiotherapy), and complementary (acupuncture). The single prompt keys off
 * category + modality, not the raw treatment type, so a laser session, a physio
 * protocol, and an acupuncture course all get fit-for-purpose fields.
 *
 * Safety gate: everything lands enrichment_reviewed=0; catalog default_* columns +
 * interaction_rules are only written on APPROVE.
 */

export type ProcCategory = "therapy" | "procedure";
export type Modality = "aesthetic" | "physical" | "complementary" | "clinical";

export interface RiskEntry { risk: string; severity: Severity; note: string; }
export interface ContraEntry { condition: string; severity: Severity; note: string; }

export interface ProcedureLibraryEntry {
  id: string;
  name: string;
  category: ProcCategory;
  modality: Modality | null;
  overview: string | null;
  indications: Indication[];
  preparation: string[];
  what_happens: string[];
  typical_course: string | null;
  recovery_aftercare: string[];
  risks_complications: RiskEntry[];
  contraindications: ContraEntry[];
  precautions: string[];
  alternatives: Alternative[];
  cms_notes: string | null;
  enrichment_source: string | null;
  enrichment_reviewed: number;
  created_at: string;
  updated_at: string;
}

interface EnrichedProcedure {
  category: ProcCategory;
  modality: Modality | null;
  overview: string | null;
  indications: Indication[];
  preparation: string[];
  what_happens: string[];
  typical_course: string | null;
  recovery_aftercare: string[];
  risks_complications: RiskEntry[];
  contraindications: ContraEntry[];
  precautions: string[];
  alternatives: Alternative[];
}

// ── CMS-editable prompt (§8g) ─────────────────────────────────────────────────

export const PROCEDURE_LIBRARY_PROMPT = `You are a clinical procedures data assistant. Given ONE procedure or therapy (name, category, and — if a therapy — its modality), return its overview, indications, preparation, what happens, typical course, recovery/aftercare, risks, contraindications, precautions, and well-evidenced alternatives — grounded in authoritative public sources.

CATEGORY & MODALITY:
- category is "procedure" (a discrete clinical event, e.g. colonoscopy, cataract surgery) or "therapy" (a recurring/non-surgical treatment).
- If category is "therapy", set modality to one of: "aesthetic" (dermatologic/cosmetic — e.g. laser resurfacing, IPL, microneedling), "physical" (physiotherapy / MSK rehab), or "complementary" (e.g. acupuncture). Procedures may use modality "clinical" or null.
- Tailor the fields to the modality: a laser therapy needs photosensitivity/recent-sun contraindications and downtime/sunscreen aftercare; a physio protocol needs an exercise cadence in typical_course; acupuncture needs session cadence and needle precautions.

AUTHORITATIVE SOURCES — prefer and cross-check:
MedlinePlus, specialty-society clinical guidelines (e.g. ACG, AAO, AAD for aesthetics), physiotherapy/rehab protocols, NCCIH (for complementary modalities), Cochrane reviews.

GUARDRAILS:
- ADVISORY ONLY. Educational reference — never a directive to undergo or avoid a procedure.
- Only well-established facts. If uncertain, omit. Return null / empty fields rather than guessing.
- risks_complications and contraindications: severity ∈ info|caution|warning|contra.
- alternatives: well-evidenced options a clinician might consider for the SAME condition (e.g. knee OA → physiotherapy vs corticosteroid injection vs acupuncture; acne scarring → laser vs microneedling). type ∈ medication|injection|supplement|procedure|therapy|lifestyle; evidence graded.
- evidence: "strong"=systematic reviews/RCTs/guidelines, "moderate"=consistent data, "weak"=limited/mixed, "emerging"=early.

Return ONLY valid JSON (no markdown, no code fences):
{
  "category": "therapy",
  "modality": "aesthetic",
  "overview": "Fractional CO2 laser resurfacing removes columns of skin to stimulate collagen for acne scarring and photoaging.",
  "indications": [{ "label": "Acne scarring", "evidence": "strong" }, { "label": "Photoaging", "evidence": "moderate" }],
  "preparation": ["Avoid sun and self-tanner for 4 weeks", "Stop retinoids ~1 week before", "Disclose cold-sore history — antiviral prophylaxis may be needed"],
  "what_happens": ["Topical anaesthetic applied", "Laser passes over treatment area", "Cooling and post-procedure ointment applied"],
  "typical_course": "1–3 sessions spaced 4–6 weeks apart depending on depth",
  "recovery_aftercare": ["Redness and swelling 3–7 days", "Strict daily broad-spectrum sunscreen", "Gentle cleanser, no active ingredients until healed"],
  "risks_complications": [{ "risk": "Post-inflammatory hyperpigmentation", "severity": "warning", "note": "Higher risk in darker skin types" }, { "risk": "Infection / scarring", "severity": "warning", "note": "Uncommon with proper aftercare" }],
  "contraindications": [{ "condition": "Active infection or recent isotretinoin", "severity": "contra", "note": "Defer treatment — discuss with your doctor" }, { "condition": "Photosensitizing medication", "severity": "warning", "note": "Increases burn risk" }],
  "precautions": ["Not recommended with a recent tan", "Patch test advised for darker skin types"],
  "alternatives": [
    { "name": "Microneedling", "type": "therapy", "for_condition": "Acne scarring", "evidence": "moderate", "note": "less downtime, more sessions" },
    { "name": "Chemical peel", "type": "therapy", "for_condition": "Acne scarring", "evidence": "moderate", "note": "milder option" }
  ]
}`;

export function resolveProcedureLibraryPrompt(): string {
  return getProcedureLibraryPromptOverride() ?? PROCEDURE_LIBRARY_PROMPT;
}

// ── Parse / coerce ────────────────────────────────────────────────────────────

function parseLoose(raw: string): unknown | null {
  const cleaned = raw.replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "").trim();
  try { return JSON.parse(cleaned); } catch { /* fall through */ }
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* ignore */ } }
  return null;
}

function asStr(v: unknown): string | null { return typeof v === "string" && v.trim() ? v.trim() : null; }
const EVIDENCE = new Set<EvidenceLevel>(["strong", "moderate", "weak", "emerging"]);
const SEVERITIES = new Set<Severity>(["contra", "warning", "caution", "info"]);
const ALT_TYPES = new Set<AltType>(["medication", "injection", "supplement", "procedure", "therapy", "lifestyle"]);
const MODALITIES = new Set<Modality>(["aesthetic", "physical", "complementary", "clinical"]);

function coerceEvidence(v: unknown): EvidenceLevel { return EVIDENCE.has(v as EvidenceLevel) ? (v as EvidenceLevel) : "moderate"; }
function coerceSeverity(v: unknown): Severity { return SEVERITIES.has(v as Severity) ? (v as Severity) : "caution"; }
function strArray(v: unknown, cap: number): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map(s => s.trim().slice(0, 300)).slice(0, cap);
}
function objArray(v: unknown): Record<string, unknown>[] {
  return (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

export function coerceProcedureLibrary(parsed: unknown): EnrichedProcedure {
  const o = (parsed ?? {}) as Record<string, unknown>;

  const category: ProcCategory = o.category === "therapy" ? "therapy" : "procedure";
  const modality = MODALITIES.has(o.modality as Modality) ? (o.modality as Modality) : null;

  const indications: Indication[] = objArray(o.indications)
    .map(i => ({ label: String(i.label ?? "").trim().slice(0, 120), evidence: coerceEvidence(i.evidence) }))
    .filter(i => i.label.length > 0).slice(0, 20);

  const risks_complications: RiskEntry[] = objArray(o.risks_complications)
    .map(r => ({ risk: String(r.risk ?? "").trim().slice(0, 150), severity: coerceSeverity(r.severity), note: String(r.note ?? "").trim().slice(0, 400) }))
    .filter(r => r.risk.length > 0).slice(0, 20);

  const contraindications: ContraEntry[] = objArray(o.contraindications)
    .map(c => ({ condition: String(c.condition ?? "").trim().slice(0, 150), severity: coerceSeverity(c.severity), note: String(c.note ?? "").trim().slice(0, 400) }))
    .filter(c => c.condition.length > 0).slice(0, 20);

  const alternatives: Alternative[] = objArray(o.alternatives)
    .map(a => ({
      name: String(a.name ?? "").trim().slice(0, 120),
      type: (ALT_TYPES.has(a.type as AltType) ? a.type : "therapy") as AltType,
      for_condition: asStr(a.for_condition),
      evidence: coerceEvidence(a.evidence),
      note: asStr(a.note),
    }))
    .filter(a => a.name.length > 0).slice(0, 20);

  return {
    category,
    modality,
    overview: asStr(o.overview),
    indications,
    preparation: strArray(o.preparation, 20),
    what_happens: strArray(o.what_happens, 20),
    typical_course: asStr(o.typical_course),
    recovery_aftercare: strArray(o.recovery_aftercare, 20),
    risks_complications,
    contraindications,
    precautions: strArray(o.precautions, 20),
    alternatives,
  };
}

// ── DB write / read ───────────────────────────────────────────────────────────

interface CatalogRow { id: string; type: string; name: string; class: string | null }
type RawRow = Record<string, unknown>;

function j<T>(s: unknown, fallback: T): T {
  try { const v = JSON.parse(s as string); return Array.isArray(v) ? (v as T) : fallback; } catch { return fallback; }
}

function parseRow(row: RawRow): ProcedureLibraryEntry {
  return {
    id: row.id as string,
    name: row.name as string,
    category: (row.category as ProcCategory) ?? "procedure",
    modality: (row.modality as Modality | null) ?? null,
    overview: row.overview as string | null,
    indications: j(row.indications, [] as Indication[]),
    preparation: j(row.preparation, [] as string[]),
    what_happens: j(row.what_happens, [] as string[]),
    typical_course: row.typical_course as string | null,
    recovery_aftercare: j(row.recovery_aftercare, [] as string[]),
    risks_complications: j(row.risks_complications, [] as RiskEntry[]),
    contraindications: j(row.contraindications, [] as ContraEntry[]),
    precautions: j(row.precautions, [] as string[]),
    alternatives: j(row.alternatives, [] as Alternative[]),
    cms_notes: row.cms_notes as string | null,
    enrichment_source: row.enrichment_source as string | null,
    enrichment_reviewed: row.enrichment_reviewed as number,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

function writeEntry(libraryId: string, name: string, e: EnrichedProcedure): void {
  getDb().prepare(`
    INSERT INTO procedure_library (id, name, category, modality, overview, indications, preparation, what_happens,
      typical_course, recovery_aftercare, risks_complications, contraindications, precautions, alternatives,
      enrichment_source, enrichment_reviewed, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'llm', 0, datetime('now'))
    ON CONFLICT(name) DO UPDATE SET
      category = excluded.category,
      modality = excluded.modality,
      overview = excluded.overview,
      indications = excluded.indications,
      preparation = excluded.preparation,
      what_happens = excluded.what_happens,
      typical_course = excluded.typical_course,
      recovery_aftercare = excluded.recovery_aftercare,
      risks_complications = excluded.risks_complications,
      contraindications = excluded.contraindications,
      precautions = excluded.precautions,
      alternatives = excluded.alternatives,
      enrichment_source = 'llm',
      enrichment_reviewed = 0,
      updated_at = datetime('now')
  `).run(
    libraryId, name, e.category, e.modality, e.overview,
    JSON.stringify(e.indications), JSON.stringify(e.preparation), JSON.stringify(e.what_happens),
    e.typical_course, JSON.stringify(e.recovery_aftercare), JSON.stringify(e.risks_complications),
    JSON.stringify(e.contraindications), JSON.stringify(e.precautions), JSON.stringify(e.alternatives),
  );
}

export function getProcedureLibraryById(libraryId: string): ProcedureLibraryEntry | null {
  const row = getDb().prepare("SELECT * FROM procedure_library WHERE id = ?").get(libraryId) as RawRow | undefined;
  return row ? parseRow(row) : null;
}

export function getProcedureLibraryByCatalog(catalogId: string, reviewedOnly = false): ProcedureLibraryEntry | null {
  const db = getDb();
  const cat = db.prepare("SELECT proc_library_id FROM treatment_catalog WHERE id = ?").get(catalogId) as { proc_library_id: string | null } | undefined;
  if (!cat?.proc_library_id) return null;
  const cond = reviewedOnly ? "AND enrichment_reviewed = 1" : "";
  const row = db.prepare(`SELECT * FROM procedure_library WHERE id = ? ${cond}`).get(cat.proc_library_id) as RawRow | undefined;
  return row ? parseRow(row) : null;
}

/** Demo/test rows never get enriched or shown (matches treatmentEnrich's skip-list). */
const SKIP_NAME = /\bdemo\b|verify only|test entry/i;

export function getAllProcedureLibraryEntries(): ProcedureLibraryEntry[] {
  const rows = getDb().prepare("SELECT * FROM procedure_library ORDER BY name ASC").all() as RawRow[];
  return rows.map(parseRow).filter(e => !SKIP_NAME.test(e.name));
}

export function createProcedureLibraryEntry(name: string, category: ProcCategory = "procedure"): { ok: boolean; id?: string; reason?: string } {
  const db = getDb();
  const n = name.trim();
  if (!n) return { ok: false, reason: "name required" };
  const existing = db.prepare("SELECT id FROM procedure_library WHERE lower(name) = lower(?)").get(n) as { id: string } | undefined;
  if (existing) return { ok: false, reason: "already exists" };
  const id = `proc_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  db.prepare("INSERT INTO procedure_library (id, name, category) VALUES (?, ?, ?)").run(id, n, category);
  return { ok: true, id };
}

const TEXT_FIELDS = new Set(["name", "category", "modality", "overview", "typical_course", "cms_notes"]);
const JSON_FIELDS = new Set(["indications", "preparation", "what_happens", "recovery_aftercare",
  "risks_complications", "contraindications", "precautions", "alternatives"]);

export function updateProcedureLibraryEntry(libraryId: string, patch: Record<string, unknown>): { ok: boolean } {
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
  const info = db.prepare(`UPDATE procedure_library SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  return { ok: info.changes > 0 };
}

export function deleteProcedureLibraryEntry(libraryId: string): { ok: boolean } {
  const db = getDb();
  db.prepare("UPDATE treatment_catalog SET proc_library_id = NULL WHERE proc_library_id = ?").run(libraryId);
  const info = db.prepare("DELETE FROM procedure_library WHERE id = ?").run(libraryId);
  return { ok: info.changes > 0 };
}

// ── Enrich (traced) ───────────────────────────────────────────────────────────

export interface EnrichProcedureResult { ok: boolean; catalogId: string; name: string; libraryId?: string; reason?: string; }

export async function enrichProcedureLibrary(catalogId: string): Promise<EnrichProcedureResult> {
  const db = getDb();
  const row = db.prepare("SELECT id, type, name, class FROM treatment_catalog WHERE id = ?").get(catalogId) as CatalogRow | undefined;
  if (!row) return { ok: false, catalogId, name: "", reason: "catalog entry not found" };
  if (row.type !== "procedure" && row.type !== "physio") return { ok: false, catalogId, name: row.name, reason: "not a procedure/therapy" };
  if (!isLLMEnabled()) return { ok: false, catalogId, name: row.name, reason: "no LLM provider configured" };

  const name = row.name.trim();
  const category: ProcCategory = row.type === "physio" ? "therapy" : "procedure";
  const existing = db.prepare("SELECT id FROM procedure_library WHERE lower(name) = lower(?)").get(name) as { id: string } | undefined;
  const libraryId = existing?.id ?? `proc_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

  const systemPrompt = resolveProcedureLibraryPrompt();
  const userContent = scrubTextForCloud(JSON.stringify({ name, category, hint_type: row.type, class: row.class ?? null }));
  const traceOpts = {
    generationId: newGenerationId(), reportId: null, stage: "procedure_library_enrich" as const,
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
  if (metrics) { const t = makeTraceCallback(traceOpts); t(Object.assign(metrics, { response: raw })); }
  if (!parsed) return { ok: false, catalogId, name: row.name, reason: "unparseable LLM output" };

  const enriched = coerceProcedureLibrary(parsed);
  // Trust the catalog type over an LLM mislabel for the category discriminator.
  enriched.category = category;
  writeEntry(libraryId, name, enriched);
  db.prepare("UPDATE treatment_catalog SET proc_library_id = ? WHERE id = ?").run(libraryId, catalogId);
  return { ok: true, catalogId, name: row.name, libraryId };
}

export async function backfillProcedureLibrary(opts?: { force?: boolean }): Promise<EnrichProcedureResult[]> {
  const db = getDb();
  const rows = db.prepare("SELECT id, type, name, class, proc_library_id FROM treatment_catalog WHERE type IN ('procedure','physio') ORDER BY name")
    .all() as (CatalogRow & { proc_library_id: string | null })[];
  const results: EnrichProcedureResult[] = [];
  for (const row of rows) {
    if (SKIP_NAME.test(row.name)) { results.push({ ok: false, catalogId: row.id, name: row.name, reason: "skipped (demo/test)" }); continue; }
    if (row.proc_library_id && !opts?.force) {
      const lib = db.prepare("SELECT overview FROM procedure_library WHERE id = ?").get(row.proc_library_id) as { overview: string | null } | undefined;
      if (lib?.overview) { results.push({ ok: false, catalogId: row.id, name: row.name, reason: "already enriched (use force)" }); continue; }
    }
    results.push(await enrichProcedureLibrary(row.id));
  }
  return results;
}

// ── Approve — flips the safety gate and feeds the interaction engine ──────────

export async function approveProcedureLibraryEntry(libraryId: string): Promise<RuleWriteResult> {
  const db = getDb();
  const info = db.prepare("UPDATE procedure_library SET enrichment_reviewed = 1, updated_at = datetime('now') WHERE id = ?").run(libraryId);
  if (info.changes === 0) return { ok: false };

  const entry = getProcedureLibraryById(libraryId);
  if (!entry) return { ok: true };

  const linked = db.prepare("SELECT id FROM treatment_catalog WHERE proc_library_id = ?").all(libraryId) as { id: string }[];
  if (linked.length === 0) return { ok: true };

  const contraStrings = entry.contraindications.map(c => c.condition);
  const flags = entry.modality ? [entry.modality] : [];

  const updCat = db.prepare(
    "UPDATE treatment_catalog SET default_contraindications = ?, flags = ?, enrichment_source = 'llm', enrichment_reviewed = 1 WHERE id = ?",
  );
  for (const cat of linked) {
    updCat.run(JSON.stringify(contraStrings), JSON.stringify(flags), cat.id);
  }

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
    const description = `${entry.name}: ${c.note || c.condition} — discuss with your doctor.`;
    for (const cat of linked) {
      ins.run(`proc_contra_${libraryId.slice(-8)}_${ci}_${cat.id.slice(-8)}`, cat.id, gen.pattern, c.severity === "contra" ? "contra" : "warning", description);
    }
  }

  return { ok: true, geminiAuthError: geminiAuthError || undefined, claudeAvailable: geminiAuthError ? claudeAvailable : undefined };
}
