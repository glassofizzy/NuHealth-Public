import "server-only";
import { v4 as uuid } from "uuid";
import { getDb, getActiveSymptoms, getFreshnessWindowsOverride } from "./db";
import { callLLM, isLLMEnabled, GeminiAuthError, type LLMMetrics } from "./aiProvider";
import { scrubTextForCloud } from "./piiScrubber";
import { makeTraceCallback, writeFailureTrace, newGenerationId } from "./insightTracer";
import { EXPLORER_REPORT_SCHEMA } from "./insightSchemas";
import { resolveExplorerResearchPrompt, resolveExplorerEvaluatorPrompt } from "./treatmentExplorerPrompts";
import { buildClinicalContext, detectPatterns } from "./patterns";
import { getTreatments, getCatalog, findOrCreateCatalogEntry } from "./treatmentDb";
import { isActivelyTaken, type TreatmentCatalog } from "./treatmentTypes";
import { getChapters } from "./healthChapterDb";
import { computeEntityFlags, flagsForEntity } from "./interactionFlagsService";
import { inferTreatmentClass, ANTIBIOTIC_RE, type ActiveTreatment } from "./interactionEngine";
import { computeFreshness, resolveWindows, isVolatilityClass, type FreshnessWindows } from "./freshness";
import {
  getSupplementLibraryByCatalog, enrichSupplementLibrary, matchDosing, referencedBiomarkerIds,
  type DoseGuideline,
} from "./supplementLibraryEnrich";
import { getDrugLibraryByCatalog, enrichDrugLibrary } from "./drugLibraryEnrich";
import { getProcedureLibraryByCatalog, enrichProcedureLibrary } from "./procedureLibraryEnrich";
import { buildDosingContext, computeDosageAlert } from "./treatmentDosageInsight";
import {
  coerceExplorerReport,
  type ProposedTreatment, type ExplorerReport, type DeterministicExploration,
  type ExplorerRelation, type ExplorerContra, type ExplorerStaleness,
  type ExplorationStatus, type ExplorationRunStatus, type ExplorationNarrativeError,
  type ExplorationView,
} from "./treatmentExplorerTypes";

export type { ExplorationView } from "./treatmentExplorerTypes";

/**
 * Treatment Explorer — check a CANDIDATE treatment against the user's full
 * record before starting it. Explorations live in `treatment_explorations`
 * (never `treatment_records` — structural exclusion from every treatment /
 * insight / visualization query) but share `treatment_catalog` via
 * find-or-create, so the existing enrichment pipeline covers candidates too.
 *
 * Background pipeline (fired from POST /api/treatments/explore):
 *   ensure enrichment → deterministic pass (persisted immediately) →
 *   research agent (grounded search, drafts the report) →
 *   evaluator agent (verifies citations, calibrates, enforces register) →
 *   persist final report. run_status drives the card pill
 *   (Researching… / REVIEW / FAILED+Retry).
 */

export const EXPLORER_SELF_ID = "exploration:proposed";

// ── Row CRUD ──────────────────────────────────────────────────────────────────

function parseJson<T>(sv: unknown, fallback: T): T {
  if (typeof sv !== "string" || !sv) return fallback;
  try { return JSON.parse(sv) as T; } catch { return fallback; }
}

function hydrate(row: Record<string, unknown>): ExplorationView {
  return {
    ...(row as Omit<ExplorationView, "proposed" | "deterministic" | "narrative">),
    proposed: parseJson(row.proposed, { type: "medication", name: "?" } as ProposedTreatment),
    deterministic: parseJson<DeterministicExploration | null>(row.deterministic, null),
    narrative: parseJson<ExplorerReport | null>(row.narrative, null),
  };
}

export function insertExploration(p: ProposedTreatment, catalogId: string | null): string {
  const id = uuid();
  getDb().prepare(
    "INSERT INTO treatment_explorations (id, proposed, catalog_id) VALUES (?, ?, ?)"
  ).run(id, JSON.stringify(p), catalogId);
  return id;
}

interface ExplorationPatch {
  catalog_id?: string | null;
  deterministic?: DeterministicExploration | null;
  narrative?: ExplorerReport | null;
  narrative_error?: string | null;
  generation_id?: string | null;
  run_status?: ExplorationRunStatus;
}

