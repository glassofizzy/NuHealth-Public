import { v4 as uuid } from "uuid";
import { getDb, resolveRanges, computeStatus, getUserProfile } from "./db";

interface DerivedInput {
  key: string;        // key the compute fn reads
  aliases: string[];  // biomarker id / alias / name candidates, most specific first
}

interface DerivedSpec {
  output: string[];   // biomarker id / alias / name candidates for the output row
  inputs: DerivedInput[];
  compute: (vals: Map<string, number>) => number | null;
}

const DERIVED_SPECS: DerivedSpec[] = [
  {
    output: ["whtr", "waist-to-height ratio"],
    inputs: [
      { key: "waist", aliases: ["Waist Circumference"] },
      { key: "height", aliases: ["height", "Height"] },
    ],
    compute: (v) => {
      const w = v.get("waist"), h = v.get("height");
      return w != null && h != null && h > 0 ? w / h : null;
    },
  },
  {
    output: ["whr", "waist-to-hip ratio"],
    inputs: [
      { key: "waist", aliases: ["Waist Circumference"] },
      { key: "hip", aliases: ["Hip Circumference"] },
    ],
    compute: (v) => {
      const w = v.get("waist"), hip = v.get("hip");
      return w != null && hip != null && hip > 0 ? w / hip : null;
    },
  },
  {
    // BMI = kg / m². Height is stored in cm, so divide by 100 first.
    output: ["bmi", "body mass index"],
    inputs: [
      { key: "weight", aliases: ["weight", "Body Weight"] },
      { key: "height", aliases: ["height", "Height"] },
    ],
    compute: (v) => {
      const kg = v.get("weight"), h = v.get("height");
      if (kg == null || h == null || kg <= 0 || h <= 0) return null;
      const metres = h > 3 ? h / 100 : h; // tolerate a height entered in metres
      return kg / (metres * metres);
    },
  },
  {
    // ADAG study formula: eAG (mmol/L) = 1.59 × HbA1c(%) − 2.59
    // (equivalently 28.7 × HbA1c − 46.7 in mg/dL). eag is stored in mmol/L.
    output: ["eag", "est. average glucose"],
    inputs: [{ key: "hba1c", aliases: ["HbA1c"] }],
    compute: (v) => {
      const a1c = v.get("hba1c");
      return a1c != null ? 1.59 * a1c - 2.59 : null;
    },
  },
];

const DERIVED_REPORT_ID = "__derived__";

/**
 * Resolves a biomarker to its real row id. A marker may exist under its seeded
 * short id ("bmi") on a fresh DB, or under a UUID if extraction created it first
 * — so try the id, then the alias table, then the name.
 */
export function resolveBiomarkerId(
  db: ReturnType<typeof getDb>,
  candidates: string[]
): string | null {
  for (const c of candidates) {
    const byId = db.prepare("SELECT id FROM biomarkers WHERE id = ?")
      .get(c) as { id: string } | undefined;
    if (byId) return byId.id;

    const byAlias = db.prepare(`
      SELECT b.id FROM biomarker_aliases a
      JOIN biomarkers b ON b.id = a.biomarker_id
      WHERE LOWER(a.alias) = LOWER(?)
    `).get(c) as { id: string } | undefined;
    if (byAlias) return byAlias.id;

    const byName = db.prepare("SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?)")
      .get(c) as { id: string } | undefined;
    if (byName) return byName.id;
  }
  return null;
}

/**
 * Latest measured value for a biomarker, by report date (matching getLatestResults'
 * semantics) with insertion order as the tiebreak. Derived rows are excluded so a
 * derived marker can never feed another derived marker's input.
 */
function getLatestValueById(
  db: ReturnType<typeof getDb>,
  biomarkerId: string
): number | null {
  const row = db.prepare(`
    SELECT tr.value FROM test_results tr
    JOIN lab_reports r ON r.id = tr.report_id
    WHERE tr.biomarker_id = ? AND tr.report_id != ?
    ORDER BY r.report_date DESC, tr.created_at DESC LIMIT 1
  `).get(biomarkerId, DERIVED_REPORT_ID) as { value: number } | undefined;
  return row?.value ?? null;
}

/** Row ids of the biomarkers whose values are auto-computed rather than measured. */
export function getDerivedOutputIds(): string[] {
  const db = getDb();
  return DERIVED_SPECS
    .map(s => resolveBiomarkerId(db, s.output))
    .filter((id): id is string => id != null);
}

/**
 * Recomputes every derived biomarker (BMI, WHtR, WHR, eAG) from the latest stored
 * input values. Silently skips any spec whose inputs are not all present.
 * Called after a report save, after a single result is added or deleted, and
 * on-demand via POST /api/derived/recalculate.
 */
export function recomputeAllDerived(): void {
  const db = getDb();

  const profile = getUserProfile();
  const sex = profile?.sex ?? null;
  const age = profile?.birth_year
    ? new Date().getFullYear() - profile.birth_year
    : null;

  for (const spec of DERIVED_SPECS) {
    const outputId = resolveBiomarkerId(db, spec.output);
    if (!outputId) continue;

    const inputs = new Map<string, number>();
    for (const input of spec.inputs) {
      const inputId = resolveBiomarkerId(db, input.aliases);
      const val = inputId ? getLatestValueById(db, inputId) : null;
      if (val != null) inputs.set(input.key, val);
    }
    if (inputs.size < spec.inputs.length) continue;

    const computed = spec.compute(inputs);
    if (computed == null) continue;

    const range = resolveRanges(outputId, null, null, sex, age);
    const status = range ? computeStatus(computed, range) : "borderline";
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);

    db.transaction(() => {
      db.prepare("UPDATE lab_reports SET report_date = ? WHERE id = ?")
        .run(now.slice(0, 10), DERIVED_REPORT_ID);
      db.prepare(
        "DELETE FROM test_results WHERE report_id = ? AND biomarker_id = ?"
      ).run(DERIVED_REPORT_ID, outputId);
      db.prepare(`
        INSERT INTO test_results
          (id, report_id, biomarker_id, value, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(uuid(), DERIVED_REPORT_ID, outputId, computed, status, now);
    })();

    console.log(`[derived] ${outputId} = ${computed.toFixed(3)} (${status})`);
  }
}
