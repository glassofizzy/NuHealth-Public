import "server-only";
import { getDb } from "./db";
import { callLLM, isLLMEnabled } from "./aiProvider";
import { scrubTextForCloud } from "./piiScrubber";
import type { InteractionSeverity } from "./interactionTypes";

/**
 * Workstream B — tool-grounded catalog enrichment.
 *
 * LLM-seeds a treatment catalog entry's `default_interactions` /
 * `default_contraindications` / `flags` AND general `interaction_rules`
 * (condition contraindications) from authoritative drug sources, grounded via
 * web search. Everything lands `reviewed=0` (`enrichment_reviewed=0` on the
 * catalog, `reviewed=0` on rules) — the engine only evaluates `reviewed=1`, so
 * nothing surfaces to a user until a human curates it (the safety gate).
 *
 * Grounding: primary path is Gemini `useSearch` (googleSearch) — the prompt
 * names RxNorm/RxNav, OpenFDA, DailyMed, SIDER, DDInter, MED-RT as the
 * authoritative sources to prefer. Graceful degradation: if no provider is
 * configured or the call/parse fails, nothing is written and the entry stays
 * unenriched — we never fabricate an advisory.
 */

const SEVERITIES: InteractionSeverity[] = ["info", "caution", "warning", "contra", "encourage"];

export interface EnrichedCatalog {
  /** Expected/common side effects (the "EXPECTED" column in the drawer). */
  sideEffects: string[];
  /** Drug names / classes this agent interacts with (drives the DDI matcher). */
  interactions: string[];
  /** Human-readable condition contraindications (displayed in the drawer). */
  contraindications: string[];
  /** Allergy / safety flags (e.g. "penicillin", "sulfa", "teratogen", "no-live"). */
  flags: string[];
  /** Condition-contraindication rules → interaction_rules (scope=catalog_id). */
  conditionRules: { condition_pattern: string; severity: InteractionSeverity; description: string }[];
}

const SYSTEM_PROMPT = `You are a clinical pharmacology data assistant. Given ONE treatment (name, type, class), return its well-established drug interactions, condition contraindications, and allergy/safety flags, grounded in authoritative public sources.

AUTHORITATIVE SOURCES — prefer and cross-check these; do not rely on memory alone:
RxNorm / RxNav, OpenFDA (FDA labeling / FAERS), DailyMed (SPL labeling), SIDER (side-effect resource), DDInter (drug–drug interactions), MED-RT (mechanism/contraindication relationships).

GUARDRAILS:
- ADVISORY ONLY. Every contraindication/interaction is "discuss with your doctor" guidance, never a directive.
- NO DOSING. Never include doses, titration, or regimens.
- Only well-established, clinically recognised interactions/contraindications. If uncertain, omit it — coverage is less important than correctness.
- For a plain nutrient/supplement with no notable interactions, return empty arrays.
- "flags" are short machine tokens for allergy/safety matching: drug class allergens (penicillin, sulfa, cephalosporin, macrolide, nsaid, aspirin), live-vaccine ("no-live"), pregnancy risk ("teratogen"), etc. Lowercase, single words or hyphenated.
- "interactions" are short drug names or class tokens (e.g. "warfarin", "anticoagulant", "maoi", "ssri").
- severity ∈ info | caution | warning | contra | encourage.

Return ONLY valid JSON (no markdown, no code fences):
{
  "sideEffects": ["common, plain-language side effect", "..."],
  "interactions": ["..."],
  "contraindications": ["short human-readable condition contraindication", "..."],
  "flags": ["..."],
  "conditionRules": [
    { "condition_pattern": "regex|words matching the condition (e.g. \\"pregnan|breastfeed\\")", "severity": "contra", "description": "≤30-word advisory, ends with 'discuss with your doctor'." }
  ]
}`;

function asStrArray(v: unknown, cap: number): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map(s => s.trim()).slice(0, cap);
}

/** Validate + clamp the LLM output (the domain-specific coerce step). */
export function coerceEnrichment(parsed: unknown): EnrichedCatalog {
  const o = (parsed ?? {}) as Record<string, unknown>;
  const conditionRules = (Array.isArray(o.conditionRules) ? o.conditionRules : [])
    .map(r => r as Record<string, unknown>)
    .filter(r => typeof r.condition_pattern === "string" && typeof r.description === "string")
    .map(r => ({
      condition_pattern: String(r.condition_pattern).slice(0, 200),
      severity: (SEVERITIES.includes(r.severity as InteractionSeverity) ? r.severity : "caution") as InteractionSeverity,
      description: String(r.description).slice(0, 400),
    }))
    .slice(0, 12);
  return {
    sideEffects: asStrArray(o.sideEffects, 20),
    interactions: asStrArray(o.interactions, 40).map(s => s.toLowerCase()),
    contraindications: asStrArray(o.contraindications, 20),
    flags: asStrArray(o.flags, 20).map(s => s.toLowerCase().replace(/\s+/g, "-")),
    conditionRules,
  };
}

function parseLoose(raw: string): unknown | null {
  const cleaned = raw.replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "").trim();
  try { return JSON.parse(cleaned); } catch { /* fall through */ }
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* ignore */ } }
  return null;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
}

interface CatalogRow { id: string; type: string; name: string; class: string | null }

