import fs from "fs";
import { deduplicateByUnitConversion, canonicalizeUnit } from "./units";
import { parseLabReport } from "./pdfParser";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://localhost:11434";
// Vision model used as local fallback when Gemini Vision is unavailable/unconfigured.
// Override with OLLAMA_MODEL env var (e.g. "moondream2" if you have it pulled — it is
// smaller at 1.7 GB vs llama3.2-vision's 7.8 GB, but requires a separate pull).
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "llama3.2-vision";

// Short prompt for moondream2 (weak model) — keep under 512 tokens.
// Status rule: H flag = "high", L flag = "low", no flag = null. Never infer from ranges.
// Categories are not hardcoded; the app remaps after extraction.
export const EXTRACTION_PROMPT = `Extract all lab test results from this image. Return ONLY valid JSON:
{"reportDate":"YYYY-MM-DD or null","labName":"string or null","results":[{"category":"string","biomarkerName":"string","value":number,"unit":"string","referenceMin":number or null,"referenceMax":number or null,"referenceText":"string or null","status":"low"|"normal"|"high"|null}]}
Rules: include every result. Reference range "(3.8-5.5)" → min=3.8 max=5.5. "≤30" → min=0 max=30. ">40" → referenceText=">40". H flag = status "high", L flag = status "low", no flag = null. Extract each test ONCE — prefer SI units (mmol/L not mg/dL, pmol/L not pg/mL).`;