export function updateExploration(id: string, patch: ExplorationPatch): void {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if ("catalog_id" in patch) { sets.push("catalog_id = ?"); vals.push(patch.catalog_id ?? null); }
  if ("deterministic" in patch) { sets.push("deterministic = ?"); vals.push(patch.deterministic ? JSON.stringify(patch.deterministic) : null); }
  if ("narrative" in patch) { sets.push("narrative = ?"); vals.push(patch.narrative ? JSON.stringify(patch.narrative) : null); }
  if ("narrative_error" in patch) { sets.push("narrative_error = ?"); vals.push(patch.narrative_error ?? null); }
  if ("generation_id" in patch) { sets.push("generation_id = ?"); vals.push(patch.generation_id ?? null); }
  if ("run_status" in patch) { sets.push("run_status = ?"); vals.push(patch.run_status); }
  if (sets.length === 0) return;
  sets.push("updated_at = datetime('now')");
  getDb().prepare(`UPDATE treatment_explorations SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
}

export function setExplorationStatus(id: string, status: ExplorationStatus): void {
  getDb().prepare(
    "UPDATE treatment_explorations SET status = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(status, id);
}

/** Called by POST /api/treatments when a record is created from an exploration. */
export function markExplorationConverted(id: string, recordId: string): void {
  getDb().prepare(
    "UPDATE treatment_explorations SET status = 'converted', converted_record_id = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(recordId, id);
}

export function deleteExploration(id: string): boolean {
  // LLM traces (llm_stage_traces via generation_id) are deliberately kept — the
  // pipeline audit trail outlives a discarded exploration.
  return getDb().prepare("DELETE FROM treatment_explorations WHERE id = ?").run(id).changes > 0;
}

export function listExplorations(): ExplorationView[] {
  const rows = getDb().prepare(
    "SELECT * FROM treatment_explorations ORDER BY created_at DESC"
  ).all() as Record<string, unknown>[];
  return rows.map(hydrate);
}

export function getExploration(id: string): ExplorationView | null {
  const row = getDb().prepare("SELECT * FROM treatment_explorations WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  return row ? hydrate(row) : null;
}

// ── Deterministic pass ────────────────────────────────────────────────────────

/** The candidate as an engine-shaped ActiveTreatment — participates in every
 *  matcher (allergy / rules / DDI / resistance) exactly like a real active row. */
export function buildSyntheticTreatment(p: ProposedTreatment, cat?: TreatmentCatalog | null): ActiveTreatment {
  const cls = p.class ?? cat?.class ?? inferTreatmentClass(p.name);
  return {
    id: EXPLORER_SELF_ID,
    label: p.name,
    type: p.type,
    class: cls,
    catalogId: cat?.id ?? null,
    flags: cat?.flags ?? [],
    defaultInteractions: cat?.default_interactions ?? [],
    isAntibiotic: ANTIBIOTIC_RE.test(`${cls ?? ""} ${p.name}`),
  };
}

function describeDose(g: DoseGuideline): string {
  const dose = g.dose_per_kg != null ? `${g.dose_per_kg} ${g.unit}/kg`
    : g.dose_min != null && g.dose_max != null && g.dose_min !== g.dose_max ? `${g.dose_min}–${g.dose_max} ${g.unit}`
    : `${g.dose_min ?? g.dose_max ?? "—"} ${g.unit}`;
  const bits = [`${g.label ?? g.kind}: ${dose}`];
  if (g.protocol_note) bits.push(`(${g.protocol_note})`);
  if (g.rationale) bits.push(`— ${g.rationale}`);
  return bits.join(" ");
}

function humanAge(reportDate: string, today: string): string {
  const days = Math.max(0, Math.floor((Date.parse(today) - Date.parse(reportDate)) / 86_400_000));
  if (days < 60) return `${days} days`;
  if (days < 365) return `${Math.round(days / 30)} months`;
  return `${Math.round((days / 365) * 10) / 10} years`;
}

const STALENESS_CAP = 15;

/** Edge-case 2 — old labs weaken the guidance; say so explicitly. */
function computeStalenessNotes(): ExplorerStaleness[] {
  const ctx = buildClinicalContext();
  const windows = resolveWindows(getFreshnessWindowsOverride() as Partial<FreshnessWindows> | null);
  const today = new Date().toISOString().slice(0, 10);
  const out: ExplorerStaleness[] = [];
  for (const m of ctx.markers.values()) {
    const cls = isVolatilityClass(m.volatilityClass) ? m.volatilityClass : null;
    const f = computeFreshness(cls, m.reportDate, today, windows);
    if (f !== "stale" && f !== "historical") continue;
    out.push({
      biomarkerId: m.id, name: m.name, reportDate: m.reportDate, freshness: f,
      note: `Your ${m.name} value is ${humanAge(m.reportDate, today)} old — guidance may be affected.`,
    });
    if (out.length >= STALENESS_CAP) break;
  }
  return out;
}

/**
 * The instant half of the report — reviewed interaction rules, dosage alert,
 * library reference data ("helps with"/"competes with", dosage ranges, intake
 * best practices), and biomarker staleness. Reads only; never persists.
 * Fresh (reviewed=0) enrichment is included but labeled `preliminary`.
 */
export function runDeterministicExploration(p: ProposedTreatment, catalogId: string | null): DeterministicExploration {
  const cat = catalogId ? getCatalog().find(c => c.id === catalogId) ?? null : null;
  const synthetic = buildSyntheticTreatment(p, cat);

  const flags = flagsForEntity(
    computeEntityFlags(undefined, undefined, {
      extraTreatments: [synthetic],
      extraContextText: [p.dose ?? "", p.indication ?? ""],
    }),
    "treatment_record", EXPLORER_SELF_ID,
  );

  let dosageAlert: DeterministicExploration["dosageAlert"] = null;
  let libraryProfile: DeterministicExploration["libraryProfile"] = null;
  const helpsWith: ExplorerRelation[] = [];
  const competesWith: ExplorerRelation[] = [];
  const contraindications: ExplorerContra[] = [];

  const activeTx = getTreatments().filter(isActivelyTaken)
    .map(t => ({ label: t.label ?? t.catalog_name ?? "treatment", cls: (t.class ?? "").toLowerCase() }));
  const activeMatchFor = (compound: string): string | null => {
    const c = compound.toLowerCase();
    if (!c) return null;
    const hit = activeTx.find(t => t.label.toLowerCase().includes(c) || (t.cls && t.cls === c));
    return hit?.label ?? null;
  };

  if (cat && p.type === "supplement") {
    const library = getSupplementLibraryByCatalog(cat.id);
    if (library) {
      const preliminary = library.enrichment_reviewed !== 1;
      const dctx = buildDosingContext({}, referencedBiomarkerIds(library.dosing_guidelines));
      const matched = matchDosing(library.dosing_guidelines, dctx);
      if (p.dose?.trim()) dosageAlert = computeDosageAlert(matched, p.dose, library);
      libraryProfile = {
        kind: "supplement",
        compound: library.compound,
        rda_display: library.rda_display,
        ul_display: library.ul_display,
        ul_mg: library.ul_mg,
        absorption_window_mg: library.absorption_window_mg,
        forms: library.forms,
        form_recommendation: library.form_recommendation,
        use_cases: library.use_cases,
        intake_guidance: library.intake_guidance,
        matchedDosing: {
          baseline: matched.baseline ? describeDose(matched.baseline) : null,
          situational: matched.situational.map(describeDose),
          protocol: matched.protocol.map(describeDose),
        },
        sideEffects: cat.default_side_effects,
        interactions: cat.default_interactions,
        preliminary,
      };
      for (const r of library.synergies) helpsWith.push({ compound: r.compound, note: r.benefit ?? r.effect ?? "", activeMatch: activeMatchFor(r.compound) });
      for (const r of library.antagonists) competesWith.push({ compound: r.compound, note: r.effect ?? r.benefit ?? "", activeMatch: activeMatchFor(r.compound) });
      for (const c of library.contraindications) contraindications.push({ condition: c.condition, note: c.note, severity: c.severity, preliminary });
    }
  }

  if (cat && !libraryProfile && (p.type === "medication" || p.type === "injection")) {
    const drug = getDrugLibraryByCatalog(cat.id);
    if (drug) {
      const preliminary = drug.enrichment_reviewed !== 1;
      const dosingLines = drug.dosing_guidelines.map(g => {
        const range = g.dose_min != null ? (g.dose_max != null && g.dose_max !== g.dose_min ? `${g.dose_min}–${g.dose_max}` : `${g.dose_min}`) : null;
        return [g.indication, range && g.unit ? `${range} ${g.unit}` : range, g.frequency, g.titration_note].filter(Boolean).join(" · ");
      }).filter(Boolean);
      const sections: { label: string; items: string[] }[] = [];
      if (dosingLines.length) sections.push({ label: "Dosing", items: dosingLines });
      if (drug.monitoring.length) sections.push({ label: "Monitoring", items: drug.monitoring.map(m => [m.parameter, m.timing].filter(Boolean).join(" — ")) });
      if (drug.boxed_warning) sections.push({ label: "Boxed warning", items: [drug.boxed_warning] });
      libraryProfile = {
        kind: "drug",
        compound: drug.generic_name,
        rda_display: null, ul_display: null, ul_mg: null, absorption_window_mg: null,
        forms: [], form_recommendation: null,
        use_cases: drug.indications.map(i => ({ label: i.label, evidence: i.evidence })),
        intake_guidance: drug.intake_guidance,
        matchedDosing: null,
        sideEffects: drug.side_effects.map(s => s.serious ? `${s.effect} (serious)` : s.effect),
        interactions: drug.interactions.map(i => i.drug_or_class),
        sections,
        alternatives: drug.alternatives,
        preliminary,
      };
      for (const c of drug.contraindications) contraindications.push({ condition: c.condition, note: c.note, severity: c.severity, preliminary });
    }
  }

  if (cat && !libraryProfile && (p.type === "procedure" || p.type === "physio")) {
    const proc = getProcedureLibraryByCatalog(cat.id);
    if (proc) {
      const preliminary = proc.enrichment_reviewed !== 1;
      const sections: { label: string; items: string[] }[] = [];
      if (proc.typical_course) sections.push({ label: "Typical course", items: [proc.typical_course] });
      if (proc.preparation.length) sections.push({ label: "Preparation", items: proc.preparation });
      if (proc.what_happens.length) sections.push({ label: "What happens", items: proc.what_happens });
      if (proc.recovery_aftercare.length) sections.push({ label: "Recovery & aftercare", items: proc.recovery_aftercare });
      if (proc.risks_complications.length) sections.push({ label: "Risks", items: proc.risks_complications.map(r => r.note ? `${r.risk} — ${r.note}` : r.risk) });
      if (proc.precautions.length) sections.push({ label: "Precautions", items: proc.precautions });
      libraryProfile = {
        kind: "procedure",
        compound: proc.name,
        rda_display: null, ul_display: null, ul_mg: null, absorption_window_mg: null,
        forms: [], form_recommendation: null,
        use_cases: proc.indications.map(i => ({ label: i.label, evidence: i.evidence })),
        intake_guidance: [],
        matchedDosing: null,
        sideEffects: [],
        interactions: [],
        overview: proc.overview,
        sections,
        alternatives: proc.alternatives,
        preliminary,
      };
      for (const c of proc.contraindications) contraindications.push({ condition: c.condition, note: c.note, severity: c.severity, preliminary });
    }
  }

  if (cat && !libraryProfile &&
      (cat.default_side_effects.length > 0 || cat.default_interactions.length > 0 ||
       cat.default_contraindications.length > 0 || cat.flags.length > 0)) {
    const preliminary = cat.enrichment_reviewed !== 1;
    libraryProfile = {
      kind: "catalog",
      compound: cat.name,
      rda_display: null, ul_display: null, ul_mg: null, absorption_window_mg: null,
      forms: [], form_recommendation: null, use_cases: [], intake_guidance: [],
      matchedDosing: null,
      sideEffects: cat.default_side_effects,
      interactions: cat.default_interactions,
      preliminary,
    };
    for (const c of cat.default_contraindications) contraindications.push({ condition: c, note: "", severity: "info", preliminary });
  }

  return {
    flags, dosageAlert, contraindications, libraryProfile,
    helpsWith, competesWith,
    staleness: computeStalenessNotes(),
    catalogMatched: !!cat,
  };
}

// ── LLM payload (de-identified projection — discovery pattern) ────────────────

function buildExplorerPayload(p: ProposedTreatment, det: DeterministicExploration): {
  graph: Record<string, unknown>;
  validBiomarkerIds: Set<string>;
} {
  const ctx = buildClinicalContext();
  const patterns = detectPatterns(ctx);
  const windows = resolveWindows(getFreshnessWindowsOverride() as Partial<FreshnessWindows> | null);
  const today = new Date().toISOString().slice(0, 10);

  const all = getTreatments();
  const active = all.filter(isActivelyTaken);
  const activeIds = new Set(active.map(t => t.id));

  // Ids/labels/values only — no notes, provider, or contact fields; free-text
  // indication is PII-scrubbed. Other explorations are never included.
  const graph: Record<string, unknown> = {
    proposed: {
      type: p.type, name: p.name, class: p.class ?? null, brand: p.brand ?? null,
      dose: p.dose ?? null, schedule: p.schedule ?? null,
      indication: p.indication?.trim() ? scrubTextForCloud(p.indication) : null,
    },
    profile: { sex: ctx.profile?.sex ?? null, age: ctx.age, lifeStage: ctx.profile?.life_stage ?? null },
    treatments: active.map(t => ({
      type: "treatment_record", id: t.id, label: t.label ?? t.catalog_name ?? "treatment",
      kind: t.type, class: t.class ?? null, dose: t.dose, schedule: t.schedule,
      indication: t.indication?.trim() ? scrubTextForCloud(t.indication) : null,
    })),
    pastTreatments: all.filter(t => !activeIds.has(t.id)).map(t => ({
      label: t.label ?? t.catalog_name ?? "treatment", kind: t.type, class: t.class ?? null,
      start_date: t.start_date, end_date: t.end_date, status: t.status,
    })),
    chapters: getChapters().map(c => ({
      type: "health_chapter", id: c.id, label: c.label, domain: c.domain,
      status: c.status, allergen: c.allergy?.allergen ?? null,
    })),
    symptoms: getActiveSymptoms().map(sy => ({ type: "symptom", id: sy.symptom, label: sy.symptom, severity: sy.severity ?? null })),
    biomarkers: [...ctx.markers.values()].map(m => ({
      type: "biomarker", id: m.id, name: m.name, value: m.value, unit: m.unit,
      status: m.status, direction: m.direction, reportDate: m.reportDate,
      freshness: computeFreshness(isVolatilityClass(m.volatilityClass) ? m.volatilityClass : null, m.reportDate, today, windows),
    })),
    patterns: patterns.map(pt => ({ type: "pattern", id: pt.id, name: pt.name })),
    libraryProfile: det.libraryProfile,
    dosageAlert: det.dosageAlert,
    helpsWith: det.helpsWith,
    competesWith: det.competesWith,
    staleness: det.staleness,
    alreadyKnown: det.flags.map(f => ({ a: f.a, b: f.b, relation: f.relation, severity: f.severity, message: f.message })),
  };
  return { graph, validBiomarkerIds: new Set(ctx.markers.keys()) };
}

// ── Pipeline (background: enrich → deterministic → research → evaluator) ─────

class ExplorerParseError extends Error {}

/** Strict fence-tolerant parse. Deliberately NOT the shared parseLLMJson —
 *  its //-comment-stripping regex mangles the https:// URLs the report's
 *  `sources` require (it truncated every grounded report mid-string). The
 *  output is schema-enforced, so fences + JSON.parse is all we need. */
export function parseReportJson(raw: string): unknown {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  try { return JSON.parse(cleaned); } catch { return null; }
}

const EXPLORER_MAX_TOKENS = 16384;
type ExplorerStage = "treatment_explorer_research" | "treatment_explorer_evaluator";

async function runReportStage(
  stage: ExplorerStage,
  systemPrompt: string,
  userMessage: string,
  generationId: string,
  candidateName: string,
  opts: { useSearch: boolean; forceClaude?: boolean; validBiomarkerIds: Set<string>; hasIndication: boolean },
): Promise<ExplorerReport> {
  const traceOpts = {
    generationId, reportId: null, stage, patternId: candidateName,
    systemPrompt, userMessage, maxTokens: EXPLORER_MAX_TOKENS,
  } as const;
  let metrics: LLMMetrics | null = null;
  let raw: string;
  try {
    raw = await callLLM(systemPrompt, userMessage, {
      useSearch: opts.useSearch, schema: EXPLORER_REPORT_SCHEMA,
      maxTokens: EXPLORER_MAX_TOKENS, thinking: "low",
      forceClaude: opts.forceClaude, onMetrics: m => { metrics = m; },
    });
  } catch (err) {
    writeFailureTrace(traceOpts, err);
    throw err;
  }
  const tracer = makeTraceCallback(traceOpts);
  if (metrics) tracer(Object.assign(metrics as LLMMetrics, { response: raw }));
  const report = coerceExplorerReport(parseReportJson(raw), opts);
  if (!report) {
    const err = new ExplorerParseError(`${stage}: unusable report JSON for "${candidateName}"`);
    writeFailureTrace(traceOpts, err);
    throw err;
  }
  return report;
}

/** Reuse the existing enrichment flows on the shared catalog entry; skip when
 *  already enriched. Both enrichers swallow their own errors (return {ok:false}),
 *  so a failed enrichment degrades the report rather than failing the run. */
async function ensureEnrichment(p: ProposedTreatment, catalogId: string): Promise<void> {
  if (!isLLMEnabled()) return;
  if (p.type === "supplement") {
    const lib = getSupplementLibraryByCatalog(catalogId);
    if (lib && lib.dosing_guidelines.length > 0) return;
    await enrichSupplementLibrary(catalogId);
  } else if (p.type === "medication" || p.type === "injection") {
    const drug = getDrugLibraryByCatalog(catalogId);
    if (drug && drug.indications.length > 0) return;
    await enrichDrugLibrary(catalogId);
  } else if (p.type === "procedure" || p.type === "physio") {
    const proc = getProcedureLibraryByCatalog(catalogId);
    if (proc && (proc.overview || proc.indications.length > 0)) return;
    await enrichProcedureLibrary(catalogId);
  }
}

function classifyPipelineError(err: unknown): ExplorationNarrativeError {
  if (err instanceof GeminiAuthError) return "gemini_auth";
  if (err instanceof ExplorerParseError) return "parse";
  return "provider";
}

/**
 * The full background run for one exploration. Never throws — every failure
 * mode persists `run_status='error'` + a classified `narrative_error`, and the
 * deterministic results persisted mid-run survive regardless.
 */
export async function runExplorationPipeline(explorationId: string, opts?: { forceClaude?: boolean }): Promise<void> {
  const row = getExploration(explorationId);
  if (!row) return;
  const p = row.proposed;
  const generationId = newGenerationId();
  try {
    // (1) shared catalog + existing enrichment flow (skip if already enriched).
    const catalogId = row.catalog_id ?? findOrCreateCatalogEntry(p.type, p.name, p.class ?? null);
    try {
      await ensureEnrichment(p, catalogId);
    } catch (err) {
      if (err instanceof GeminiAuthError) throw err;
      console.warn(`[explorer] enrichment failed for "${p.name}" (continuing):`, err);
    }

    // (2) deterministic pass over the (possibly just-enriched) catalog data —
    // persisted immediately so the drawer has it even while the LLM runs.
    const deterministic = runDeterministicExploration(p, catalogId);
    updateExploration(explorationId, { catalog_id: catalogId, deterministic, generation_id: generationId });

    if (!isLLMEnabled()) throw new Error("no LLM provider configured");

    // (3) research draft (grounded search) → (4) evaluator gate (final report).
    const { graph, validBiomarkerIds } = buildExplorerPayload(p, deterministic);
    const stageOpts = { forceClaude: opts?.forceClaude, validBiomarkerIds, hasIndication: !!p.indication?.trim() };
    const draft = await runReportStage(
      "treatment_explorer_research", resolveExplorerResearchPrompt(),
      JSON.stringify(graph), generationId, p.name, { ...stageOpts, useSearch: true });
    const final = await runReportStage(
      "treatment_explorer_evaluator", resolveExplorerEvaluatorPrompt(),
      JSON.stringify({ ...graph, draft }), generationId, p.name, { ...stageOpts, useSearch: false });

    updateExploration(explorationId, {
      narrative: final, narrative_error: null, run_status: "complete", generation_id: generationId,
    });
    console.log(`[explorer] "${p.name}" complete gen=${generationId.slice(0, 8)} — watchOuts=${final.watchOuts.length} interactions=${final.interactionsWithCurrent.length} alternatives=${final.alternatives.length}`);
  } catch (err) {
    const kind = classifyPipelineError(err);
    console.error(`[explorer] "${p.name}" pipeline failed (${kind}):`, err);
    updateExploration(explorationId, { narrative_error: kind, run_status: "error", generation_id: generationId });
  }
}

/** Fire-and-forget wrapper (the fireDiscovery pattern) — the route returns
 *  immediately; the band polls GET while run_status='running'. */
export function fireExplorationPipeline(explorationId: string, opts?: { forceClaude?: boolean }): void {
  runExplorationPipeline(explorationId, opts).catch(err =>
    console.error("[explorer] background pipeline threw:", err));
}