function writeEnrichment(row: CatalogRow, e: EnrichedCatalog): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(
      "UPDATE treatment_catalog SET default_side_effects = ?, default_interactions = ?, default_contraindications = ?, flags = ?, enrichment_source = 'llm', enrichment_reviewed = 0 WHERE id = ?",
    ).run(JSON.stringify(e.sideEffects), JSON.stringify(e.interactions), JSON.stringify(e.contraindications), JSON.stringify(e.flags), row.id);

    // Replace this catalog's prior unreviewed enrichment rules (idempotent re-runs).
    db.prepare("DELETE FROM interaction_rules WHERE scope_type = 'catalog_id' AND scope_value = ? AND source = 'llm' AND reviewed = 0").run(row.id);
    const ins = db.prepare(`
      INSERT OR IGNORE INTO interaction_rules
        (id, scope_type, scope_value, trigger_pattern, severity, flags, description, advisory_subject, requires_active, source, reviewed)
      VALUES (?, 'catalog_id', ?, ?, ?, '[]', ?, NULL, 1, 'llm', 0)
    `);
    for (const r of e.conditionRules) {
      ins.run(`enr_${row.id}_cond_${slug(r.condition_pattern)}`, row.id, r.condition_pattern, r.severity, r.description);
    }
  })();
}

export interface EnrichResult { ok: boolean; catalogId: string; name: string; reason?: string; rules?: number }

/** Enrich one catalog entry. Writes reviewed=0 data; never auto-approves. */
export async function enrichCatalogEntry(catalogId: string): Promise<EnrichResult> {
  const row = getDb().prepare("SELECT id, type, name, class FROM treatment_catalog WHERE id = ?").get(catalogId) as CatalogRow | undefined;
  if (!row) return { ok: false, catalogId, name: "", reason: "catalog entry not found" };
  if (!isLLMEnabled()) return { ok: false, catalogId, name: row.name, reason: "no LLM provider configured" };

  const userContent = scrubTextForCloud(JSON.stringify({ name: row.name, type: row.type, class: row.class ?? null }));
  let raw: string;
  try {
    raw = await callLLM(SYSTEM_PROMPT, userContent, { useSearch: true, jsonMode: true, maxTokens: 8192 });
  } catch (err) {
    return { ok: false, catalogId, name: row.name, reason: err instanceof Error ? err.message : String(err) };
  }
  const parsed = parseLoose(raw);
  if (!parsed) return { ok: false, catalogId, name: row.name, reason: "unparseable LLM output" };

  const enriched = coerceEnrichment(parsed);
  writeEnrichment(row, enriched);
  return { ok: true, catalogId, name: row.name, rules: enriched.conditionRules.length };
}

const SKIP_NAME = /\bdemo\b|verify only|test entry/i;

/**
 * Backfill every catalog entry that has not been enriched yet (skips demo/test
 * rows and vaccines — vaccines use the dedicated vaccine engine). Sequential to
 * stay within provider rate limits. All output lands reviewed=0 for curation.
 */
export async function backfillCatalog(opts?: { force?: boolean; includeVaccines?: boolean }): Promise<EnrichResult[]> {
  const rows = getDb().prepare("SELECT id, type, name, class, enrichment_source FROM treatment_catalog ORDER BY type, name")
    .all() as (CatalogRow & { enrichment_source: string | null })[];
  const results: EnrichResult[] = [];
  for (const row of rows) {
    if (SKIP_NAME.test(row.name)) { results.push({ ok: false, catalogId: row.id, name: row.name, reason: "skipped (demo/test)" }); continue; }
    if (row.type === "vaccine" && !opts?.includeVaccines) { results.push({ ok: false, catalogId: row.id, name: row.name, reason: "skipped (vaccine)" }); continue; }
    if (row.enrichment_source && !opts?.force) { results.push({ ok: false, catalogId: row.id, name: row.name, reason: "already enriched (use force)" }); continue; }
    results.push(await enrichCatalogEntry(row.id));
  }
  return results;
}

/** Pending (unreviewed) enrichments — for the curation surface. */
export function getPendingEnrichments(): { id: string; name: string; type: string; interactions: string[]; contraindications: string[]; flags: string[]; ruleCount: number }[] {
  const db = getDb();
  const rows = db.prepare(
    "SELECT id, name, type, default_interactions, default_contraindications, flags FROM treatment_catalog WHERE enrichment_source = 'llm' AND enrichment_reviewed = 0 ORDER BY type, name",
  ).all() as { id: string; name: string; type: string; default_interactions: string; default_contraindications: string; flags: string }[];
  const j = (s: string): string[] => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
  return rows.map(r => {
    const rc = db.prepare("SELECT COUNT(*) c FROM interaction_rules WHERE scope_type='catalog_id' AND scope_value=? AND source='llm' AND reviewed=0").get(r.id) as { c: number };
    return { id: r.id, name: r.name, type: r.type, interactions: j(r.default_interactions), contraindications: j(r.default_contraindications), flags: j(r.flags), ruleCount: rc.c };
  });
}

/** Approve one catalog entry's enrichment → reviewed=1 (catalog + its rules). */
export function approveEnrichment(catalogId: string): { ok: boolean; rules: number } {
  const db = getDb();
  return db.transaction(() => {
    db.prepare("UPDATE treatment_catalog SET enrichment_reviewed = 1 WHERE id = ?").run(catalogId);
    const info = db.prepare("UPDATE interaction_rules SET reviewed = 1 WHERE scope_type='catalog_id' AND scope_value = ? AND source='llm' AND reviewed = 0").run(catalogId);
    return { ok: true, rules: info.changes };
  })();
}