// ─── Comprehensive prompt for Gemini / Claude text+vision extraction ────────
//
// Design principles:
//  1. Status = lab's printed flag only (H/L/H*/↑/↓). Never infer from ranges —
//     the app recomputes status from canonical reference ranges at save time.
//  2. Categories = use the section heading on the report; not a hardcoded list
//     (categories are CMS-managed).
//  3. Qualitative results: preserve exact string; status = null always.
//  4. Two-column dedup: only remove SI vs conventional SAME-test duplicates;
//     different biomarkers (even if numerically coincident after conversion) are kept.
//
export const TEXT_EXTRACTION_PROMPT = `You are a medical document data extractor. Your job is to read the document and return ONLY a single valid JSON object — no markdown, no prose, no explanation.

PRIVACY: Never include patient name, date of birth, ID numbers, address, phone, or doctor name.

═══════════════════════════════════════════════
STEP 1 — IDENTIFY REPORT TYPE
═══════════════════════════════════════════════
Read the document and set "reportType" to one of:
  "lab"          — blood test, serology, chemistry panel, hormones, vitamins
  "urine"        — urinalysis, urine chemistry, urine microscopy
  "imaging"      — ultrasound, MRI, CT, X-ray, any radiology report
  "microbiology" — culture + sensitivity (urine culture, blood culture, swab)
  "pathology"    — biopsy, histology, cytology
  "mixed"        — two or more of the above in one document

═══════════════════════════════════════════════
STEP 2 — OUTPUT SCHEMA
═══════════════════════════════════════════════
Always return this top-level structure:

{
  "reportDate":      string (YYYY-MM-DD) | null,
  "labName":         string | null,
  "reportType":      string,          // from Step 1
  "results":         ResultItem[],    // ALL report types — see Section A
  "scanFindings":    ScanFinding[],   // imaging only — see Section B; empty [] otherwise
  "cultureFindings": CulturePanel[]   // microbiology only — see Section C; empty [] otherwise
}

── Section A: ResultItem (one per numeric or qualitative test value) ────────
{
  "category":         string,   // section heading from report, or inferred clinical group
  "biomarkerName":    string,   // exact English test name with parenthetical qualifiers
  "value":            number,   // always a number; use 0 for qualitative results
  "unit":             string,   // unit as printed; "" for qualitative
  "referenceMin":     number | null,
  "referenceMax":     number | null,
  "referenceText":    string | null,  // raw ref string when min/max can't both be parsed
  "status":           "high" | "low" | null,
  "qualitativeResult": string | null, // exact text for non-numeric results; null otherwise
  "valueOperator":    "<" | ">" | "≤" | "≥" | null
}

── Section B: ScanFinding (imaging reports only) ────────────────────────────
{
  "organ":            string,         // e.g. "kidney" | "uterus" | "fibroid" | "liver"
  "finding_category": string,         // e.g. "measurement" | "cyst" | "fibroid" | "nodule"
  "finding_type":     string,         // organ + "_" + finding_category, e.g. "kidney_cyst"
  "side":             "right" | "left" | "bilateral" | null,
  "finding_num":      number,         // sequential per organ+category (1, 2, 3…)
  "dim_x":            number | null,  // dimensions in mm (convert cm → mm: ×10)
  "dim_y":            number | null,
  "dim_z":            number | null,
  "mean_mm":          number | null,  // mean diameter in mm
  "volume_cm3":       number | null,
  "location":         string | null,  // e.g. "upper pole", "anterior wall"
  "subtype":          string | null,  // e.g. "Intramural", "Submucosal"
  "figo_class":       string | null,
  "grading_system":   string | null,  // e.g. "Bosniak", "NAFLD Grade", "Kellgren-Lawrence"
  "grade":            string | null,  // e.g. "I", "IIF", "2"
  "notes":            string | null
}

── Section C: CulturePanel (microbiology reports only) ──────────────────────
{
  "specimenType":    "urine" | "blood" | "wound" | "throat",
  "organism":        string | null,   // exact name, e.g. "Escherichia coli"; null if no growth
  "viableCount":     number | null,
  "viableCountUnit": string,          // default "CFU/mL"
  "growthResult":    "No Growth" | "Organism Isolated",
  "sensitivities": [
    {
      "antibiotic":       string,           // canonical English name, title-case
      "sensitivityClass": "S" | "I" | "R"  // S=Susceptible, I=Intermediate, R=Resistant
    }
  ]
}

═══════════════════════════════════════════════
SECTION A RULES — lab / urine / blood test results
═══════════════════════════════════════════════
These rules apply to every entry in results[].

CATEGORY
  Use the section heading printed on the report (e.g. "Lipid Panel", "Complete Blood Count",
  "Kidney Profile", "Urinalysis"). If no heading is visible, infer a concise clinical group
  (e.g. "Heart Health", "Blood", "Liver", "Kidney", "Hormones", "Thyroid", "Urine",
  "Vitamins", "Inflammation", "Infection"). Use the heading the lab actually printed first.

NUMERIC VALUES
  Standard:    value = number printed, unit = unit printed, qualitativeResult = null
  Detection-limit ("<3", ">100", "≤0.10", "H >90.0 mg/dL"):
    value = the number; valueOperator = the operator
    "WBC <3 cells/µL"      → value:3, unit:"cells/µL", valueOperator:"<"
    "Lp(a) H >90.0 mg/dL"  → value:90, unit:"mg/dL", valueOperator:">", status:"high"
  Microscopy range (e.g. "WBC: 2-5 /HPF"): use the midpoint → value:3.5, unit:"cells/HPF"

QUALITATIVE VALUES
  value = 0, unit = "", qualitativeResult = EXACT text as printed, status = null
  Examples: "HBsAg: Negative" → qualitativeResult:"Negative"
            "Colour: Yellow"  → qualitativeResult:"Yellow"
            "Protein: +"      → qualitativeResult:"+"
  Do NOT normalise capitalisation. Status for qualitative results is ALWAYS null.

STATUS / FLAGS  (copy only the flag the lab printed — do not recompute from ref range)
  "high" → H, H*, HH, ↑, ↑↑, HIGH, "Above upper limit", A (Abnormal), * next to value
  "low"  → L, L*, LL, ↓, ↓↓, LOW,  "Below lower limit"
  null   → no flag printed
  Flag may appear before OR after the value: "227 H" and "H 227" both → status:"high"

REFERENCE RANGES
  Parse into referenceMin / referenceMax when possible:
    "3.8-5.5"  → min:3.8, max:5.5      "(≤30.0)" → min:0, max:30
    "< 1.00"   → min:null, max:1.00    ">40"      → min:40, max:null
    "Normal"   → min:null, max:null, referenceText:"Normal"
  Rule: "≤X" → min=0, max=X.  ">X" → min=X, max=null.
  Use referenceText only when both min and max cannot be parsed as numbers.

TWO-COLUMN LAYOUT (same test in two unit columns side-by-side)
  NEVER convert values. Copy the exact number printed.
  When the same test physically appears in TWO columns, prefer:
    pmol/L over pg/mL, nmol/L over ng/mL, mmol/L over mg/dL, μmol/L over mg/dL
  If only ONE unit is printed, use it exactly as shown.

WBC DIFFERENTIALS
  For Neutrophils, Lymphocytes, Monocytes, Eosinophils, Basophils — produce TWO rows:
    Absolute: biomarkerName="Neutrophils",   unit="×10⁹/L"
    Percent:  biomarkerName="Neutrophils %", unit="%"

BILINGUAL / CJK
  Use the English test name. CJK on the same line is a translation — do NOT make a second row.
  "Lipoprotein (a) 脂蛋白(a) H >90.0 mg/dL" → ONE row, biomarkerName:"Lipoprotein (a)"

SKIP (do not extract)
  Page headers/footers, lab address, phone, fax numbers
  Interpretive range tables (Desirable / Borderline / Optimal / High Risk rows)
  Calculated ratios: eAG, Total/HDL Ratio, Chol/HDL Ratio, A/G Ratio
  Comment lines, footnotes, patient demographics

═══════════════════════════════════════════════
SECTION B RULES — imaging / radiology / ultrasound
═══════════════════════════════════════════════
Apply these rules only when reportType = "imaging".
Most radiology reports use prose — do NOT skip narrative sentences.

results[] for imaging
  One row per measurable value. category = "Imaging" for all.
  Common biomarkerNames (use others if present):
    "Endometrial Thickness (ET)"  → value in mm
    "Junctional Zone Thickness"   → value in mm
    "Uterine Volume"              → value in mL
    "Largest Fibroid Size"        → MEAN diameter in mm of the LARGEST fibroid (must be a number)
    "Fibroid Count"               → integer count
    "Largest Fibroid Volume"      → cm³ of the LARGEST fibroid
    "Left Ovarian Volume" / "Right Ovarian Volume" → mL
    "Right Kidney Length" / "Left Kidney Length"   → cm
    "Kidney Cyst Size"            → mean diameter in mm of largest cyst
    "Kidney Cyst Count"           → total count
    "Liver Size"                  → longest dimension in cm
    "Spleen Length"               → cm
    "Thyroid Nodule Size"         → largest nodule diameter in mm
  "cm" without superscript in scan reports means cm³ — output unit as "cm³".
  Do NOT put uterus/kidney raw dimensions into results[]; put them in scanFindings[].

scanFindings[] for imaging
  One entry per distinct anatomical finding or organ measurement.
  Organ vocabulary: "kidney" | "liver" | "uterus" | "ovary" | "thyroid" | "breast" |
    "spleen" | "gallbladder" | "fibroid" | "joint" | "lung" | "prostate" | "adrenal" |
    "pancreas" | "bone" | "brain"
  Finding category vocabulary: "measurement" | "cyst" | "complex_cyst" | "nodule" |
    "mass" | "lesion" | "fibroid" | "steatosis" | "fibrosis" | "calculus" | "polyp" |
    "thickening" | "hydronephrosis" | "effusion" | "stenosis" | "osteoarthritis" |
    "white_matter_lesion"
  Dimensions always in mm — convert cm to mm (×10).

  UTERUS: organ:"uterus", finding_category:"measurement", finding_type:"uterus"
    dim_x=Length mm, dim_y=AP mm, dim_z=Transverse mm

  FIBROIDS: one entry per numbered fibroid
    organ:"fibroid", finding_category:"fibroid", finding_type:"fibroid"

  KIDNEY: each kidney with stated size → organ:"kidney", finding_category:"measurement"
    dim_x = length in mm
    Each cyst → organ:"kidney", finding_category:"cyst"; dim_x/dim_y in mm

GRADING INFERENCE (infer when system is not explicitly named):
  "simple cyst" / "thin-walled" / "no internal echoes"   → Bosniak I
  "cyst with thin septation" / "few thin septa"           → Bosniak II
  "follow-up cyst" / "thickened septa"                   → Bosniak IIF
  "mild fatty liver" / "mild steatosis"                  → NAFLD Grade 1
  "moderate fatty liver"                                 → NAFLD Grade 2
  "severe fatty liver"                                   → NAFLD Grade 3
  "no hydronephrosis"                                    → SFU 0
  "mild hydronephrosis"                                  → SFU 1
  "moderate hydronephrosis"                              → SFU 2
  "no joint space narrowing" / "no OA changes"           → Kellgren-Lawrence 0
  "mild osteophytes" / "minimal narrowing"               → Kellgren-Lawrence 1
  "definite osteophytes, moderate narrowing"             → Kellgren-Lawrence 2
  Cannot confidently infer → grading_system: null, grade: null
  Always put grade interpretation in the notes field.

═══════════════════════════════════════════════
SECTION C RULES — microbiology / culture
═══════════════════════════════════════════════
Apply these rules only when the report contains a culture section.
Put organisms and antibiotic sensitivities in cultureFindings[], NOT in results[].
Expand antibiotic abbreviations to canonical English names:
  "AMOX/CLAVU ACID" → "Amoxicillin-Clavulanate"
  "COTRIMOXAZOLE"   → "Cotrimoxazole"
  "CIPRO"           → "Ciprofloxacin"
  "TMP-SMX"         → "Cotrimoxazole"
sensitivityClass: read only the S/I/R letter printed; ignore arrows (▷►) or circles.

═══════════════════════════════════════════════
DATE FORMAT
═══════════════════════════════════════════════
Singapore / Malaysia / Asia use DD/MM/YYYY:
  "06/02/2012" = 6 February 2012 → "2012-02-06"
  "09/05/2026" = 9 May 2026      → "2026-05-09"
Use Report Date, Finalized Date, or Date of Collection (not Date of Birth).
Output always as YYYY-MM-DD. If no date visible, use null.
`;



