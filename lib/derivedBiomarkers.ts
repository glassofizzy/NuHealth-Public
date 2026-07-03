import { v4 as uuid } from "uuid";
import { getDb, resolveRanges, computeStatus, getUserProfile } from "./db";

interface DerivedSpec {
  outputId: string;        // short biomarker ID ("whtr", "whr")
  inputNames: string[];    // biomarker names to look up case-insensitively
  compute: (vals: Map<string, number>) => number | null;
}

const DERIVED_SPECS: DerivedSpec[] = [
  {
    outputId: "whtr",
    inputNames: ["Waist Circumference", "Height"],
    compute: (v) => {
      const w = v.get("Waist Circumference"), h = v.get("Height");
      return w != null && h != null && h > 0 ? w / h : null;
    },
  },
  {
    outputId: "whr",
    inputNames: ["Waist Circumference", "Hip Circumference"],
    compute: (v) => {
      const w = v.get("Waist Circumference"), hip = v.get("Hip Circumference");
      return w != null && hip != null && hip > 0 ? w / hip : null;
    },
  },
  {
    // ADAG study formula: eAG (mmol/L) = 1.59 × HbA1c(%) − 2.59
    // (equivalently 28.7 × HbA1c − 46.7 in mg/dL). eag is stored in mmol/L.
    outputId: "eag",
    inputNames: ["HbA1c"],
    compute: (v) => {
      const a1c = v.get("HbA1c");
      return a1c != null ? 1.59 * a1c - 2.59 : null;
    },
  },
];

const DERIVED_REPORT_ID = "__derived__";

/** Biomarker IDs whose values are auto-computed from other markers (not lab-measured). */
export const DERIVED_OUTPUT_IDS: readonly string[] = DERIVED_SPECS.map(s => s.outputId);

function getLatestValueByName(
  db: ReturnType<typeof getDb>,
  name: string
): number | null {
  const row = db.prepare(`
    SELECT tr.value FROM test_results tr
    JOIN biomarkers b ON tr.biomarker_id = b.id
    WHERE LOWER(b.name) = LOWER(?) AND tr.report_id != ?
    ORDER BY tr.created_at DESC LIMIT 1
  `).get(name, DERIVED_REPORT_ID) as { value: number } | undefined;
  return row?.value ?? null;
}

/**
 * Recomputes all derived biomarkers (WHtR, WHR) from the latest stored input values.
 * Silently skips any spec whose inputs are not all present.
 * Called after every report save and on-demand via POST /api/derived/recalculate.
 */
export function recomputeAllDerived(): void {
  const db = getDb();

  const profile = getUserProfile();
  const sex = profile?.sex ?? null;
  const age = profile?.birth_year
    ? new Date().getFullYear() - profile.birth_year
    : null;

  for (const spec of DERIVED_SPECS) {
    const inputs = new Map<string, number>();
    for (const name of spec.inputNames) {
      const val = getLatestValueByName(db, name);
      if (val != null) inputs.set(name, val);
    }
    if (inputs.size < spec.inputNames.length) continue;

    const computed = spec.compute(inputs);
    if (computed == null) continue;

    const range = resolveRanges(spec.outputId, null, null, sex, age);
    const status = range ? computeStatus(computed, range) : "borderline";
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);

    db.transaction(() => {
      db.prepare("UPDATE lab_reports SET report_date = ? WHERE id = ?")
        .run(now.slice(0, 10), DERIVED_REPORT_ID);
      db.prepare(
        "DELETE FROM test_results WHERE report_id = ? AND biomarker_id = ?"
      ).run(DERIVED_REPORT_ID, spec.outputId);
      db.prepare(`
        INSERT INTO test_results
          (id, report_id, biomarker_id, value, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(uuid(), DERIVED_REPORT_ID, spec.outputId, computed, status, now);
    })();

    console.log(`[derived] ${spec.outputId} = ${computed.toFixed(3)} (${status})`);
  }
}
