import { NextRequest, NextResponse } from "next/server";
import { getDb, getReports, computeStatus, resolveRanges, getUserProfile, lookupAlias, createScanFinding } from "@/lib/db";
import { BIOMARKER_ALIASES, aliasKeyCandidates } from "@/lib/biomarkerAliases";
import { normalizeToCanonical } from "@/lib/units";
import { generateReportInsights } from "@/lib/insights";
import { fireDiscovery } from "@/lib/discovery/discover";
import { enrichNewBiomarker } from "@/lib/biomarkerEnrich";
import { recomputeAllDerived } from "@/lib/derivedBiomarkers";
import { refreshDosageAlerts } from "@/lib/treatmentDosageInsight";
import type { ScanFindingExtraction } from "@/lib/ollama";
import { v4 as uuid } from "uuid";

/**
 * Map a PDF section header string to the nearest canonical category ID.
 * Used when the extraction AI returns a section name (e.g. "HAEMATOLOGY (BLOOD)")
 * that doesn't match any user-created category by name — instead of creating a ghost
 * category row, we assign the biomarker to the closest canonical bucket.
 * The LLM enrichment pass will propose the correct canonical category; the user
 * can then apply or override it in the CMS.
 */
function mapSectionToCategory(section: string): string {
  const h = section.toLowerCase();
  if (/haematol|hematol|blood.?cell|\bcbc\b/.test(h))               return "blood";
  if (/lipid|cholesterol|cardiovasc|coronary/.test(h))              return "heart";
  if (/liver|hepat|biliru/.test(h))                                 return "liver";
  if (/kidney|renal|nephro/.test(h))                                return "kidney";
  if (/thyroid|hormone|endocrin|reproduc|pituitar|adrenal/.test(h)) return "hormones";
  if (/inflammat|immune|autoimmun|rheumat|serology|venereal|viral/.test(h)) return "inflammation";
  if (/vitamin|mineral|nutrient|micronutrient/.test(h))             return "vitamins";
  if (/urin/.test(h))                                               return "urine";
  if (/cancer|tumour|tumor|oncol/.test(h))                          return "cancer";
  if (/glucose|diabetes|diabetic|metabolic|insulin/.test(h))        return "metabolic";
  if (/biometric|vital|weight|height|\bbmi\b/.test(h))              return "biometrics";
  return "blood"; // safest fallback for unrecognised section headers
}

export async function GET() {
  return NextResponse.json(getReports());
}

export interface SavePayload {
  reportId: string;
  reportDate: string;
  labName?: string;
  cyclePhase?: string;
  scanFindings?: ScanFindingExtraction[];
  results: {
    biomarkerName: string;
    categoryName: string;
    value: number;
    unit: string;
    referenceMin?: number | null;
    referenceMax?: number | null;
    referenceText?: string | null;
    labFlag?: "H" | "L" | null;
    labUnit?: string | null;
    cyclePhase?: string;
    qualitativeResult?: string | null;
    valueOperator?: string | null;
  }[];
}

export async function PATCH(req: NextRequest) {
  const { reportId, reportDate, labName, cyclePhase } = await req.json() as {
    reportId: string;
    reportDate?: string;
    labName?: string | null;
    cyclePhase?: string | null;
  };
  const db = getDb();
  if (reportDate) {
    db.prepare("UPDATE lab_reports SET report_date = ? WHERE id = ?").run(reportDate, reportId);
  }
  if (labName !== undefined) {
    db.prepare("UPDATE lab_reports SET lab_name = ? WHERE id = ?").run(labName || null, reportId);
  }
  if (cyclePhase !== undefined) {
    db.prepare("UPDATE test_results SET cycle_phase = ? WHERE report_id = ?").run(cyclePhase || null, reportId);
  }
  return NextResponse.json({ ok: true });
}