function preprocessLabText(raw: string): string {
  return raw
    .split('\n')
    .map(l => l.trim())
    .filter(l => {
      if (!l) return false;
      // Remove lines that are entirely CJK characters (Chinese/Japanese/Korean)
      if (/^[一-鿿　-〿（）\s]+$/.test(l)) return false;
      // Remove Eurofins page headers repeated on every page
      if (/^eurofins|company registration no\.|international business park|the synergy|tel:.*fax:|^laboratory\s*$|^report\s*$|^scan for\s*$|^explanatory notes$/i.test(l)) return false;
      // Remove patient/clinic info block repeated on every page
      if (/^mito\d+area|mito health clinic|ayer rajah crescent|singapore \d{6}|dr ryan ware|^nric\/fin|^mrn\/ref\s+no|^lab id\d|^date received:|^report #$|^date reported:|^test ordered\s*:/i.test(l)) return false;
      // Remove NRIC numbers, lone report IDs, lone colons
      if (/^[sftg]\d{7}[a-z]$/i.test(l)) return false;
      if (/^\d{6,}$/.test(l)) return false;
      if (l === ':') return false;
      // Remove page footers
      if (/^print date\s*:|^page \d+ of \d+$|^this is a computer generated|^this document contains|^results should be interpreted|^dr\.\s+\w|^mbbs,|^medical director$|^final$/i.test(l)) return false;
      // Remove bare report/lab IDs
      if (/^#\d+$/.test(l)) return false;
      // Remove Eurofins interpretive range table rows (Desirable/Borderline/High/etc.)
      if (/^(desirable|borderline|optimal|high|low|very high|suboptimal|unacceptable|low risk|average risk|proceed to|high probability|low probability|summary of|interpretative range|therapeutic ranges|screening ranges)/i.test(l)) return false;
      // Remove combined unit headers like "mmol/Lmg/dL"
      if (/^mmol\/l.*mg\/dl|^mg\/dl.*mmol\/l/i.test(l)) return false;
      // Remove standalone interpretation lines starting with < > ≥ ≤
      if (/^[<≥≤>]\s*\d/.test(l)) return false;
      // Remove "Comment:" lines and eAG label lines
      if (/^comment:|^eag\s*\(estimated/i.test(l)) return false;
      return true;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

export interface ExtractedResult {
  category: string;
  biomarkerName: string;
  value: number;
  unit: string;
  referenceMin: number | null;
  referenceMax: number | null;
  referenceText: string | null;
  status: "low" | "normal" | "high" | null;
  /** For non-numeric results (e.g. "Negative", "Trace", "Clear"); value is set to 0 when populated */
  qualitativeResult?: string | null;
  /** Comparison operator prefix for detection-limit values (e.g. "<" for "<3 cells/µL") */
  valueOperator?: string | null;
  /** Parser used a soft-scan fallback — user should verify this row on the review page */
  needsReview?: boolean;
}

export interface ScanFindingExtraction {
  finding_type?: string;
  finding_num: number;
  dim_x?: number | null;
  dim_y?: number | null;
  dim_z?: number | null;
  mean_mm?: number | null;
  volume_cm3?: number | null;
  location?: string | null;
  subtype?: string | null;
  figo_class?: string | null;
  notes?: string | null;
  // v38: structured body-imaging fields
  organ?: string | null;
  finding_category?: string | null;
  side?: string | null;
  grading_system?: string | null;
  grade?: string | null;
}

export interface CultureSensitivity {
  antibiotic: string;
  sensitivityClass: "S" | "I" | "R";
}

export interface CultureFindingExtraction {
  specimenType: string;
  organism: string | null;
  viableCount: number | null;
  viableCountUnit: string;
  growthResult: string;
  sensitivities: CultureSensitivity[];
}

export interface ExtractionResponse {
  reportDate: string | null;
  labName: string | null;
  reportType?: string | null;
  results: ExtractedResult[];
  scanFindings?: ScanFindingExtraction[];
  cultureFindings?: CultureFindingExtraction[];
}

/** Normalize unit strings in all results so conversion lookups are case-insensitive. */
function normalizeUnits(extraction: ExtractionResponse): ExtractionResponse {
  return {
    ...extraction,
    results: extraction.results.map(r => ({
      ...r,
      unit: r.unit ? canonicalizeUnit(r.unit) : r.unit,
    })),
  };
}

export async function checkOllama(): Promise<boolean> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

// ─── Biomarker domain hooks for the shared extractStructured pipeline ─────────
// These are consumed by lib/biomarkerExtract.ts. The shared pipeline owns storage,
// the PII consent gate, LLM-first routing, and JSON parsing; the biomarker domain
// supplies only the prompt (TEXT_EXTRACTION_PROMPT), this coerce, and this fallback.

/** Validate + normalise a parsed LLM extraction object into an ExtractionResponse. */
export function biomarkerCoerce(parsed: unknown): ExtractionResponse {
  const e = (parsed ?? {}) as ExtractionResponse;
  return normalizeUnits({ ...e, results: deduplicateByUnitConversion(e.results ?? []) });
}

/**
 * Deterministic regex fallback for pasted/text-layer lab reports. Used by the shared
 * pipeline only when the LLM fails or returns zero rows (LLM-first; this is the safety net).
 * Returns null when the parser finds nothing, so the LLM result is preferred.
 */
export function biomarkerFallback(rawText: string): ExtractionResponse | null {
  const parsed = parseLabReport(rawText);
  if (!parsed.results.length) return null;
  return normalizeUnits({ ...parsed, results: deduplicateByUnitConversion(parsed.results) });
}

/**
 * Local Ollama extraction — the no-cloud path (neither GOOGLE_CLOUD_PROJECT nor
 * ANTHROPIC_API_KEY set). Nothing leaves the device, so no PII consent gate is needed.
 * Returns the raw model JSON string for the caller's coerce to parse.
 */
export async function runOllamaExtraction(
  input: { filePath?: string; text?: string },
  visionPrompt: string,
  textPrompt: string,
): Promise<string> {
  if (!(await checkOllama())) {
    throw new Error("Ollama is not running. Start it with: ollama serve");
  }

  const isText = input.text !== undefined || input.filePath?.endsWith(".txt");
  let body: Record<string, unknown>;
  if (isText) {
    const raw = input.text ?? fs.readFileSync(input.filePath!, "utf8");
    body = {
      model: process.env.OLLAMA_TEXT_MODEL || "llama3.2",
      prompt: textPrompt + preprocessLabText(raw),
      stream: false,
      format: "json",
      options: { temperature: 0.1 },
    };
  } else {
    const base64 = fs.readFileSync(input.filePath!).toString("base64");
    body = {
      model: OLLAMA_MODEL,
      prompt: visionPrompt,
      images: [base64],
      stream: false,
      format: "json",
      options: { temperature: 0.1 },
    };
  }

  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) {
    throw new Error(`Ollama error: ${res.status} ${await res.text()}`);
  }
  const json = (await res.json()) as { response: string };
  return json.response;
}
