import type { ExtractionResponse, ExtractedResult } from "./ollama";
import { parseDirectionalRange } from "./parseRefText";

// ── Section → category ────────────────────────────────────────────────────────
const SECTION_MAP: [RegExp, string][] = [
  [/haematology|complete blood|cbc/i,          "Blood / CBC"],
  [/differential/i,                             "Blood / CBC"],
  [/inflammat/i,                                "Inflammation"],
  [/cardiac/i,                                  "Heart Health"],
  [/diabetic|hba1c/i,                           "Metabolic"],
  [/lipid|cholesterol/i,                        "Heart Health"],
  [/special lipid/i,                            "Heart Health"],
  [/renal|kidney/i,                             "Kidney"],
  [/urine biochem|urinalysis|urine micro/i,     "Kidney"],
  [/bone|joint/i,                               "Kidney"],
  [/iron stud/i,                                "Vitamins & Minerals"],
  [/mineral/i,                                  "Vitamins & Minerals"],
  [/vitamin/i,                                  "Vitamins & Minerals"],
  [/liver|hepat/i,                              "Liver"],
  [/thyroid/i,                                  "Hormones"],
  [/hormone|reproductive|female/i,              "Hormones"],
];

function mapCategory(h: string): string {
  for (const [re, cat] of SECTION_MAP) if (re.test(h)) return cat;
  return "General";
}

// ── Unit splitting ────────────────────────────────────────────────────────────
// When two units are merged with conventional unit first (e.g. "mg/dLmmol/L",
// "ng/dLpmol/L", "g/dLg/L"), strip the conventional prefix and return the SI unit.
// SI-first merged units like "mmol/Lmg/dL" are filtered out in prefilter() before
// they ever reach this function.
const CONVENTIONAL_PREFIXES = [
  /^mg\/dL/i, /^g\/dL/i, /^ng\/dL/i, /^μg\/dL/i, /^µg\/dL/i,
  /^pg\/mL/i, /^ng\/mL/i,
];

function pickPreferredUnit(raw: string): string {
  // Conventional-first merged unit (e.g. "mg/dLmmol/L") → return SI remainder
  for (const p of CONVENTIONAL_PREFIXES) {
    const m = raw.match(new RegExp(p.source + "(.+)", p.flags));
    if (m) return m[1].trim();
  }
  // Strip trailing % appended to volume units ("x 10^9/L%" → "x 10^9/L")
  return raw.replace(/\/L%$/, "/L").trim();
}

// ── Line classification ───────────────────────────────────────────────────────
type Kind = "header" | "range" | "value" | "name" | "unit" | "qualitative" | "skip";

const UNIT_RE = /^(g\/dL|mmol\/L|mg\/dL|x\s*10|%$|mIU\/L|pmol\/L|nmol\/L|[μµ]mol\/L|IU\/L|ng\/mL|ng\/dL|mg\/L|[μµg]g\/L|mm\/hr|U\/L|U\/mL|fL$|pg$|g\/L|mU\/L|cells\/|mL\/min|IU\/mL|kU\/L)/;

