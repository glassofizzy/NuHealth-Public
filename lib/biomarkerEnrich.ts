import { v4 as uuid } from "uuid";
import { getDb, getAppSettings } from "./db";
import { BIOMARKER_ALIASES } from "./biomarkerAliases";
import { callLLM, isLLMEnabled } from "./aiProvider";

// ── Levenshtein distance ──────────────────────────────────────────────────────

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0)
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i-1] === b[j-1]
        ? dp[i-1][j-1]
        : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
    }
  }
  return dp[m][n];
}

export interface FuzzyMatch {
  id: string;
  name: string;
  distance: number;
}

export function findFuzzyMatch(rawName: string): FuzzyMatch | null {
  const results = findFuzzyMatches(rawName, 1);
  return results[0] ?? null;
}

/**
 * Return up to `limit` fuzzy-matched biomarkers for `rawName`, sorted by distance.
 * Uses a slightly looser threshold than findFuzzyMatch to surface plausible suggestions.
 *
 * NOTE: intentionally raw edit-distance only. Token-overlap heuristics were tried and rejected —
 * Hepatitis A/B/C antibody names differ only by a single discriminating character, so token or
 * loosened-distance matching confidently cross-suggests the wrong marker. Precise near-miss
 * resolution belongs in the curated alias map (see aliasKeyCandidates), not here.
 */
export function findFuzzyMatches(rawName: string, limit = 3): FuzzyMatch[] {
  const db = getDb();
  const normalized = rawName.toLowerCase().trim();
  // Looser threshold for suggestions (we want to surface near-misses for UX)
  const threshold = normalized.length <= 5 ? 2 : normalized.length <= 10 ? 3 : 5;

  const seen = new Set<string>();
  const candidates: FuzzyMatch[] = [];

  // Check aliases first (known synonyms — highest confidence)
  for (const [alias, canonicalId] of Object.entries(BIOMARKER_ALIASES)) {
    if (seen.has(canonicalId)) continue;
    const d = levenshtein(normalized, alias);
    if (d > 0 && d <= threshold) {
      const bio = db.prepare("SELECT id, name FROM biomarkers WHERE id = ?")
        .get(canonicalId) as { id: string; name: string } | undefined;
      if (bio) { candidates.push({ id: bio.id, name: bio.name, distance: d }); seen.add(canonicalId); }
    }
  }

  // Check all biomarker names in the DB
  const allBios = db.prepare("SELECT id, name FROM biomarkers").all() as { id: string; name: string }[];
  for (const bio of allBios) {
    if (seen.has(bio.id)) continue;
    const d = levenshtein(normalized, bio.name.toLowerCase());
    if (d > 0 && d <= threshold) {
      candidates.push({ id: bio.id, name: bio.name, distance: d });
      seen.add(bio.id);
    }
  }

  return candidates.sort((a, b) => a.distance - b.distance).slice(0, limit);
}

// ── Enrichment prompt ─────────────────────────────────────────────────────────

