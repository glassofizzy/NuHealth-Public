import "server-only";
import { randomUUID } from "crypto";
import { getDb } from "./db";
import { callLLM, GeminiAuthError, isLLMEnabled } from "./aiProvider";
import type { SupplementLibraryEntry, ContraEntry, NutrientRelation } from "./supplementLibraryEnrich";

// ── Auth state returned from rule writers ─────────────────────────────────────

export interface RuleWriteResult {
  ok: boolean;
  geminiAuthError?: boolean;
  claudeAvailable?: boolean;
}

// ── Regex pattern generator ───────────────────────────────────────────────────

const PATTERN_PROMPT = `You are a medical NLP assistant. Given a health condition or disease name,
return a single case-insensitive regex pattern (no flags, no slashes) that will reliably match
that condition and its common synonyms/abbreviations in free text.

Rules:
- Use alternation (|) for synonyms
- Use simple character classes, no lookahead/lookbehind
- Keep it concise — 3–6 alternatives maximum
- Include the most common abbreviation (e.g. CKD, IBD, GERD)
- Return ONLY the raw regex string, nothing else

Examples:
  Input: "Chronic Kidney Disease (CKD)"
  Output: kidney|renal|ckd|chronic kidney

  Input: "Hypothyroidism"
  Output: hypothyroid|underactive thyroid|hashimoto

  Input: "Pregnancy"
  Output: pregnan|expecting|trimester|gestation`;