function classify(t: string): Kind {
  if (!t) return "skip";
  if (/^\d{6,}$/.test(t)) return "skip";          // report IDs
  if (/^Report #$/.test(t)) return "skip";
  if (/^RESULTREF|^PCT$|^ABS$|^Result Indicator Legend/i.test(t)) return "skip";
  if (/^(Ideal:|Optimal:|Deficient:|Insufficient:|Sufficient:|Therapeutic|Screening|Comment:|eGFR is|cannot be calc|Methodology|Test results obtained|interchangeably|abnormal muscle|below the limit)/i.test(t)) return "skip";
  if (/^(desirable|borderline|very high|low risk|average risk|interpretative range|low probability|high probability|summary of|proceed to)/i.test(t)) return "skip";
  // Sub-panel headers like "Differential Count :" — end with colon
  if (/\s:\s*$/.test(t)) return "skip";

  // Merged unit strings like "mg/dLμmol/L" or "mmol/Lmg/dL"
  if (/[a-zA-Z]\/[a-zA-Z%].*[a-zA-Z]\/[a-zA-Z%]/.test(t)) return "unit";

  // Section headers: all-uppercase words (≥5 chars), no digits, no slash
  // Length > 4 prevents 4-letter test abbreviations (MCHC, TIBC) from being misclassified
  if (/^[A-Z][A-Z\s&()]+$/.test(t) && t.length > 4 && !/\d/.test(t) &&
      !/^NRIC|^MRN|^LAB ID/i.test(t)) return "header";

  // Reference range(s): "(12.0 - 16.0)" or "(49-90)(0.554-1.018)"
  if (/^\([\d.\s\-–≥≤<>]+\)(\s*\([\d.\s\-–≥≤<>]+\))?$/.test(t)) return "range";

  // Numeric value — optional H/L flag, optional comparison sign, number, optional %
  // Also matches bare <value or >value measurements (e.g. "<0.40", "<5")
  if (/^[HL]?\s*[<>≥≤]?\s*\d[\d.]*\s*%?$/.test(t)) return "value";

  // Qualitative result values — return "qualitative" so they can be paired with the
  // preceding biomarker name (e.g. Nitrite → "Negative", Urine Clarity → "Clear").
  // These are standalone tokens, not test names (which contain multiple words or digits).
  if (/^(Negative|Positive|Nil|Trace|None|Absent|Present|Normal|Abnormal|Reactive|Non[-\s]?Reactive|Detected|Not\s+Detected)\s*$/i.test(t)) return "qualitative";
  // Dipstick semi-quantitative codes: +, ++, +++, 1+, 2+, 3+, 4+, (+)
  if (/^\+{1,4}$/.test(t) || /^[1-4]\+$/.test(t) || /^\(\+\)$/.test(t)) return "qualitative";
  // Urine colour / appearance values — also qualitative results
  if (/^(Yellow|Straw|Amber|Orange|Pink|Red|Brown|Cloudy|Clear|Turbid|Hazy|Pale\s+Yellow|Dark\s+Yellow|Slightly\s+Turbid|Slightly\s+Hazy)\s*$/i.test(t)) return "qualitative";
  // Amorphous crystalline deposits (e.g. "Amorphous phosphate 3+") — qualitative
  if (/^Amorphous\s+/i.test(t)) return "qualitative";
  // Parenthetical qualitative reference values: "(Negative)", "(Nil)" — these are ref ranges, skip
  if (/^\((Negative|Nil|Trace|None|Absent|Positive)\)/i.test(t)) return "skip";

  // Unit line
  if (UNIT_RE.test(t)) return "unit";

  // Test name: starts with a letter
  if (/^[A-Za-z(]/.test(t) && t.length > 1) return "name";

  return "skip";
}

// ── Differential percentage mapping ──────────────────────────────────────────
// Map absolute cell count names to their percentage equivalents
const DIFFERENTIAL_PCT_MAP: Record<string, string> = {
  "Neutrophils": "Neutrophils %",
  "Lymphocytes": "Lymphocytes %",
  "Monocytes": "Monocytes %",
  "Eosinophils": "Eosinophils %",
  "Basophils": "Basophils %",
};

function isDifferentialName(name: string): boolean {
  return Object.keys(DIFFERENTIAL_PCT_MAP).some(k => k.toLowerCase() === name.toLowerCase());
}

// ── Name cleaning ────────────────────────────────────────────────────────────
// Strip uppercase parentheticals like (PCV), (eGFR), (CKD-EPI) from names,
// and strip trailing " %" unit suffixes that appear embedded in some name lines.
function cleanName(s: string): string {
  return s
    .replace(/\s*\((?![a-z])[^)]*\)/g, "")  // strip (UPPERCASE) parentheticals, keep (lowercase)
    .replace(/\s+%$/, "")                     // strip trailing " %" unit suffix
    .trim();
}

// ── Range & value helpers ─────────────────────────────────────────────────────
// `directional` flags ranges produced from a single bound (e.g. "< 10") so that
// callers can distinguish "no explicit lower bound" from "lower bound is genuinely 0".
// `min: 0` is still stored so infer() comparisons remain correct.
function parseRanges(s: string): { min: number; max: number; minInclusive?: boolean; maxInclusive?: boolean; directional?: boolean }[] {
  const out: { min: number; max: number; minInclusive?: boolean; maxInclusive?: boolean; directional?: boolean }[] = [];
  // Standard two-sided ranges: (3.8 - 5.5) or (3.8–5.5)
  const re = /\(([\d.]+)\s*[-–]\s*([\d.]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) out.push({ min: +m[1], max: +m[2] });
  // Directional ranges: (<20), (≤29), (>40), (≥30)
  const dr = /\(([<>≤≥]\s*[\d.]+)\)/g;
  let dm: RegExpExecArray | null;
  while ((dm = dr.exec(s)) !== null) {
    const parsed = parseDirectionalRange(dm[1]);
    if (parsed) {
      if (parsed.side === "max") {
        out.push({ min: 0, max: parsed.bound, maxInclusive: parsed.inclusive, directional: true });
      } else {
        out.push({ min: parsed.bound, max: Infinity, minInclusive: parsed.inclusive, directional: true });
      }
    }
  }
  return out;
}

// Returns true when the extracted value is just the lab echoing the reference-range
// bound in the result column (a below-detection placeholder), rather than reporting
// a genuine detection-limit measurement distinct from the reference.
// Example: ref "(< 10)", result "< 10" → echoed; ref "(< 10)", result "< 20" → NOT echoed.
function echoedRefBound(
  op: string | null,
  num: number,
  range: { min: number; max: number } | null
): boolean {
  if (!op || !range) return false;
  if ((op === "<" || op === "≤") && num === range.max) return true;
  if ((op === ">" || op === "≥") && num === range.min) return true;
  return false;
}

// Returns the parsed value, optional operator, inline unit, and H/L status flag.
function parseVal(s: string): { num: number; inlineUnit: string; status: "low"|"normal"|"high"|null; operator: string | null } | null {
  let t = s.trim();
  let status: "low"|"normal"|"high"|null = null;
  let inlineUnit = "";
  let operator: string | null = null;
  if (/^H\s/.test(t)) { status = "high"; t = t.slice(2).trim(); }
  else if (/^L\s/.test(t)) { status = "low"; t = t.slice(2).trim(); }
  // Capture comparison operator before stripping (e.g. "<3", ">0.1", "≤20")
  const opMatch = t.match(/^([<>≥≤])\s*/);
  if (opMatch) { operator = opMatch[1]; t = t.slice(opMatch[0].length); }
  if (t.endsWith("%")) { inlineUnit = "%"; t = t.slice(0, -1); }
  const n = parseFloat(t);
  return (isNaN(n) || n < 0) ? null : { num: n, inlineUnit, status, operator };
}

function infer(v: number, r: { min: number; max: number; minInclusive?: boolean; maxInclusive?: boolean } | null): "low"|"normal"|"high"|null {
  if (!r) return null;
  const tooLow  = (r.minInclusive ?? true) ? v < r.min  : v <= r.min;
  const tooHigh = (r.maxInclusive ?? true) ? v > r.max  : v >= r.max;
  return tooLow ? "low" : tooHigh ? "high" : "normal";
}

// ── Pre-filter: remove lines that will only confuse the parser ────────────────
// Also expands merged value+unit lines like "5.7mmol/L" → ["5.7", "mmol/L"]
const MERGED_VALUE_UNIT_RE = /^(\d[\d.]*)([μµ]?mol\/L|mmol\/L|mg\/L|mg\/dL|ng\/mL|pmol\/L|nmol\/L|g\/L|g\/dL|IU\/L|IU\/mL|U\/mL|mIU\/L|kU\/L|ng\/dL|mL\/min.*)/i;
// Eurofins bilingual reports emit value+unit on one line with an H/L flag prefix:
// "H >90.0 mg/dL" → split into ["H >90.0", "mg/dL"] so the value is classified correctly.
const UNIT_ALTS = "[μµ]?mol\\/L|mmol\\/L|mg\\/L|mg\\/dL|ng\\/mL|pmol\\/L|nmol\\/L|g\\/L|g\\/dL|IU\\/L|IU\\/mL|U\\/mL|mIU\\/L|kU\\/L|ng\\/dL|mL\\/min[^\\n]*";
const HL_MERGED_RE = new RegExp(`^([HL]\\s*[<>≥≤]?\\s*\\d[\\d.]*)\\s+(${UNIT_ALTS})`, "i");

function prefilter(lines: string[]): string[] {
  const out: string[] = [];
  for (const t of lines) {
    if (!t) continue;
    // Lines containing CJK characters (Chinese translations like "C 反应蛋白")
    if (/[一-鿿（）]/.test(t)) continue;
    // Eurofins repeated headers
    if (/^(eurofins|company registration|international business park|the synergy|tel:.*fax:|laboratory\s*$|^report\s*$|scan for|explanatory notes)/i.test(t)) continue;
    // Patient/clinic block
    if (/^(mito\d*area|mito health|ayer rajah|singapore \d{6}|dr ryan ware|nric\/fin|mrn\/ref|lab id\d|date received:|report #$|date reported:|test ordered)/i.test(t)) continue;
    // NRICs
    if (/^[sftg]\d{7}[a-z]$/i.test(t)) continue;
    // Lone report number
    if (/^\d{6,}$/.test(t)) continue;
    if (t === ":") continue;
    // Page footers
    if (/^(print date|page \d+ of \d+|this is a computer|this document contains|results should be interpreted|dr\.\s+\w|mbbs,|medical director$|final$)/i.test(t)) continue;
    // Interpretive tables (Eurofins lipid risk tables, eGFR tables, etc.)
    if (/^(desirable|borderline|very high|low risk|average risk|proceed to|high probability|low probability|summary of|interpretative range|therapeutic ranges|screening ranges|optimal|suboptimal|low |high )/i.test(t)) continue;
    // SI-first dual-unit column headers (e.g. "mmol/Lmg/dL") — these are section dividers, not test units
    // Conventional-first ("mg/dLmmol/L") ARE actual unit lines — keep them for pickPreferredUnit
    if (/^mmol\/l.*mg\/dl/i.test(t)) continue;
    // Editorial comments
    if (/^(comment:|eGFR is determined|cystatin c-based|urine microalbumin creatinine|cannot be calculated|methodology|test results obtained|interchangeably|abnormal muscle|below the limit|clinical features)/i.test(t)) continue;

    // Expand merged value+unit lines: "5.7mmol/L" → ["5.7", "mmol/L"]
    const mv = MERGED_VALUE_UNIT_RE.exec(t);
    if (mv) {
      out.push(mv[1]);
      out.push(mv[2]);
      continue;
    }

    // Expand H/L-flagged value+unit merged lines: "H >90.0 mg/dL" → ["H >90.0", "mg/dL"]
    const hlm = HL_MERGED_RE.exec(t);
    if (hlm) {
      out.push(hlm[1]);
      out.push(hlm[2]);
      continue;
    }

    out.push(t);
  }
  return out;
}

// ── Urine-context name normalisation ─────────────────────────────────────────
// When the parser is in the "Kidney" (urine) category, several test names are
// ambiguous — "Bilirubin" could be serum or urine bilirubin; "Leukocytes" could
// be a blood differential or leucocyte esterase; etc.  This map renames them to
// their canonical urine-specific form so the alias / exact-match lookup in the
// reports API resolves to the correct biomarker (ubili, uleu, uerythro, uglu,
// uketo, uprot) instead of the blood variants (bili, wbc, rbc, glu, …).
const URINE_QUALITATIVE_NAME_MAP: Record<string, string> = {
  "Bilirubin":    "Urine Bilirubin",
  "Leukocytes":   "Leucocyte Esterase",
  "Leucocytes":   "Leucocyte Esterase",
  "Erythrocytes": "Urine Erythrocytes",
  "Glucose":      "Urine Glucose",
  "Ketones":      "Urine Ketones",
  "Ketone":       "Urine Ketones",
  "Protein":      "Urine Protein",
};

function resolveUrineName(name: string, cat: string): string {
  if (cat !== "Kidney") return name;
  return URINE_QUALITATIVE_NAME_MAP[name] ?? name;
}

// ── Soft-scan rescue ──────────────────────────────────────────────────────────
// When a biomarker name was found but no value matched the standard patterns,
// scan forward for the first line containing a plausible number.
// Returns a parsed value object or null if nothing plausible was found.
function softScan(
  lines: string[], start: number, end: number
): { num: number; unit: string; status: "low"|"normal"|"high"|null; operator: string|null } | null {
  for (let j = start; j < Math.min(end, lines.length); j++) {
    const t = lines[j];
    // Try number extraction FIRST — a misclassified value line (e.g. "H 90.0 (approx)")
    // would contain a number even though classify() returns "name".
    const m = t.match(/^([HL])?\s*([<>≥≤])?\s*(\d[\d.]*)\s*(.*)$/i);
    if (m) {
      const num = parseFloat(m[3]);
      if (!isNaN(num) && num >= 0) {
        const status: "low"|"normal"|"high"|null = m[1]?.toUpperCase() === "H" ? "high"
                                                  : m[1]?.toUpperCase() === "L" ? "low" : null;
        const operator = m[2] || null;
        const trailing = (m[4] ?? "").trim();
        // Use trailing text as unit if it looks like one; else check the very next line
        const unit = UNIT_RE.test(trailing) ? trailing
                     : (j + 1 < lines.length && classify(lines[j + 1]) === "unit" ? lines[j + 1] : "");
        return { num, unit, status, operator };
      }
    }
    // No number on this line — stop if it's the start of the next test or a section header
    const k = classify(t);
    if (k === "name" || k === "header") break;
  }
  return null;
}

// ── Main parser ───────────────────────────────────────────────────────────────
export function parseLabReport(raw: string): ExtractionResponse {
  // Date from raw text (before any filtering strips it)
  let reportDate: string | null = null;
  const dm = raw.match(/Date Reported:\s*(\d{2})-([A-Za-z]{3})-(\d{4})/);
  if (dm) {
    const MON: Record<string,string> = { Jan:"01",Feb:"02",Mar:"03",Apr:"04",May:"05",Jun:"06",
                                          Jul:"07",Aug:"08",Sep:"09",Oct:"10",Nov:"11",Dec:"12" };
    reportDate = `${dm[3]}-${MON[dm[2]] ?? "01"}-${dm[1]}`;
  }

  // Lab name
  let labName: string | null = null;
  if (/eurofins/i.test(raw)) labName = "Eurofins";
  else {
    const lm = raw.match(/(Quest|LabCorp|Sonic|Pathology Australia|MitoHealth|MITO HEALTH)/i);
    if (lm) labName = lm[1];
  }

  const rawLines = raw.split("\n").map(l => l.trim());
  const lines = prefilter(rawLines);

  const results: ExtractedResult[] = [];
  let category = "General";
  let i = 0;
  // Tracks the most-recently *skipped* qualitative line so we can detect the
  // Eurofins inverted format where the value appears BEFORE the test name:
  //   " Negative\n(Negative)\nNitrite\n亚硝酸盐"
  // After CJK + skip-list filtering this becomes [qualitative, name, …].
  // When the main loop skips a qualitative line it stores it here; any pattern
  // that consumes a non-qualitative line clears it.
  let lastSkippedQual: string | null = null;

  while (i < lines.length) {
    const line = lines[i];
    const k = classify(line);

    if (k === "skip")       { lastSkippedQual = null; i++; continue; }
    if (k === "qualitative"){ lastSkippedQual = line;  i++; continue; }

    // Section header
    if (k === "header") {
      const mapped = mapCategory(line);
      if (mapped !== "General") category = mapped;
      lastSkippedQual = null; i++; continue;
    }

    // ── Pattern A: (range) → Name → value(s) → unit ──────────────────────────
    if (k === "range" && i + 1 < lines.length && classify(lines[i + 1]) === "name") {
      const ranges = parseRanges(line);
      const nameLine = lines[i + 1];
      const values: ReturnType<typeof parseVal>[] = [];
      let unit = "";
      let j = i + 2;

      while (j < lines.length && j < i + 8) {
        const kj = classify(lines[j]);
        if (kj === "value") {
          const p = parseVal(lines[j]); if (p) values.push(p);
        } else if (kj === "unit") {
          if (!unit) unit = pickPreferredUnit(lines[j]);
        } else break;   // range/name/header all signal end of this test
        j++;
      }

      if (values.length > 0) {
        // Pattern A format: SI value is always first (conventional follows after CJK line)
        const v = values[0]!;
        const range = ranges[0] ?? null;
        // Strip the operator when the lab is just echoing the reference bound in the
        // result column as a below-detection placeholder (e.g. ref "(< 10)", result "< 10").
        // Keep the operator only when the detection limit differs from the ref bound
        // (e.g. Rheumatoid Factor: ref "(< 10)" but result "< 20").
        const effectiveOp = echoedRefBound(v.operator, v.num, range) ? null : v.operator;
        results.push({
          category,
          biomarkerName: cleanName(nameLine),
          value: v.num,
          unit,
          referenceMin: range?.directional ? null : (range?.min ?? null),
          referenceMax: range?.max ?? null,
          referenceText: null,
          status: v.status ?? infer(v.num, range),
          valueOperator: effectiveOp ?? null,
        });
      } else {
        // Rescue: the name was found but no standard-format value followed.
        // Scan forward from j for any plausible number — keep the known name + range.
        const rescued = softScan(lines, j, j + 6);
        if (rescued) {
          const range = ranges[0] ?? null;
          const rescuedOp = echoedRefBound(rescued.operator, rescued.num, range) ? null : rescued.operator;
          results.push({
            category,
            biomarkerName: cleanName(nameLine),
            value: rescued.num,
            unit: rescued.unit,
            referenceMin: range?.directional ? null : (range?.min ?? null),
            referenceMax: range?.max ?? null,
            referenceText: null,
            status: rescued.status ?? infer(rescued.num, range),
            valueOperator: rescuedOp ?? null,
            needsReview: true,
          });
        }
      }
      lastSkippedQual = null; i = j; continue;
    }

    // ── Pattern B: value → Name → (range) → unit ─────────────────────────────
    if (k === "value" && i + 1 < lines.length && classify(lines[i + 1]) === "name") {
      const pv = parseVal(line);
      if (!pv) { lastSkippedQual = null; i++; continue; }
      const nameLine = lines[i + 1];
      let refMin: number | null = null, refMax: number | null = null, unit = "", j = i + 2;
      const secondaryValues: Array<{ num: number; inlineUnit: string; status: "low"|"normal"|"high"|null }> = [];

      while (j < lines.length && j < i + 8) {
        const kj = classify(lines[j]);
        if (kj === "range") {
          const rs = parseRanges(lines[j]);
          if (rs.length && refMin === null) {
            // For directional ranges (< X) there is no explicit lower bound — use null.
            refMin = rs[0].directional ? null : rs[0].min;
            refMax = rs[0].max;
          }
        } else if (kj === "unit" && !unit) {
          unit = pickPreferredUnit(lines[j]);
        } else if (kj === "value") {
          if (unit) break;   // unit already found → this is the next test's value
          // else: secondary value (e.g. differential % after ABS) — collect it
          const sv = parseVal(lines[j]); if (sv) secondaryValues.push(sv);
        } else if (kj === "name" || kj === "header") {
          break;
        }
        j++;
      }

      if (unit || refMin !== null) {
        const range = refMin !== null ? { min: refMin, max: refMax! } : null;
        const cleanedName = cleanName(nameLine);
        results.push({
          category,
          biomarkerName: cleanedName,
          value: pv.num,
          unit,
          referenceMin: refMin,
          referenceMax: refMax,
          referenceText: null,
          status: pv.status ?? infer(pv.num, range),
          valueOperator: pv.operator ?? null,
        });

        // If this is a differential cell count and we collected secondary % values, extract them too
        if (isDifferentialName(cleanedName) && secondaryValues.length > 0) {
          const pctName = DIFFERENTIAL_PCT_MAP[cleanedName];
          if (pctName) {
            const sv = secondaryValues[0]!;
            // Percentage ranges for differential counts (for Blood Health category)
            let pctRefMin: number | null = null, pctRefMax: number | null = null;
            // Use standard reference ranges for each differential (these are common ranges)
            const PCT_RANGES: Record<string, { min: number; max: number }> = {
              "Neutrophils %": { min: 45, max: 75 },
              "Lymphocytes %": { min: 20, max: 45 },
              "Monocytes %": { min: 2, max: 10 },
              "Eosinophils %": { min: 1, max: 6 },
              "Basophils %": { min: 0, max: 1 },
            };
            const pctRange = PCT_RANGES[pctName];
            if (pctRange) {
              pctRefMin = pctRange.min;
              pctRefMax = pctRange.max;
            }
            results.push({
              category,
              biomarkerName: pctName,
              value: sv.num,
              unit: "%",
              referenceMin: pctRefMin,
              referenceMax: pctRefMax,
              referenceText: null,
              status: sv.status ?? infer(sv.num, pctRange || null),
            });
          }
        }
      }
      lastSkippedQual = null; i = j; continue;
    }

    // ── Pattern D/E: qualitative ↔ Name pairing (standard and inverted formats)
    //
    // Standard format  (name → qualitative):
    //   "Nitrite\nNegative"  → biomarkerName="Nitrite", qualitativeResult="Negative"
    //   Advance by 2 — consume both the name and the qualitative line.
    //
    // Inverted format  (qualitative → name, used by Eurofins bilingual reports):
    //   " Negative\n(Negative)\nNitrite\n亚硝酸盐"
    //   After CJK/skip-list filtering: [qualitative:"Negative", name:"Nitrite", …]
    //   The main loop skips the qualitative line and stores it in lastSkippedQual.
    //   When we land on the name, lastSkippedQual is set — use it as the value.
    //   Advance by 1 — the qualitative line was already consumed by the skip branch.
    //
    // This correctly handles the case where a name sits between two qualitative
    // lines (e.g. "Yellow / Urine Colour / Cloudy"): lastSkippedQual="Yellow"
    // takes priority (the correct preceding value), and we advance by 1 so the
    // following "Cloudy" line stays in the stream for the next name.
    const nextIsQual = i + 1 < lines.length && classify(lines[i + 1]) === "qualitative";
    if (k === "name" && (lastSkippedQual !== null || nextIsQual)) {
      const useInverted = lastSkippedQual !== null;
      const qualitativeValue = useInverted ? lastSkippedQual : lines[i + 1];
      results.push({
        category,
        biomarkerName: resolveUrineName(cleanName(line), category),
        value: 0,             // sentinel — never displayed; qualitativeResult takes precedence
        unit: "",
        referenceMin: null,
        referenceMax: null,
        referenceText: null,
        status: null,         // determined at save time via computeStatus(qualitative_expected)
        qualitativeResult: qualitativeValue,
        valueOperator: null,
      });
      lastSkippedQual = null;
      i += useInverted ? 1 : 2; continue;
    }

    // ── Pattern C: Name → value(s) → unit(s) ─────────────────────────────────
    // Lipids and some other markers where the name appears before values
    if (k === "name" && i + 1 < lines.length && classify(lines[i + 1]) === "value") {
      const nameLine = line;
      const inlineRanges = parseRanges(nameLine);
      const inlineRange = inlineRanges[0] ?? null;
      const values: ReturnType<typeof parseVal>[] = [];
      const units: string[] = [];
      let j = i + 1;

      while (j < lines.length && j < i + 8) {
        const kj = classify(lines[j]);
        if (kj === "value") {
          const p = parseVal(lines[j]); if (p) values.push(p);
        } else if (kj === "unit") {
          units.push(lines[j]);
        } else if (kj === "range") {
          // ignore (inline range from name line, or no range for lipids)
        } else break;
        j++;
      }

      if (values.length > 0) {
        // Determine which value to use:
        // - Lipid format: separate unit lines ["mg/dL", "mmol/L"] → conventional first, SI last → use LAST value
        // - Other dual-unit tests: merged unit line "ng/dLpmol/L" → SI first → use FIRST value
        const rawUnitCandidate = units.length > 0 ? units[units.length - 1] : "";
        const preferredUnit = pickPreferredUnit(rawUnitCandidate);
        // A merged unit means pickPreferredUnit stripped a conventional prefix → SI value is first
        const isMergedConventionalFirst = units.length === 1 && preferredUnit !== rawUnitCandidate && preferredUnit.length > 0;
        const chosenV = isMergedConventionalFirst ? values[0]! : values[values.length - 1]!;
        const v = chosenV;
        // Use last explicit unit, or fall back to inline unit detected in the value string
        const rawUnit = units.length > 0 ? rawUnitCandidate : (v.inlineUnit || "");
        const unit = isMergedConventionalFirst ? preferredUnit : pickPreferredUnit(rawUnit);
        const status = v.status ?? infer(v.num, inlineRange);
        results.push({
          category,
          biomarkerName: cleanName(nameLine),
          value: v.num,
          unit,
          referenceMin: inlineRange?.directional ? null : (inlineRange?.min ?? null),
          referenceMax: inlineRange?.max ?? null,
          referenceText: null,
          status,
          valueOperator: v.operator ?? null,
        });
        lastSkippedQual = null; i = j; continue;
      }
    }

    lastSkippedQual = null;
    i++;
  }

  // Disambiguate duplicate biomarker names (e.g. two "eGFR" rows: creatinine-based
  // and cystatin-C-based both parsed as "eGFR" — rename the second occurrence)
  const nameCounts: Record<string, number> = {};
  const SECOND_EGFR_LABEL = "eGFR (Cystatin C)";
  for (const r of results) {
    nameCounts[r.biomarkerName] = (nameCounts[r.biomarkerName] ?? 0) + 1;
  }
  const seenDupes: Record<string, number> = {};
  for (const r of results) {
    if (nameCounts[r.biomarkerName] > 1) {
      seenDupes[r.biomarkerName] = (seenDupes[r.biomarkerName] ?? 0) + 1;
      if (seenDupes[r.biomarkerName] > 1) {
        // Second+ occurrence: append a disambiguator
        if (r.biomarkerName === "eGFR") r.biomarkerName = SECOND_EGFR_LABEL;
        else r.biomarkerName = `${r.biomarkerName} (2)`;
      }
    }
  }

  return { reportDate, labName, results };
}
