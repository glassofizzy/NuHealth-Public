/**
 * Maps lowercase biomarker name variants → canonical biomarker ID.
 *
 * Used by:
 *  - app/api/reports/route.ts (server-side): alias fallback before creating a new biomarker
 *  - app/upload/review/page.tsx (client-side): suggestion UI for "New" rows
 *
 * Usage:  BIOMARKER_ALIASES[extractedName.toLowerCase().trim()]  → canonical id or undefined
 *
 * ⚠  Critical cross-biomarker rules encoded as separate keys:
 *   "neutrophils %"    → neut_pct  (NOT neut  — percentage ≠ absolute count)
 *   "egfr (cystatin c)"→ egfrc     (NOT egfr  — cystatin-C eGFR is a different biomarker)
 *   "corrected calcium"→ cca       (NOT ca    — adjusted ≠ raw serum calcium)
 *   "urine wbc"        → uwbc_u    (NOT wbc   — urine ≠ blood count)
 *   "urine rbc"        → urbc_u    (NOT rbc)
 *
 * Note: pdfParser dedup renames the second eGFR occurrence to "eGFR (Cystatin C)" —
 * the lowercase key "egfr (cystatin c)" handles that output.
 */
/** Normalise a biomarker name to an alias-lookup key: lowercase, trimmed, single-spaced. */
export function normalizeBiomarkerName(name: string): string {
  return name.toLowerCase().trim().replace(/\s+/g, " ");
}

/**
 * Ordered, high-precision alias-lookup candidates for a raw biomarker name.
 * Each candidate is meant to be looked up ONLY against curated aliases (DB + static map)
 * and exact biomarker names — never fuzzy — so precision stays high and distinct markers
 * are never merged by accident.
 *
 * Emitted, in priority order:
 *   1. the full normalised name — e.g. "hepatitis c antibody (anti-hcv)"
 *   2. the parenthetical content on its own — usually the abbreviation, itself a curated
 *      alias — e.g. "anti-hcv" → HCV Ab. This is what rescues "Long Name (ABBR)" forms whose
 *      full string isn't an exact alias key.
 *
 * We intentionally DO NOT emit the parenthetical-stripped "core" (e.g. "hepatitis c antibody"),
 * because a parenthetical can carry a *distinguishing* qualifier — "Testosterone (Free)",
 * "Bilirubin (Direct)" — and stripping it would collide the variant with its base marker.
 * A non-abbreviation qualifier like "free"/"direct" simply isn't a curated alias, so candidate 2
 * safely no-ops for those while still resolving true abbreviations.
 */
export function aliasKeyCandidates(name: string): string[] {
  const full = normalizeBiomarkerName(name);
  const keys = [full];
  const paren = full.match(/\(([^)]+)\)/);
  if (paren) {
    const inner = normalizeBiomarkerName(paren[1]);
    if (inner && !keys.includes(inner)) keys.push(inner);
  }
  return keys;
}