export const ENRICH_SYSTEM = `You are a clinical laboratory metadata normalizer.

Given a biomarker name and unit from a blood, urine, or biometrics report, return structured metadata for app indexing and display.

You are not interpreting the user's health result. You are only normalizing biomarker identity, category, units, and basic metadata.

Naming standard:
- canonicalName must use: Long Clinical Name (Common Abbreviation)
- Examples:
  - Estradiol (E2)
  - Follicle-Stimulating Hormone (FSH)
  - Urea Nitrogen (BUN)
  - C-Reactive Protein (CRP)
  - Hemoglobin A1c (HbA1c)
- If no widely used abbreviation exists, use only the long clinical name.
- Preserve clinically meaningful distinctions, e.g. Free Testosterone vs Total Testosterone, Direct Bilirubin vs Total Bilirubin, HDL Cholesterol vs LDL Cholesterol.
- Do not merge different biomarkers just because they sound similar.

Available category IDs and their meaning:
- biometrics: Physical measurements and vital signs
- heart: Lipids, lipoproteins, cardiovascular risk markers
- metabolic: Glucose handling, insulin sensitivity, metabolic markers
- blood: Red and white cell counts, platelets, oxygen-carrying capacity
- inflammation: Systemic inflammation, immune activity, autoimmune markers
- liver: Liver enzymes, bilirubin, bile markers, protein synthesis
- kidney: Filtration, electrolytes, acid-base markers, waste clearance
- vitamins: Nutrients, vitamins, minerals, iron studies, B12, folate, vitamin D
- hormones: Thyroid, adrenal, reproductive, pituitary, and sex hormones
- cancer: Tumour markers and cancer screening-related blood markers
- urine: Urine dipstick, microscopy, albumin/creatinine ratio, urine chemistry

Return ONLY valid JSON matching this exact schema. No markdown, no code fences, no commentary.

{
  "canonicalName": "standard clinical name using Long Name (Common Abbreviation) where applicable",
  "categoryId": "one of the category IDs listed above",
  "description": "one sentence, max 20 words",
  "unit": "canonical SI or common clinical unit, matching the input unit if clinically valid",
  "phaseDependent": false,
  "genderDependent": false,
  "volatilityClass": null,
  "likelyChanges": false,
  "referenceRanges": [
    {
      "ref_min": null,
      "ref_max": null,
      "optimal_min": null,
      "optimal_max": null,
      "ref_text": null,
      "gender": null,
      "age_min": null,
      "age_max": null,
      "cycle_phase": null,
      "label": "Adults",
      "ethnicity": null
    }
  ],
  "aliases": [],
  "correlations": [],
  "source": "recognized clinical reference source, or null if uncertain"
}

Rules:
1. Do not hallucinate. If the biomarker identity is uncertain, return the most likely canonicalName and set source to null.
2. Do not invent reference ranges. Use an empty referenceRanges array if reliable ranges are not known.
3. If the range is directional, use ref_text (e.g. "<20 IU/mL" or "Negative") instead of numeric bounds.
4. Do not create optimal_min/optimal_max unless explicitly provided by a vetted source (e.g. Endocrine Society, ADA guidelines). Otherwise null.
5. Unit must be the canonical display unit for this biomarker if known. If the input unit is valid and commonly used, preserve it.
6. Do not convert units unless the conversion is exact and clinically standard.
7. Set phaseDependent true only for reproductive hormones that vary meaningfully by menstrual cycle phase, such as Estradiol (E2), Progesterone, Luteinizing Hormone (LH), and Follicle-Stimulating Hormone (FSH).
8. Set genderDependent true if adult reference ranges commonly differ by sex, such as Hemoglobin, Hematocrit, Ferritin, Creatinine, Testosterone, Estradiol, FSH, LH, and some liver enzymes.
9. Category must reflect the clinical use of the biomarker, not just the sample type. Example: urine albumin/creatinine ratio belongs to urine; serum albumin belongs to liver.
10. If a biomarker could fit multiple categories, choose the category most useful for consumer health tracking.
11. Source must be a recognized medical or laboratory reference, such as MedlinePlus, Mayo Clinic Laboratories, NHS, CDC, AACC/Testing.com, Endocrine Society, AASLD, KDIGO, ADA, or a lab-provided reference range.
12. Do not cite a source unless it plausibly covers that biomarker or reference concept.
13. Be succinct. Every value should be display-ready.
14. referenceRanges: return one entry per distinct population segment. For gender-dependent biomarkers, return separate rows with gender "M" and "F". For phase-dependent biomarkers, return one row per applicable cycle phase. Available cycle_phase values: "Follicular", "Luteal", "Mid-cycle", "IVF stim", "Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester". NEVER use "Post-menopause" as a cycle_phase value. For age-stratified biomarkers (e.g. AMH), return separate rows with age_min/age_max in years. If no reliable range exists, return an empty array.
15. label: a short human-readable string describing the population segment (e.g. "Female", "Male", "Luteal", "Female 25–30", "Asian - Healthy Weight"). Use "Adults" for a universal adult range with no stratification.
15b. ethnicity: use when clinically established ethnic-specific reference ranges are published by a major guideline body (e.g. WHO Asia-Pacific BMI cutoffs for "Asian", NICE South Asian thresholds). Use null for universal ranges. Do not invent ethnic stratifications.
16. aliases: up to 5 common name variants, abbreviations, or alternate spellings used in lab reports. Always include the standalone abbreviation if the canonicalName uses "Long Name (Abbreviation)" format — e.g. for "Body Mass Index (BMI)" include "BMI" as an alias. Do not include partial strings that would cause false positives. Empty array if none.
17. correlations: up to 5 well-known physiological relationships with other biomarkers. name must be the full canonical name of the related biomarker (e.g. "Hemoglobin A1c (HbA1c)"). direction "positive" means both markers tend to rise/fall together; "negative" means inversely related. note must be one sentence (max 20 words) explaining the mechanism. Only include relationships you are confident about from clinical literature. Do not use vague category names — name a specific, commonly tested biomarker. Empty array if uncertain.
18. Do not hallucinate aliases or correlations. Empty arrays are correct when uncertain.
19. volatilityClass: choose the slug that best matches the biomarker's physiological stability. Valid values: "stable_genetic" (timeless), "structural_imaging" (24 mo), "lipid" (12 mo), "ovarian_reserve" (12 mo), "nutrient" (12 mo), "glycemic" (3 mo), "liver_enzyme" (3 mo), "inflammation" (8 wk), "reproductive_hormone" (6 mo, cycle-aware), "urine" (4 wk). Set to null if none of the above fits.
20. likelyChanges: true if the value typically changes meaningfully within weeks in response to lifestyle, medication, or acute events (e.g. glucose, CRP, liver enzymes, triglycerides). False for structurally stable markers (e.g. height, genetic markers, creatinine, AMH).`;