function isClaudeAvailable(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

/**
 * LLM-generates a trigger_pattern regex for a condition string.
 * Falls back to a simple lowercased literal if both providers fail.
 */
export async function generateConditionPattern(condition: string): Promise<{
  pattern: string;
  geminiAuthError?: boolean;
  claudeAvailable?: boolean;
}> {
  if (!isLLMEnabled()) {
    return { pattern: escapeRegex(condition.toLowerCase()) };
  }

  try {
    const raw = await callLLM(PATTERN_PROMPT, condition.trim(), {
      geminiModel: "gemini-2.5-flash",
      maxTokens: 128,
    });
    const pattern = raw.trim().replace(/^\/|\/[gimsuy]*$/g, "").trim();
    if (!pattern || pattern.length > 300) throw new Error("bad pattern");
    // Validate it compiles.
    new RegExp(pattern, "i");
    return { pattern };
  } catch (err) {
    if (err instanceof GeminiAuthError) {
      // Try Claude fallback.
      const claudeAvailable = isClaudeAvailable();
      try {
        const raw = await callLLM(PATTERN_PROMPT, condition.trim(), {
          forceClaude: true, maxTokens: 128,
        });
        const pattern = raw.trim().replace(/^\/|\/[gimsuy]*$/g, "").trim();
        if (pattern && pattern.length <= 300) {
          new RegExp(pattern, "i");
          return { pattern, geminiAuthError: true, claudeAvailable };
        }
      } catch { /* fall through to literal */ }
      return {
        pattern: escapeRegex(condition.toLowerCase()),
        geminiAuthError: true,
        claudeAvailable,
      };
    }
    // Non-auth failure — use literal.
    return { pattern: escapeRegex(condition.toLowerCase()) };
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── Contraindication rules ────────────────────────────────────────────────────

/**
 * For each warning/contra severity contraindication on a reviewed library entry,
 * write interaction_rules rows (reviewed=0, source='supplement_library') for every
 * catalog entry linked to this library entry.
 *
 * Returns whether Gemini auth failed (so the caller can surface the re-auth CTA).
 */
export async function writeContraindicationRules(
  entry: SupplementLibraryEntry,
): Promise<RuleWriteResult> {
  const db = getDb();

  const linkedCatalogs = db.prepare(
    "SELECT id FROM treatment_catalog WHERE library_id = ?"
  ).all(entry.id) as { id: string }[];

  if (linkedCatalogs.length === 0) return { ok: true };

  const contraindications: ContraEntry[] = parseJson(entry.contraindications, []);
  const relevant = contraindications.filter(c => c.severity === "warning" || c.severity === "contra");
  if (relevant.length === 0) return { ok: true };

  const ins = db.prepare(`
    INSERT OR IGNORE INTO interaction_rules
      (id, scope_type, scope_value, trigger_pattern, severity, description, requires_active, source, reviewed)
    VALUES (@id, @scope_type, @scope_value, @trigger_pattern, @severity, @description, 1, 'supplement_library', 0)
  `);

  let anyGeminiAuthError = false;
  let claudeAvail = isClaudeAvailable();

  for (let ci = 0; ci < relevant.length; ci++) {
    const contra = relevant[ci];
    const { pattern, geminiAuthError, claudeAvailable } = await generateConditionPattern(contra.condition);
    if (geminiAuthError) { anyGeminiAuthError = true; claudeAvail = claudeAvailable ?? false; }

    const severity = contra.severity === "contra" ? "contra" : "warning";
    const description = `${entry.compound}: ${contra.note || contra.condition} — discuss with your doctor.`;

    for (const cat of linkedCatalogs) {
      const ruleId = `supl_contra_${entry.id.slice(-8)}_${ci}_${cat.id.slice(-8)}`;
      ins.run({
        id: ruleId,
        scope_type: "catalog_id",
        scope_value: cat.id,
        trigger_pattern: pattern,
        severity,
        description,
      });
    }
  }

  return { ok: true, geminiAuthError: anyGeminiAuthError || undefined, claudeAvailable: anyGeminiAuthError ? claudeAvail : undefined };
}

// ── Antagonist rules ──────────────────────────────────────────────────────────

/**
 * For each antagonist on the library entry, write two reciprocal interaction_rules
 * rows (one scoped to the source compound, one to the antagonist) so the badge fires
 * regardless of which supplement's drawer the user is viewing.
 *
 * Antagonist trigger patterns are the compound name — no LLM needed.
 */
export function writeAntagonistRules(entry: SupplementLibraryEntry): void {
  const db = getDb();

  const linkedCatalogs = db.prepare(
    "SELECT id FROM treatment_catalog WHERE library_id = ?"
  ).all(entry.id) as { id: string }[];

  if (linkedCatalogs.length === 0) return;

  const antagonists: NutrientRelation[] = parseJson(entry.antagonists, []);
  if (antagonists.length === 0) return;

  const ins = db.prepare(`
    INSERT OR IGNORE INTO interaction_rules
      (id, scope_type, scope_value, trigger_pattern, severity, description, requires_active, source, reviewed)
    VALUES (@id, @scope_type, @scope_value, @trigger_pattern, 'caution', @description, 1, 'supplement_library', 0)
  `);

  for (let ai = 0; ai < antagonists.length; ai++) {
    const antag = antagonists[ai];
    const antagonistPattern = escapeRegex(antag.compound.toLowerCase());
    const sourcePattern = escapeRegex(entry.compound.toLowerCase());
    const effect = antag.effect ?? "may compete for absorption";

    // Find the antagonist's own library entry to get its linked catalog entries.
    const antagonistLib = db.prepare(
      "SELECT id FROM supplement_library WHERE lower(compound) = lower(?)"
    ).get(antag.compound) as { id: string } | undefined;
    const antagonistCatalogs: { id: string }[] = antagonistLib
      ? (db.prepare("SELECT id FROM treatment_catalog WHERE library_id = ?").all(antagonistLib.id) as { id: string }[])
      : [];

    // Rule A: scoped to source, triggered by antagonist label in context.
    const descA = `${entry.compound} and ${antag.compound}: ${effect}.`;
    for (const cat of linkedCatalogs) {
      ins.run({
        id: `supl_antag_${entry.id.slice(-8)}_${ai}_a_${cat.id.slice(-8)}`,
        scope_type: "catalog_id",
        scope_value: cat.id,
        trigger_pattern: antagonistPattern,
        description: descA,
      });
    }

    // Rule B: scoped to antagonist compound (reciprocal), triggered by source label.
    const descB = `${antag.compound} and ${entry.compound}: ${effect}.`;
    for (const aCat of antagonistCatalogs) {
      ins.run({
        id: `supl_antag_${entry.id.slice(-8)}_${ai}_b_${aCat.id.slice(-8)}`,
        scope_type: "catalog_id",
        scope_value: aCat.id,
        trigger_pattern: sourcePattern,
        description: descB,
      });
    }
  }
}

// ── JSON helper ───────────────────────────────────────────────────────────────

function parseJson<T>(v: unknown, fallback: T): T {
  if (Array.isArray(v)) return v as T;
  if (typeof v !== "string" || !v) return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

// ── Active supplement context (for Stage 2 enrichment) ───────────────────────

export interface SupplementContext {
  label: string;
  dose: string | null;
  useCases: string[];
  intakeGuidance: string[];
  activeAntagonists: Array<{ compound: string; effect: string }>;
}

/**
 * Loads approved library data for all active supplement treatment records,
 * cross-referencing antagonists against the user's other active supplements.
 * Returns null when no supplements have reviewed library entries.
 */
export function getActiveSupplementContext(): SupplementContext[] | null {
  const db = getDb();

  // Get active supplement records with their catalog library_id.
  const rows = db.prepare(`
    SELECT r.id, r.label, r.dose,
           s.compound, s.use_cases, s.intake_guidance, s.antagonists
    FROM treatment_records r
    JOIN treatment_catalog c ON c.id = r.catalog_id
    JOIN supplement_library s ON s.id = c.library_id
    WHERE r.type = 'supplement'
      AND r.status IN ('active', 'paused')
      AND s.enrichment_reviewed = 1
  `).all() as {
    id: string; label: string; dose: string | null;
    compound: string; use_cases: string; intake_guidance: string; antagonists: string;
  }[];

  if (rows.length === 0) return null;

  // Collect all active supplement compound names for antagonist cross-check.
  const activeCompounds = new Set(rows.map(r => r.compound.toLowerCase()));

  const out: SupplementContext[] = [];
  for (const r of rows) {
    const useCases = (parseJson(r.use_cases, []) as Array<{ label: string; evidence?: string }>)
      .map(u => u.evidence ? `${u.label} (${u.evidence})` : u.label);
    const intakeGuidance = (parseJson(r.intake_guidance, []) as Array<{ rule: string; reason?: string }>)
      .map(i => i.reason ? `${i.rule} — ${i.reason}` : i.rule);
    const antagonists = (parseJson(r.antagonists, []) as Array<{ compound: string; effect?: string }>)
      .filter(a => activeCompounds.has(a.compound.toLowerCase()))
      .map(a => ({ compound: a.compound, effect: a.effect ?? "may compete for absorption" }));

    out.push({ label: r.label, dose: r.dose, useCases, intakeGuidance, activeAntagonists: antagonists });
  }

  return out.length > 0 ? out : null;
}