export const BIOMARKER_ALIASES: Record<string, string> = {
  // ─── Hormones ─────────────────────────────────────────────────────────────
  "estradiol": "e2",            "estradiol (e2)": "e2",
  "oestradiol": "e2",           "oestradiol (e2)": "e2",
  "17β-estradiol": "e2",        "e2": "e2",

  "progesterone": "prog",       "prog": "prog",

  "prolactin": "prolactin",     "prl": "prolactin",
  "serum prolactin": "prolactin",

  "testosterone": "testo",      "total testosterone": "testo",
  "testosterone total": "testo", "testosterone, total": "testo",

  "dhea-s": "dheas",            "dheas": "dheas",
  "dhea sulphate": "dheas",     "dhea sulfate": "dheas",
  "dehydroepiandrosterone sulphate": "dheas",
  "dehydroepiandrosterone sulfate": "dheas",

  "lh": "lh",
  "luteinising hormone": "lh",  "luteinizing hormone": "lh",
  "luteinising hormone (lh)": "lh", "luteinizing hormone (lh)": "lh",

  "fsh": "fsh",
  "follicular stimulating hormone": "fsh",     "follicle stimulating hormone": "fsh",
  "follicle-stimulating hormone": "fsh",        "follicular stimulating hormone (fsh)": "fsh",
  "follicle stimulating hormone (fsh)": "fsh",  "fsh (follicle stimulating hormone)": "fsh",

  "amh": "amh",
  "anti-müllerian hormone": "amh",  "anti-mullerian hormone": "amh",
  "anti mullerian hormone": "amh",   "müllerian inhibiting substance": "amh",
  "mullerian inhibiting substance": "amh",

  "tsh": "tsh",  "thyroid stimulating hormone": "tsh",
  "thyroid-stimulating hormone": "tsh",  "thyrotropin": "tsh",
  "thyroid stimulating hormone (tsh)": "tsh",
  "tsh (roche)": "tsh",  "tsh roche": "tsh",  "tsh-roche": "tsh",

  "ft4": "ft4",  "free t4": "ft4",  "free thyroxine": "ft4",
  "thyroxine (free)": "ft4",  "t4 (free)": "ft4",
  "free thyroxine (ft4)": "ft4",  "free thyroxine(ft4)": "ft4",  "thyroxine free (ft4)": "ft4",

  "tpoab": "tpoab",  "thyroid peroxidase antibodies": "tpoab",
  "anti-tpo": "tpoab",  "tpo antibodies": "tpoab",
  "anti-thyroid peroxidase": "tpoab",

  "tgab": "tgab",  "thyroglobulin antibodies": "tgab",
  "anti-tg": "tgab",  "anti-thyroglobulin": "tgab",

  // ─── CBC — Red cells ──────────────────────────────────────────────────────
  "hgb": "hgb",  "hb": "hgb",  "haemoglobin": "hgb",  "hemoglobin": "hgb",
  "haemoglobin (hgb)": "hgb",

  "hct": "hct",  "haematocrit": "hct",  "hematocrit": "hct",
  "pcv": "hct",  "packed cell volume": "hct",

  "rbc": "rbc",  "red blood cells": "rbc",  "erythrocytes": "rbc",
  "red blood cell count": "rbc",  "red cell count": "rbc",

  "mcv": "mcv",  "mean corpuscular volume": "mcv",  "mean cell volume": "mcv",

  "mch": "mch",  "mean corpuscular haemoglobin": "mch",
  "mean corpuscular hemoglobin": "mch",  "mean cell haemoglobin": "mch",

  "mchc": "mchc",  "mean corpuscular haemoglobin concentration": "mchc",
  "mean cell haemoglobin concentration": "mchc",

  "rdw": "rdw",  "red cell distribution width": "rdw",
  "red blood cell distribution width": "rdw",

  // ─── Platelets ────────────────────────────────────────────────────────────
  "plt": "plt",  "platelets": "plt",  "platelet count": "plt",  "thrombocytes": "plt",
  "mpv": "mpv",  "mean platelet volume": "mpv",

  // ─── White cells — blood only (NOT urine) ─────────────────────────────────
  "wbc": "wbc",  "white blood cells": "wbc",  "white blood cell count": "wbc",
  "white cell count": "wbc",  "leucocytes": "wbc",  "leukocytes": "wbc",
  "total white cell count": "wbc",

  // ─── WBC Differential — ABSOLUTE counts ───────────────────────────────────
  "neut": "neut",  "neutrophils": "neut",  "neutrophil count": "neut",  "pmn": "neut",
  "lymph": "lymph",  "lymphocytes": "lymph",  "lymphocyte count": "lymph",
  "mono": "mono",  "monocytes": "mono",  "monocyte count": "mono",
  "eosi": "eosi",  "eosinophils": "eosi",  "eosinophil count": "eosi",  "eosinophiles": "eosi",
  "baso": "baso",  "basophils": "baso",  "basophil count": "baso",

  // ─── WBC Differential — PERCENTAGE ────────────────────────────────────────
  // ⚠ pdfParser outputs "Neutrophils %" (with space) — these keys must match exactly
  // These MUST map to _pct IDs, NOT to the absolute count IDs above
  "neut_pct": "neut_pct",
  "neutrophils %": "neut_pct",  "neutrophil %": "neut_pct",
  "% neutrophils": "neut_pct",  "neutrophils (%)": "neut_pct",
  "neutrophil percentage": "neut_pct",

  "lymph_pct": "lymph_pct",
  "lymphocytes %": "lymph_pct",  "lymphocyte %": "lymph_pct",
  "% lymphocytes": "lymph_pct",  "lymphocyte percentage": "lymph_pct",

  "mono_pct": "mono_pct",
  "monocytes %": "mono_pct",  "monocyte %": "mono_pct",
  "% monocytes": "mono_pct",  "monocyte percentage": "mono_pct",

  "eosi_pct": "eosi_pct",
  "eosinophils %": "eosi_pct",  "eosinophil %": "eosi_pct",
  "% eosinophils": "eosi_pct",  "eosinophil percentage": "eosi_pct",

  "baso_pct": "baso_pct",
  "basophils %": "baso_pct",  "basophil %": "baso_pct",
  "% basophils": "baso_pct",  "basophil percentage": "baso_pct",

  // ─── Lipids ────────────────────────────────────────────────────────────────
  "tc": "tc",  "total cholesterol": "tc",  "cholesterol": "tc",
  "cholesterol, total": "tc",  "total chol": "tc",

  "ldl": "ldl",  "ldl cholesterol": "ldl",  "ldl-c": "ldl",
  "ldl-cholesterol": "ldl",  "low density lipoprotein": "ldl",  "low-density lipoprotein": "ldl",

  "hdl": "hdl",  "hdl cholesterol": "hdl",  "hdl-c": "hdl",
  "hdl-cholesterol": "hdl",  "high density lipoprotein": "hdl",  "high-density lipoprotein": "hdl",

  "trig": "trig",  "triglycerides": "trig",  "triglyceride": "trig",
  "triacylglycerol": "trig",  "tg": "trig",

  "apob": "apob",  "apolipoprotein b": "apob",  "apo b": "apob",  "apo-b": "apob",

  "lpa": "lpa",  "lipoprotein (a)": "lpa",  "lipoprotein(a)": "lpa",  "lp(a)": "lpa",  "lipoprotein a": "lpa",

  "ratio": "ratio",  "tc/hdl ratio": "ratio",  "cholesterol/hdl": "ratio",
  "total cholesterol/hdl": "ratio",  "chol/hdl ratio": "ratio",
  "cardiac risk ratio": "ratio",

  // ─── Metabolic / Glucose ───────────────────────────────────────────────────
  "glu": "glu",  "glucose": "glu",  "fasting glucose": "glu",  "blood glucose": "glu",
  "fasting plasma glucose": "glu",  "fpg": "glu",  "serum glucose": "glu",

  "hba1c": "hba1c",  "hb a1c": "hba1c",  "a1c": "hba1c",
  "glycated haemoglobin": "hba1c",  "glycated hemoglobin": "hba1c",
  "haemoglobin a1c": "hba1c",  "hemoglobin a1c": "hba1c",

  "ins": "ins",  "insulin": "ins",  "fasting insulin": "ins",  "serum insulin": "ins",

  "homa": "homa",  "homa-ir": "homa",  "homeostatic model assessment": "homa",

  "eag": "eag",  "estimated average glucose": "eag",  "est. average glucose": "eag",
  "eag (estimated avg glucose)": "eag",  "eag (estimated average glucose)": "eag",

  "tghdl": "tghdl",  "tg:hdl ratio": "tghdl",  "tg/hdl": "tghdl",
  "triglyceride/hdl ratio": "tghdl",

  "ua": "ua",  "uric acid": "ua",  "serum uric acid": "ua",  "urate": "ua",

  "bmi": "bmi",  "body mass index": "bmi",

  // ─── Liver ─────────────────────────────────────────────────────────────────
  "alt": "alt",  "alanine aminotransferase": "alt",  "alanine transaminase": "alt",
  "sgpt": "alt",  "alat": "alt",  "alt/sgpt": "alt",

  "ast": "ast",  "aspartate aminotransferase": "ast",  "aspartate transaminase": "ast",
  "sgot": "ast",  "asat": "ast",  "ast/sgot": "ast",

  "ggt": "ggt",  "gamma-glutamyl transferase": "ggt",  "gamma glutamyl transferase": "ggt",
  "gamma-gt": "ggt",  "gamma gt": "ggt",  "γ-gt": "ggt",  "ggtp": "ggt",

  "alp": "alp",  "alkaline phosphatase": "alp",  "alk phos": "alp",

  "bili": "bili",  "bilirubin": "bili",  "total bilirubin": "bili",  "t. bilirubin": "bili",

  "alb": "alb",  "albumin": "alb",  "serum albumin": "alb",

  "glob": "glob",  "globulin": "glob",  "total globulin": "glob",  "globulins": "glob",

  "tprot": "tprot",  "total protein": "tprot",  "protein, total": "tprot",

  "agr": "agr",  "a/g ratio": "agr",  "albumin/globulin ratio": "agr",  "ag ratio": "agr",

  "fib4": "fib4",  "fib-4": "fib4",  "fib-4 index": "fib4",  "fib4 index": "fib4",

  // ─── Kidney ────────────────────────────────────────────────────────────────
  "creat": "creat",  "creatinine": "creat",  "serum creatinine": "creat",

  // ⚠ eGFR (Cystatin C) → egfrc, NOT egfr
  // pdfParser renames the second eGFR entry to "eGFR (Cystatin C)" — that key must be here
  "egfr": "egfr",  "estimated gfr": "egfr",  "gfr": "egfr",
  "egfr (ckd-epi)": "egfr",  "egfr ckd-epi": "egfr",  "mdrd egfr": "egfr",
  "egfr (creatinine)": "egfr",

  "egfrc": "egfrc",  "egfr (cystatin c)": "egfrc",  "egfr cystatin c": "egfrc",
  "gfr (cystatin c)": "egfrc",  "estimated gfr (cystatin c)": "egfrc",

  "cysc": "cysc",  "cystatin c": "cysc",  "cys-c": "cysc",

  "urea": "urea",  "blood urea nitrogen": "urea",  "bun": "urea",  "serum urea": "urea",

  "buncr": "buncr",  "bun/creatinine ratio": "buncr",  "urea:creatinine ratio": "buncr",

  "na": "na",  "sodium": "na",  "serum sodium": "na",  "natrium": "na",
  "k": "k",    "potassium": "k",  "serum potassium": "k",  "kalium": "k",
  "cl": "cl",  "chloride": "cl",  "serum chloride": "cl",
  "co2": "co2",  "bicarbonate": "co2",  "hco3": "co2",  "carbon dioxide": "co2",
  "osm": "osm",  "osmolality": "osm",  "serum osmolality": "osm",

  "ualb": "ualb",  "microalbumin": "ualb",  "urine albumin": "ualb",
  "ucr": "ucr",  "urine creatinine": "ucr",  "acr": "ucr",
  "urine albumin creatinine ratio": "ucr",

  // ─── Minerals ──────────────────────────────────────────────────────────────
  // ⚠ "corrected calcium" → cca, NOT ca; plain "calcium" → ca, NOT cca
  "ca": "ca",  "calcium": "ca",  "serum calcium": "ca",  "total calcium": "ca",

  "cca": "cca",  "corrected calcium": "cca",  "adjusted calcium": "cca",
  "corr. calcium": "cca",  "corr ca": "cca",  "calcium (corrected)": "cca",

  "phos": "phos",  "phosphate": "phos",  "phosphorus": "phos",
  "inorganic phosphate": "phos",  "serum phosphate": "phos",

  "mg": "mg",  "magnesium": "mg",  "serum magnesium": "mg",

  // ─── Iron Studies ──────────────────────────────────────────────────────────
  "iron": "iron",  "serum iron": "iron",  "fe": "iron",  "iron (fe)": "iron",

  "fer": "fer",  "ferritin": "fer",  "serum ferritin": "fer",

  "trf": "trf",  "transferrin": "trf",  "serum transferrin": "trf",

  "tibc": "tibc",  "total iron binding capacity": "tibc",

  "isat": "isat",  "iron saturation": "isat",  "transferrin saturation": "isat",
  "% saturation": "isat",

  // ─── Vitamins & Homocysteine ───────────────────────────────────────────────
  "vd": "vd",  "vitamin d": "vd",  "vitamin d3": "vd",
  "25-hydroxyvitamin d": "vd",  "25(oh)d": "vd",  "25-oh vitamin d": "vd",
  "calcidiol": "vd",

  "vb12": "vb12",  "vitamin b12": "vb12",  "b12": "vb12",  "cobalamin": "vb12",

  "fol": "fol",  "folate": "fol",  "folic acid": "fol",  "vitamin b9": "fol",

  "homo": "homo",  "homocysteine": "homo",  "total homocysteine": "homo",  "thcy": "homo",

  // ─── Inflammation & Immunity ───────────────────────────────────────────────
  "crp": "crp",  "c-reactive protein": "crp",  "hs-crp": "crp",
  "high sensitivity crp": "crp",  "high-sensitivity crp": "crp",

  "esr": "esr",  "erythrocyte sedimentation rate": "esr",
  "sed rate": "esr",  "sedimentation rate": "esr",
  "erythrocyte sedimentation rate (esr)": "esr",  "sed rate (esr)": "esr",

  "rf": "rf",  "rheumatoid factor": "rf",  "ra factor": "rf",

  // ─── Biometrics ────────────────────────────────────────────────────────────
  "sbp": "sbp",  "systolic bp": "sbp",  "systolic blood pressure": "sbp",
  "dbp": "dbp",  "diastolic bp": "dbp",  "diastolic blood pressure": "dbp",
  "pulse": "pulse",  "heart rate": "pulse",  "resting heart rate": "pulse",  "hr": "pulse",
  "height": "height",  "body height": "height",
  "weight": "weight",  "body weight": "weight",

  // ─── Cancer Screening ─────────────────────────────────────────────────────
  "ca125": "ca125",  "ca-125": "ca125",  "ca 125": "ca125",  "cancer antigen 125": "ca125",
  "carbohydrate antigen 125": "ca125",

  // ─── Urine Analysis — MUST NOT alias to blood markers ─────────────────────
  // ⚠ "urine wbc" → uwbc_u (NOT wbc);  "urine rbc" → urbc_u (NOT rbc)
  "urine wbc": "uwbc_u",  "urine white blood cells": "uwbc_u",
  "urinary wbc": "uwbc_u",  "wbc (urine)": "uwbc_u",

  "urine rbc": "urbc_u",  "urine red blood cells": "urbc_u",
  "urinary rbc": "urbc_u",  "rbc (urine)": "urbc_u",

  "uph": "uph",    "urine ph": "uph",  "ph": "uph",
  "usg": "usg",    "urine specific gravity": "usg",  "specific gravity": "usg",
  // ── Urine qualitative markers ─────────────────────────────────────────────
  // ⚠  Bare names like "Protein", "Bilirubin", "Leukocytes", "Erythrocytes",
  //    "Glucose", "Ketones" collide with blood markers (tprot/bili/wbc/rbc/glu).
  //    The parser's resolveUrineName() renames them to "Urine …" form BEFORE
  //    alias lookup when in the Kidney category, so aliases use the resolved form.
  "uprot": "uprot","urine protein": "uprot",          "protein (urine)": "uprot",
  "uglu": "uglu",  "urine glucose": "uglu",           "glucose (urine)": "uglu",
  "uketo": "uketo","urine ketones": "uketo",           "ketones (urine)": "uketo",
                   "ketone": "uketo",                  "urine ketone": "uketo",
  "ubili": "ubili","urine bilirubin": "ubili",         "bilirubin (urine)": "ubili",
  "uleu": "uleu",  "leucocyte esterase": "uleu",       "leukocyte esterase": "uleu",
                   "leucocytes (urine)": "uleu",        "leukocytes (urine)": "uleu",
  "unitrite": "unitrite", "nitrite": "unitrite",       "urine nitrite": "unitrite",
  "uubg": "uubg",  "urobilinogen": "uubg",            "urine urobilinogen": "uubg",
  "uerythro": "uerythro",  "urine erythrocytes": "uerythro",
                           "erythrocytes (urine)": "uerythro",
  "ucolour": "ucolour",    "urine colour": "ucolour",  "urine color": "ucolour",
  "uclarity": "uclarity",  "urine clarity": "uclarity","urine appearance": "uclarity",
  "ubact": "ubact",        "urine bacteria": "ubact",  "bacteria (urine)": "ubact",
  "uyeast": "uyeast",      "urine yeast": "uyeast",    "yeast (urine)": "uyeast",
  "ucryst": "ucryst",      "urine crystals": "ucryst", "crystals (urine)": "ucryst",
  "ucasts": "ucasts",      "urine casts": "ucasts",

  // ─── Cancer Screening ──────────────────────────────────────────────────────
  "fobt test":          "fobt",
  "faecal occult blood":"fobt",   "fecal occult blood": "fobt",
  "occult blood":       "fobt",   "stool occult blood": "fobt",
  "guaiac test":        "fobt",   "hemoccult":          "fobt",
  "fobt (stool)":       "fobt",

  // ─── Viral Studies ─────────────────────────────────────────────────────────
  // VDRL
  "vdrl":                                    "53bd739a-9050-4415-a18e-a616832691fd",
  "vdrl test":                               "53bd739a-9050-4415-a18e-a616832691fd",
  "venereal disease research laboratory":    "53bd739a-9050-4415-a18e-a616832691fd",
  "vdrl (titre)":                            "53bd739a-9050-4415-a18e-a616832691fd",
  "vdrl serology":                           "53bd739a-9050-4415-a18e-a616832691fd",
  "vdrl syphilis":                           "53bd739a-9050-4415-a18e-a616832691fd",

  // RPR (no biomarker row in DB — kept for future)
  "rpr":                                     "rpr",
  "rapid plasma reagin":                     "rpr",
  "rpr test":                                "rpr",
  "rpr titre":                               "rpr",
  "rpr (titre)":                             "rpr",
  "rpr syphilis":                            "rpr",

  // TP Ab
  "tp ab":                                   "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "tpab":                                    "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "treponema pallidum antibody":             "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "tppa":                                    "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "tpha":                                    "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "fta-abs":                                 "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "fta abs":                                 "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "syphilis igg":                            "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "t. pallidum ab":                          "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "treponema pallidum haemagglutination":    "97775a4f-c78f-4b1a-93aa-1e67ae621015",
  "treponema pallidum particle agglutination":"97775a4f-c78f-4b1a-93aa-1e67ae621015",

  // HIV Ag/Ab Combo
  "hivcomb":                                 "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv ag/ab combo":                         "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv combo":                               "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv 1/2 ag/ab":                           "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv 4th gen":                             "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv antigen antibody":                    "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv screen":                              "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv ab":                                  "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv antibody":                            "98753790-b5d2-4388-a970-02d0faf653b5",
  "4th generation hiv":                      "98753790-b5d2-4388-a970-02d0faf653b5",
  "hiv 1/2 antibody":                        "98753790-b5d2-4388-a970-02d0faf653b5",

  // HBsAg
  "hbsag":                                   "e1eecc91-c732-4329-885c-0c06f897cdd2",
  "hbs ag":                                  "e1eecc91-c732-4329-885c-0c06f897cdd2",
  "hepatitis b surface antigen":             "e1eecc91-c732-4329-885c-0c06f897cdd2",
  "hbsag (qualitative)":                     "e1eecc91-c732-4329-885c-0c06f897cdd2",
  "hep b surface ag":                        "e1eecc91-c732-4329-885c-0c06f897cdd2",
  "hepatitis b antigen":                     "e1eecc91-c732-4329-885c-0c06f897cdd2",

  // HBsAb
  "hbsab":                                   "07eeb051-fa4b-42d5-bf27-93e70481690c",
  "anti-hbs":                                "07eeb051-fa4b-42d5-bf27-93e70481690c",
  "hbs ab":                                  "07eeb051-fa4b-42d5-bf27-93e70481690c",
  "hepatitis b surface antibody":            "07eeb051-fa4b-42d5-bf27-93e70481690c",
  "hbsab (quantitative)":                    "07eeb051-fa4b-42d5-bf27-93e70481690c",
  "anti-hbs ab":                             "07eeb051-fa4b-42d5-bf27-93e70481690c",
  "hep b surface ab":                        "07eeb051-fa4b-42d5-bf27-93e70481690c",

  // HBcAb (no biomarker row in DB — kept for future)
  "hbcab":                                   "hbcab",
  "anti-hbc":                                "hbcab",
  "hbc ab":                                  "hbcab",
  "hepatitis b core antibody":               "hbcab",
  "anti-hbc total":                          "hbcab",
  "hep b core ab":                           "hbcab",
  "hepatitis b core ab":                     "hbcab",

  // HCV Ab
  "hcvab":                                   "c706e811-e0b2-40cf-bd26-8584654fd06a",
  "hcv ab":                                  "c706e811-e0b2-40cf-bd26-8584654fd06a",
  "hepatitis c antibody":                    "c706e811-e0b2-40cf-bd26-8584654fd06a",
  "anti-hcv":                                "c706e811-e0b2-40cf-bd26-8584654fd06a",
  "hcv antibody":                            "c706e811-e0b2-40cf-bd26-8584654fd06a",
  "hep c ab":                                "c706e811-e0b2-40cf-bd26-8584654fd06a",
  "anti-hcv ab":                             "c706e811-e0b2-40cf-bd26-8584654fd06a",
  "hepatitis c ab":                          "c706e811-e0b2-40cf-bd26-8584654fd06a",

  // HAV IgG
  "hepatitis a virus igg antibody":          "e7c8de2b-1468-411b-8125-d10f09c51eaf",
  "hav igg":                                 "e7c8de2b-1468-411b-8125-d10f09c51eaf",
  "anti-hav igg":                            "e7c8de2b-1468-411b-8125-d10f09c51eaf",
  "hepatitis a igg":                         "e7c8de2b-1468-411b-8125-d10f09c51eaf",
  "hepatitis a antibody igg":                "e7c8de2b-1468-411b-8125-d10f09c51eaf",
  "hav antibody igg":                        "e7c8de2b-1468-411b-8125-d10f09c51eaf",

  // ─── Gynaecological Imaging ───────────────────────────────────────────────
  "endometrial thickness":        "endo_thick",
  "endometrial thickness (et)":   "endo_thick",
  "et":                           "endo_thick",
  "endo thickness":               "endo_thick",
  "endometrium":                  "endo_thick",

  "junctional zone":              "jz_thick",
  "junctional zone thickness":    "jz_thick",
  "jz":                           "jz_thick",
  "jz thickness":                 "jz_thick",

  "uterine volume":               "uterine_vol",
  "uterus volume":                "uterine_vol",
  "ut volume":                    "uterine_vol",

  "left ovarian volume":          "ovarian_vol_l",
  "left ovary volume":            "ovarian_vol_l",
  "l ovarian volume":             "ovarian_vol_l",
  "ovary l volume":               "ovarian_vol_l",

  "right ovarian volume":         "ovarian_vol_r",
  "right ovary volume":           "ovarian_vol_r",
  "r ovarian volume":             "ovarian_vol_r",
  "ovary r volume":               "ovarian_vol_r",

  "endometrioma":                 "endometrioma_size",
  "endometrioma size":            "endometrioma_size",
  "chocolate cyst":               "endometrioma_size",
  "endometrioma diameter":        "endometrioma_size",

  "fibroid size":                 "fibroid_largest",
  "fibroid":                      "fibroid_largest",
  "fibroid mean":                 "fibroid_largest",
  "largest fibroid":              "fibroid_largest",
  "dominant fibroid":             "fibroid_largest",
  "fibroid mean diameter":        "fibroid_largest",
  "fibroid (mean)":               "fibroid_largest",

  "fibroid count":                "fibroid_count",
  "number of fibroids":           "fibroid_count",
  "fibroids":                     "fibroid_count",

  "fibroid volume":               "fibroid_vol",
  "fibroid vol":                  "fibroid_vol",
  "fibroid volume (cm3)":         "fibroid_vol",
};