/**
 * Returns the operator-customised enrichment prompt if one is set in app_settings,
 * otherwise the built-in ENRICH_SYSTEM. Synchronous DB read (Sprint L).
 */
export function getActiveEnrichPrompt(): string {
  return getAppSettings().enrich_prompt ?? ENRICH_SYSTEM;
}

export interface ProposedRange {
  ref_min: number | null;
  ref_max: number | null;
  optimal_min: number | null;
  optimal_max: number | null;
  ref_text: string | null;
  gender: "M" | "F" | null;
  age_min: number | null;
  age_max: number | null;
  cycle_phase: string | null;
  label: string | null;
  ethnicity: string | null;
}

export interface EnrichedProposal {
  canonicalName: string;
  categoryId: string;
  description: string;
  unit: string;
  phaseDependent: boolean;
  genderDependent: boolean;
  volatilityClass: string | null;
  likelyChanges: boolean;
  referenceRanges: ProposedRange[];
  aliases: string[];
  correlations: Array<{ name: string; direction: "positive" | "negative"; note: string }>;
  source: string;
  fuzzyMatch: FuzzyMatch | null;
  // legacy flat fields — kept optional for backward compat with existing pending_biomarkers rows
  refMin?: number | null;
  refMax?: number | null;
  optimalMin?: number | null;
  optimalMax?: number | null;
  refText?: string | null;
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function enrichNewBiomarker(
  biomarkerId: string,
  rawName: string,
  unit: string | null
): Promise<void> {
  const db = getDb();

  // Don't enqueue twice for the same live biomarker
  const existing = db
    .prepare("SELECT id FROM pending_biomarkers WHERE biomarker_id = ? AND status = 'pending'")
    .get(biomarkerId);
  if (existing) return;

  const fuzzyMatch = findFuzzyMatch(rawName);

  let proposed: EnrichedProposal;

  if (isLLMEnabled()) {
    try {
      const userMsg = `Biomarker name: "${rawName}"\nUnit: "${unit ?? "unknown"}"`;
      // useSearch: true — Gemini will ground its answer with live Google Search results
      // for up-to-date clinical reference ranges; no-op when falling back to Claude
      const raw = await callLLM(getActiveEnrichPrompt(), userMsg, { useSearch: true, jsonMode: true });
      const cleaned = raw.replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "").trim();
      const parsed = JSON.parse(cleaned) as Omit<EnrichedProposal, "fuzzyMatch">;
      proposed = { ...parsed, fuzzyMatch };
    } catch (err) {
      console.error("[enrich] LLM call failed:", err);
      proposed = fallbackProposal(rawName, unit, fuzzyMatch);
    }
  } else {
    proposed = fallbackProposal(rawName, unit, fuzzyMatch);
  }

  db.prepare(`
    INSERT OR IGNORE INTO pending_biomarkers
      (id, biomarker_id, raw_name, unit, proposed, llm_source, status)
    VALUES (?, ?, ?, ?, ?, ?, 'pending')
  `).run(
    uuid(), biomarkerId, rawName, unit ?? null,
    JSON.stringify(proposed),
    proposed.source
  );

  console.log(`[enrich] queued pending review for "${rawName}" (biomarker_id=${biomarkerId})`);
}

function fallbackProposal(
  rawName: string,
  unit: string | null,
  fuzzyMatch: FuzzyMatch | null
): EnrichedProposal {
  return {
    canonicalName: rawName,
    categoryId: "metabolic",
    description: "Enrichment pending — please complete manually.",
    unit: unit ?? "",
    phaseDependent: false,
    genderDependent: false,
    volatilityClass: null,
    likelyChanges: false,
    referenceRanges: [],
    aliases: [],
    correlations: [],
    source: "manual",
    fuzzyMatch,
  };
}

// ── Read helpers (used by admin API) ─────────────────────────────────────────

export interface PendingBiomarker {
  id: string;
  biomarker_id: string | null;
  raw_name: string;
  unit: string | null;
  proposed: EnrichedProposal;
  llm_source: string | null;
  created_at: string;
  status: "pending" | "approved" | "rejected";
}

export function getPendingBiomarkers(): PendingBiomarker[] {
  const rows = getDb()
    .prepare("SELECT * FROM pending_biomarkers ORDER BY created_at DESC")
    .all() as Array<Omit<PendingBiomarker, "proposed"> & { proposed: string }>;
  return rows.map(r => ({
    ...r,
    proposed: JSON.parse(r.proposed) as EnrichedProposal,
  }));
}