export async function POST(req: NextRequest) {
  const payload = await req.json() as SavePayload;
  const db = getDb();
  const profile = getUserProfile();
  const userSex = profile?.sex ?? null;
  const userAge = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;

  // Update report metadata
  db.prepare("UPDATE lab_reports SET report_date = ?, lab_name = ? WHERE id = ?")
    .run(payload.reportDate, payload.labName || null, payload.reportId);

  const enrichQueue: { biomarkerId: string; rawName: string; unit: string }[] = [];

  const saveResult = db.transaction(() => {
    // Idempotent re-save: if results already exist for this report (re-extract scenario),
    // delete them first so re-saves don't create duplicates.
    const existingCount = (db.prepare("SELECT COUNT(*) as n FROM test_results WHERE report_id = ?")
      .get(payload.reportId) as { n: number }).n;
    if (existingCount > 0) {
      db.prepare("DELETE FROM test_results WHERE report_id = ?").run(payload.reportId);
      db.prepare("DELETE FROM report_insights WHERE report_id = ?").run(payload.reportId);
      console.log(`[reports] cleared ${existingCount} existing results for re-save of ${payload.reportId}`);
    }

    // Per-report deduplication: after alias resolution, two extracted rows may map
    // to the same canonical biomarker ID (e.g. "LH" + "Luteinising Hormone" → "lh").
    // Track seen IDs within this transaction and skip the duplicate.
    // NOTE: percentage variants (neut_pct) and absolute counts (neut) alias to different
    // IDs and are NOT skipped — they are genuinely different biomarkers.
    const seenBiomarkerIds = new Set<string>();

    for (const r of payload.results) {
      // Skip negative values — except qualitative results which use value=0 as a sentinel
      if (!r.qualitativeResult && r.value < 0) {
        console.warn(`[reports] skipping negative value: ${r.biomarkerName} = ${r.value}`);
        continue;
      }

      // Resolve category: prefer an exact (case-insensitive) match against existing categories
      // so user-created CMS categories are respected.  When no match is found, map the PDF
      // section header to the nearest canonical category instead of creating a ghost row.
      // The LLM enrichment pass will later propose the precise canonical category.
      let cat = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER(?)").get(r.categoryName) as { id: string } | undefined;
      if (!cat) {
        cat = { id: mapSectionToCategory(r.categoryName) };
      }

      // Resolve biomarker: exact name match first
      let bio = db.prepare("SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?)").get(r.biomarkerName) as { id: string } | undefined;

      // Alias fallback: DB aliases take priority (CMS edits), static file as fallback.
      // Try each high-precision name variant (full name, then the parenthetical abbreviation)
      // so "Long Name (ABBR)" forms resolve to an existing marker instead of spawning a dup —
      // e.g. "Hepatitis C Antibody (Anti-HCV)" → "anti-hcv" alias → existing HCV Ab marker.
      if (!bio) {
        for (const key of aliasKeyCandidates(r.biomarkerName)) {
          const canonicalId = lookupAlias(key) ?? BIOMARKER_ALIASES[key];
          if (canonicalId) {
            const found = db.prepare("SELECT id FROM biomarkers WHERE id = ?").get(canonicalId) as { id: string } | undefined;
            if (found) { bio = found; break; }
          }
        }
      }

      // Still no match — create a bare-minimum biomarker row so the result isn't lost,
      // then queue async LLM enrichment to fill in metadata via pending_biomarkers.
      if (!bio) {
        const bioId = uuid();
        db.prepare("INSERT INTO biomarkers (id, category_id, name, unit) VALUES (?, ?, ?, ?)")
          .run(bioId, cat.id, r.biomarkerName, r.unit);
        bio = { id: bioId };

        // Store the lab's range as provenance (canonical range will come from enrichment)
        if (r.referenceMin != null || r.referenceMax != null) {
          db.prepare("INSERT INTO reference_ranges (id, biomarker_id, ref_min, ref_max) VALUES (?, ?, ?, ?)")
            .run(uuid(), bioId, r.referenceMin ?? null, r.referenceMax ?? null);
        }

        // Queue for LLM enrichment (fire-and-forget after transaction)
        enrichQueue.push({ biomarkerId: bioId, rawName: r.biomarkerName, unit: r.unit });
      }

      // Skip if this canonical biomarker already has a result in this report
      // (handles "LH" + "Luteinising Hormone" in the same PDF both resolving to "lh")
      if (seenBiomarkerIds.has(bio.id)) continue;
      seenBiomarkerIds.add(bio.id);

      // Normalize to canonical SI unit for cross-lab comparability on trend charts.
      // e.g. Estradiol 993.8 pg/mL → 3649.4 pmol/L (canonical); lab_unit stores "pg/mL"
      // Vitamin D uses a biomarker-specific factor (2.496) distinct from Progesterone (3.18).
      const bioUnit = (
        db.prepare("SELECT unit FROM biomarkers WHERE id = ?")
          .get(bio.id) as { unit: string | null } | undefined
      )?.unit ?? null;
      const { value: normalizedValue, labUnit: derivedLabUnit } =
        normalizeToCanonical(r.value, r.unit, bioUnit, bio.id);
      // Explicit labUnit in the payload (set by the upload review page) takes precedence
      const finalLabUnit = r.labUnit ?? derivedLabUnit;

      // Compute status using canonical DB range (consistent across labs).
      // Pass qualitativeResult + valueOperator for the qualitative/detection-limit branches.
      const phase = r.cyclePhase || payload.cyclePhase || null;
      const range = resolveRanges(bio.id, phase, null, userSex, userAge);
      // Fetch biomarker's qualitative_expected for status resolution
      const bioFull = db.prepare("SELECT qualitative_expected FROM biomarkers WHERE id = ?")
        .get(bio.id) as { qualitative_expected: string | null } | undefined;
      const rangeWithQual = range
        ? { ...range, qualitative_expected: bioFull?.qualitative_expected ?? null }
        : null;
      let status: string | null = null;
      if (rangeWithQual) {
        status = computeStatus(
          normalizedValue,
          rangeWithQual,
          r.qualitativeResult ?? null,
          r.valueOperator ?? null
        );
      } else if (r.qualitativeResult && bioFull?.qualitative_expected) {
        // Qualitative biomarker with no reference_range row — compare directly
        status = r.qualitativeResult.trim().toLowerCase() === bioFull.qualitative_expected.trim().toLowerCase()
          ? "optimal" : "atrisk";
      }

      // Insert result with provenance columns (lab's own range/flag + qualitative data)
      db.prepare(`INSERT INTO test_results
        (id, report_id, biomarker_id, value, status, cycle_phase, lab_ref_text, lab_flag, lab_unit, value_operator, qualitative_result)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uuid(), payload.reportId, bio.id, normalizedValue, status, phase,
          r.referenceText ?? null, r.labFlag ?? null, finalLabUnit,
          r.valueOperator ?? null, r.qualitativeResult ?? null);
    }
  });

  saveResult();

  // Auto-recompute derived biomarkers (WHtR, WHR) whenever new measurements are saved
  recomputeAllDerived();

  // New lab readings may change biomarker-gated supplement doses. Unfiltered refresh is
  // self-limiting: only supplements whose context_hash changed regenerate their narrative.
  try { refreshDosageAlerts(); } catch (err) { console.error("[reports] refreshDosageAlerts", err); }

  // Save per-fibroid scan_findings if provided
  if (payload.scanFindings?.length) {
    const db2 = getDb();
    db2.prepare("DELETE FROM scan_findings WHERE report_id = ?").run(payload.reportId);
    for (const sf of payload.scanFindings) {
      createScanFinding({
        report_id: payload.reportId,
        scan_date: payload.reportDate,
        finding_type: sf.finding_type ?? undefined,
        finding_num: sf.finding_num,
        dim_x: sf.dim_x ?? undefined,
        dim_y: sf.dim_y ?? undefined,
        dim_z: sf.dim_z ?? undefined,
        mean_mm: sf.mean_mm ?? undefined,
        volume_cm3: sf.volume_cm3 ?? undefined,
        location: sf.location ?? undefined,
        subtype: sf.subtype ?? undefined,
        figo_class: sf.figo_class ?? undefined,
        notes: sf.notes ?? undefined,
        organ: sf.organ ?? undefined,
        finding_category: sf.finding_category ?? undefined,
        side: sf.side ?? undefined,
        grading_system: sf.grading_system ?? undefined,
        grade: sf.grade ?? undefined,
      });
    }
  }

  // Fire-and-forget: enrich new biomarkers with Claude Haiku metadata
  for (const item of enrichQueue) {
    enrichNewBiomarker(item.biomarkerId, item.rawName, item.unit).catch(err =>
      console.error("[reports] enrichment failed for", item.rawName, err)
    );
  }

  // Fire-and-forget: generate AI insights in the background after save.
  // Does not block the save response; failures are logged but not surfaced to the upload flow.
  generateReportInsights(payload.reportId)
    .then(r => {
      if (!r.ok) console.warn(`[reports] insights gen failed at ${r.stage}: ${r.reason}`);
    })
    .catch(err => console.error("[reports] insights generation threw:", err))
    // Tier-2 exploratory discovery baseline after insights (Workstream G).
    .finally(() => fireDiscovery());

  return NextResponse.json({ ok: true });
}
