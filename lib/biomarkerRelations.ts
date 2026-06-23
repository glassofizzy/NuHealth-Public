// Curated biomarker relationships — clinical panels, correlations, and system axes.
// Pure data module (no Node deps) — safe to import from client components.

export interface Panel {
  id: string;
  name: string;
  description: string;
  biomarkerIds: string[];
}

export interface Correlation {
  a: string;
  b: string;
  direction: "positive" | "negative";
  kind: "derived" | "physiological";
  note: string;
}

/**
 * A relationship axis is a biological-system cluster — the level at which a clinician
 * reasons across markers, symptoms, and life context (e.g. "cardiometabolic" spans
 * lipids + glucose + adiposity + BP, plus a family-history modifier).
 *
 * The insights pipeline's cross-system stage uses these to ask: which systems are
 * moving together, which contradict, which one changes the action plan?
 */
export interface RelationshipAxis {
  id: string;
  name: string;
  description: string;
  biomarkerIds: string[];
  symptomKeys?: string[];
  profileFields?: Array<
    | "familyHistory"
    | "lifeStage"
    | "contraception"
    | "fertilityGoal"
    | "cycleRegularity"
    | "periodHeaviness"
    | "ethnicity"
    | "age"
  >;
  lifeEventKinds?: Array<"medication" | "supplement" | "condition" | "surgery" | "fertility">;
  /**
   * Sprint U W7 — cycle_phase values that activate this axis even when no axis
   * biomarker is present. Used for axes whose clinical relevance is implied by the
   * patient's biological state (e.g. pregnancy activates hormonal_fertility +
   * thyroid_reproductive regardless of which markers happened to be drawn).
   */
  cyclePhases?: string[];
  /**
   * Name-based biomarker matching for markers that don't have well-known short IDs
   * (e.g. biometrics uploaded from PDFs get UUID IDs). Matched case-insensitively
   * against ctx.markers at runtime; resolved IDs participate in activation and
   * correlation matching identical to biomarkerIds entries.
   */
  biomarkerNames?: string[];
  /**
   * "grounding" axes generate user-facing crossSystemInsights.
   * "validity" axes modify confidence, guardrails, and interpretation caveats —
   * they should rarely produce standalone user-facing insight cards.
   * Defaults to "grounding" when absent.
   */
  kind?: "grounding" | "validity";
}

// ── Clinical panels — markers a clinician reads together ──────────────────────
//
// SCOPE (Sprint U W2): PANELS is a CMS / display label set only. Clinical
// reasoning (retest engine companion gaps, insights reasoning) uses
// RELATIONSHIP_AXES below — axes are biologically more complete and many-to-many,
// whereas panels are static clinical groupings convenient for lab presentation.
export const PANELS: Panel[] = [
  {
    id: "lipid",
    name: "Lipid Panel",
    description: "Cholesterol fractions and atherogenic particles for cardiovascular risk.",
    biomarkerIds: ["tc", "ldl", "hdl", "trig", "ratio", "apob", "lpa"],
  },
  {
    id: "glycemic",
    name: "Insulin Resistance & Glycaemic",
    description: "Blood sugar handling and insulin sensitivity.",
    biomarkerIds: ["glu", "ins", "homa", "hba1c", "eag", "tghdl"],
  },
  {
    id: "cbc",
    name: "Complete Blood Count",
    description: "Red and white cell counts and red-cell indices.",
    biomarkerIds: ["hgb", "hct", "rbc", "wbc", "plt", "mcv", "mch", "mchc", "rdw", "mpv"],
  },
  {
    id: "wbcdiff",
    name: "WBC Differential",
    description: "White-cell subtypes as absolute counts and percentages.",
    biomarkerIds: ["neut", "neut_pct", "lymph", "lymph_pct", "mono", "mono_pct", "eosi", "eosi_pct", "baso", "baso_pct"],
  },
  {
    id: "iron",
    name: "Iron Studies",
    description: "Iron, storage and transport markers — read together to classify iron status.",
    biomarkerIds: ["iron", "fer", "trf", "tibc", "isat"],
  },
  {
    id: "anaemia",
    name: "Anaemia Work-up",
    description: "Markers used to classify the type and cause of anaemia.",
    biomarkerIds: ["hgb", "mcv", "rdw", "fer", "iron", "vb12", "fol"],
  },
  {
    id: "lft",
    name: "Liver Function (LFT)",
    description: "Liver enzymes and synthetic proteins; reveals hepatocellular vs cholestatic patterns.",
    biomarkerIds: ["alt", "ast", "ggt", "alp", "bili", "tprot", "alb", "glob", "agr", "fib4"],
  },
  {
    id: "kidney",
    name: "Kidney Function",
    description: "Filtration rate and nitrogen-waste clearance.",
    biomarkerIds: ["creat", "egfr", "egfrc", "cysc", "urea", "buncr", "ualb", "ucr"],
  },
  {
    id: "electrolytes",
    name: "Electrolytes & Fluid Balance",
    description: "Salts and acid-base status controlling hydration.",
    biomarkerIds: ["na", "k", "cl", "co2", "osm"],
  },
  {
    id: "bone",
    name: "Bone & Mineral",
    description: "The calcium–phosphate–vitamin D axis.",
    biomarkerIds: ["ca", "cca", "phos", "mg", "alp", "vd"],
  },
  {
    id: "thyroid",
    name: "Thyroid Panel",
    description: "Thyroid hormones and autoimmune antibodies.",
    biomarkerIds: ["tsh", "ft4", "tpoab", "tgab"],
  },
  {
    id: "reproductive",
    name: "Female Reproductive & Ovarian Reserve",
    description: "Cycle hormones and ovarian reserve markers.",
    biomarkerIds: ["e2", "prog", "lh", "fsh", "amh"],
  },
  {
    id: "inflammation",
    name: "Inflammation",
    description: "Systemic inflammatory and acute-phase markers.",
    biomarkerIds: ["crp", "esr", "wbc", "fer"],
  },
  {
    id: "metabolicsyndrome",
    name: "Metabolic Syndrome / Cardiometabolic",
    description: "The cluster of markers defining cardiometabolic risk.",
    biomarkerIds: ["bmi", "sbp", "dbp", "trig", "hdl", "glu", "hba1c", "ua", "crp"],
  },
  {
    id: "vitals",
    name: "Vital Signs & Biometrics",
    description: "Physical measurements and vital signs.",
    biomarkerIds: ["height", "weight", "bmi", "whr", "whtr", "sbp", "dbp", "pulse"],
  },
  {
    id: "bvitamins",
    name: "B-Vitamins & Homocysteine",
    description: "B-vitamin status and the homocysteine it controls.",
    biomarkerIds: ["homo", "vb12", "fol"],
  },
  {
    id: "urinalysis",
    name: "Urinalysis",
    description: "Urine dipstick and microscopy results.",
    biomarkerIds: ["uph", "usg", "uwbc_u", "urbc_u", "uprot", "uglu", "uubg", "uerythro", "ucasts"],
  },
  {
    id: "viral",
    name: "Viral Studies",
    description: "Viral serology: syphilis, HIV, and hepatitis B/C screening and confirmatory markers.",
    biomarkerIds: ["vdrl", "rpr", "tpab", "hivcomb", "hbsag", "hbsab", "hbcab", "hcvab"],
  },
];

// ── Correlations — pairs of markers that move together or inversely ───────────
export const CORRELATIONS: Correlation[] = [
  // Derived / mathematical
  { a: "hba1c", b: "eag",   direction: "positive", kind: "derived", note: "eAG is calculated directly from HbA1c." },
  { a: "glu",   b: "homa",  direction: "positive", kind: "derived", note: "HOMA-IR is calculated from fasting glucose and insulin." },
  { a: "ins",   b: "homa",  direction: "positive", kind: "derived", note: "HOMA-IR is calculated from fasting glucose and insulin." },
  { a: "trig",  b: "tghdl", direction: "positive", kind: "derived", note: "The TG:HDL ratio rises as triglycerides rise." },
  { a: "hdl",   b: "tghdl", direction: "negative", kind: "derived", note: "The TG:HDL ratio falls as HDL rises." },
  { a: "tc",    b: "ratio", direction: "positive", kind: "derived", note: "The Total:HDL ratio rises with total cholesterol." },
  { a: "hdl",   b: "ratio", direction: "negative", kind: "derived", note: "The Total:HDL ratio falls as HDL rises." },
  { a: "alb",   b: "agr",   direction: "positive", kind: "derived", note: "The A/G ratio rises with albumin." },
  { a: "glob",  b: "agr",   direction: "negative", kind: "derived", note: "The A/G ratio falls as globulin rises." },
  { a: "alb",   b: "tprot", direction: "positive", kind: "derived", note: "Total protein is albumin plus globulin." },
  { a: "glob",  b: "tprot", direction: "positive", kind: "derived", note: "Total protein is albumin plus globulin." },
  { a: "iron",  b: "isat",  direction: "positive", kind: "derived", note: "Transferrin saturation is serum iron divided by TIBC." },
  { a: "tibc",  b: "isat",  direction: "negative", kind: "derived", note: "Transferrin saturation falls as TIBC rises." },
  { a: "creat", b: "egfr",  direction: "negative", kind: "derived", note: "eGFR is computed inversely from creatinine." },
  { a: "cysc",  b: "egfrc", direction: "negative", kind: "derived", note: "Cystatin C eGFR is computed inversely from cystatin C." },
  { a: "weight",b: "bmi",   direction: "positive", kind: "derived", note: "BMI is weight divided by height squared." },
  { a: "bmi",  b: "whr",   direction: "positive", kind: "physiological", note: "Both reflect adiposity; elevated WHR with normal BMI signals hidden central fat." },
  { a: "whr",  b: "trig",  direction: "positive", kind: "physiological", note: "Central adiposity drives hepatic triglyceride overproduction." },
  { a: "whr",  b: "hdl",   direction: "negative", kind: "physiological", note: "Visceral fat lowers HDL-C through increased hepatic lipase activity." },
  { a: "whr",  b: "glu",   direction: "positive", kind: "physiological", note: "Abdominal fat promotes insulin resistance and raises fasting glucose." },
  { a: "whr",   b: "crp",   direction: "positive", kind: "physiological", note: "Visceral adipose secretes pro-inflammatory cytokines, chronically elevating CRP." },
  { a: "whr",   b: "sbp",   direction: "positive", kind: "physiological", note: "Central adiposity raises blood pressure via renin-angiotensin activation and sympathetic tone." },
  { a: "whr",   b: "ins",   direction: "positive", kind: "physiological", note: "Visceral fat releases free fatty acids impairing hepatic and peripheral insulin signalling." },
  { a: "whtr",  b: "whr",   direction: "positive", kind: "physiological", note: "Both measure central adiposity; WHtR normalises for height, WHR for hip size." },
  { a: "whtr",  b: "bmi",   direction: "positive", kind: "physiological", note: "WHtR and BMI both rise with adiposity; WHtR better detects central fat at extremes of height." },
  { a: "whtr",  b: "trig",  direction: "positive", kind: "physiological", note: "Abdominal visceral fat drives hepatic triglyceride overproduction and elevates serum levels." },
  { a: "whtr",  b: "hdl",   direction: "negative", kind: "physiological", note: "Central adiposity upregulates hepatic lipase, lowering HDL-C and reverse cholesterol transport." },
  { a: "whtr",  b: "glu",   direction: "positive", kind: "physiological", note: "Abdominal fat drives insulin resistance, raising fasting glucose independent of total body weight." },
  { a: "whtr",  b: "sbp",   direction: "positive", kind: "physiological", note: "Central adiposity activates the renin-angiotensin-aldosterone system, raising blood pressure." },
  { a: "whtr",  b: "crp",   direction: "positive", kind: "physiological", note: "Visceral adipose tissue secretes IL-6 and TNF-α, chronically elevating CRP." },
  { a: "urea",  b: "buncr", direction: "positive", kind: "derived", note: "The BUN/creatinine ratio rises with urea." },
  { a: "creat", b: "buncr", direction: "negative", kind: "derived", note: "The BUN/creatinine ratio falls as creatinine rises." },

  // Physiological positive
  { a: "ldl",   b: "apob",  direction: "positive", kind: "physiological", note: "ApoB counts the same atherogenic particles LDL measures." },
  { a: "ldl",   b: "tc",    direction: "positive", kind: "physiological", note: "LDL is the largest component of total cholesterol." },
  { a: "trig",  b: "glu",   direction: "positive", kind: "physiological", note: "Both rise with insulin resistance." },
  { a: "trig",  b: "ins",   direction: "positive", kind: "physiological", note: "Both rise with insulin resistance." },
  { a: "hba1c", b: "glu",   direction: "positive", kind: "physiological", note: "HbA1c reflects average glucose over ~3 months." },
  { a: "ins",   b: "hba1c", direction: "positive", kind: "physiological", note: "Both rise with worsening glycaemic control." },
  { a: "crp",   b: "esr",   direction: "positive", kind: "physiological", note: "Both rise with systemic inflammation." },
  { a: "crp",   b: "fer",   direction: "positive", kind: "physiological", note: "Ferritin is an acute-phase reactant and rises with inflammation." },
  { a: "crp",   b: "wbc",   direction: "positive", kind: "physiological", note: "Both rise during infection and acute inflammation." },
  { a: "ast",   b: "alt",   direction: "positive", kind: "physiological", note: "Both rise together in hepatocellular liver injury." },
  { a: "ggt",   b: "alt",   direction: "positive", kind: "physiological", note: "Both rise with fatty liver and alcohol load." },
  { a: "urea",  b: "creat", direction: "positive", kind: "physiological", note: "Both rise as kidney clearance falls." },
  { a: "creat", b: "cysc",  direction: "positive", kind: "physiological", note: "Both rise as kidney filtration declines." },
  { a: "na",    b: "osm",   direction: "positive", kind: "physiological", note: "Sodium is the main driver of serum osmolality." },
  { a: "fer",   b: "iron",  direction: "positive", kind: "physiological", note: "Both reflect overall iron availability." },
  { a: "bmi",   b: "sbp",   direction: "positive", kind: "physiological", note: "Higher body mass tends to raise blood pressure." },
  { a: "bmi",   b: "trig",  direction: "positive", kind: "physiological", note: "Both rise within the metabolic-syndrome cluster." },
  { a: "bmi",   b: "ua",    direction: "positive", kind: "physiological", note: "Uric acid tends to rise with body mass." },
  { a: "sbp",   b: "dbp",   direction: "positive", kind: "physiological", note: "Systolic and diastolic pressures usually move together." },
  { a: "mcv",   b: "mch",   direction: "positive", kind: "physiological", note: "Red-cell size and haemoglobin content track together." },

  // Physiological negative
  { a: "hdl",  b: "trig",  direction: "negative", kind: "physiological", note: "HDL classically falls as triglycerides rise." },
  { a: "iron", b: "tibc",  direction: "negative", kind: "physiological", note: "TIBC rises when iron is low — a key iron-deficiency signal." },
  { a: "fer",  b: "tibc",  direction: "negative", kind: "physiological", note: "TIBC rises as iron stores fall." },
  { a: "tsh",  b: "ft4",   direction: "negative", kind: "physiological", note: "Pituitary feedback: TSH rises as thyroid hormone falls." },
  { a: "homo", b: "vb12",  direction: "negative", kind: "physiological", note: "Homocysteine rises when B12 is deficient." },
  { a: "homo", b: "fol",   direction: "negative", kind: "physiological", note: "Homocysteine rises when folate is deficient." },
  { a: "amh",  b: "fsh",   direction: "negative", kind: "physiological", note: "As ovarian reserve declines, AMH falls and FSH rises." },
  { a: "alb",  b: "crp",   direction: "negative", kind: "physiological", note: "Albumin is a negative acute-phase reactant — it drops as CRP rises." },

  // ── Nutrients, Vitamins & Minerals — new correlations ────────────────────────
  { a: "ca",   b: "cca",  direction: "positive", kind: "derived",       note: "Corrected calcium adjusts serum calcium for albumin level; hypoalbuminaemia falsely lowers measured total calcium." },
  { a: "ca",   b: "alb",  direction: "negative", kind: "physiological", note: "Low albumin reduces measured total calcium; corrected calcium adds 0.02 mmol/L per g/L fall in albumin." },
  { a: "ca",   b: "vd",   direction: "positive", kind: "physiological", note: "Vitamin D drives intestinal calcium absorption; deficiency causes hypocalcaemia and secondary hyperparathyroidism." },
  { a: "ca",   b: "phos", direction: "negative", kind: "physiological", note: "Calcium and phosphate maintain reciprocal balance; their product is tightly regulated to prevent soft-tissue calcification." },
  { a: "cca",  b: "alb",  direction: "negative", kind: "derived",       note: "Corrected calcium is algebraically derived from serum albumin; each 1 g/L fall in albumin lowers measured calcium 0.02 mmol/L." },
  { a: "vd",   b: "phos", direction: "positive", kind: "physiological", note: "Vitamin D promotes renal phosphate reabsorption; deficiency causes hypophosphataemia, contributing to osteomalacia." },
  { a: "vd",   b: "mg",   direction: "positive", kind: "physiological", note: "Magnesium is required for renal vitamin D activation; hypomagnesaemia impairs 25-OH to 1,25-OH conversion." },
  { a: "vd",   b: "fer",  direction: "positive", kind: "physiological", note: "Vitamin D and iron deficiency frequently coexist; iron is required for the hydroxylase enzymes that activate vitamin D." },
  { a: "trf",  b: "tibc", direction: "positive", kind: "derived",       note: "Transferrin is the principal protein measured by TIBC; transferrin concentration directly determines total iron-binding capacity." },
  { a: "trf",  b: "iron", direction: "positive", kind: "physiological", note: "Transferrin transports iron in plasma; the proportion of transferrin bound to iron equals the iron-saturation percentage." },
  { a: "vb12", b: "fol",  direction: "positive", kind: "physiological", note: "B12 and folate cooperate in one-carbon metabolism; deficiency of either produces megaloblastic anaemia with elevated homocysteine." },

  // ── Blood Health — new correlations ──────────────────────────────────────────
  { a: "hgb",  b: "hct",      direction: "positive", kind: "derived",       note: "Haematocrit ≈ 3 × haemoglobin; both fall in anaemia and rise in polycythaemia, tracking the same red-cell mass." },
  { a: "hgb",  b: "rbc",      direction: "positive", kind: "physiological", note: "Haemoglobin is carried inside red blood cells; RBC count and Hgb fall together in most types of anaemia." },
  { a: "rdw",  b: "fer",      direction: "negative", kind: "physiological", note: "Iron depletion causes anisocytosis before frank anaemia appears; rising RDW with low ferritin is the earliest iron-deficiency pattern." },
  { a: "rdw",  b: "vb12",     direction: "negative", kind: "physiological", note: "B12 deficiency produces macrocytes of varying size; elevated RDW with low B12 indicates a megaloblastic haematopoietic process." },
  { a: "neut", b: "neut_pct", direction: "positive", kind: "derived",       note: "Neutrophil absolute count and percentage represent the same population; absolute count is more clinically actionable in neutropenia." },
  { a: "lymph",b: "lymph_pct",direction: "positive", kind: "derived",       note: "Lymphocyte absolute count and percentage track the same cells; absolute count is preferred for lymphopenia assessment." },
  { a: "mono", b: "mono_pct", direction: "positive", kind: "derived",       note: "Monocyte count and percentage represent the same population; absolute count matters in monocytosis and bone-marrow evaluation." },
  { a: "eosi", b: "eosi_pct", direction: "positive", kind: "derived",       note: "Eosinophil count and percentage both indicate eosinophilia; absolute count is preferred for allergy and parasite-load monitoring." },
  { a: "baso", b: "baso_pct", direction: "positive", kind: "derived",       note: "Basophil count and percentage represent the same population; marked basophilia raises suspicion for myeloproliferative neoplasm." },
  { a: "wbc",  b: "neut",     direction: "positive", kind: "physiological", note: "Neutrophils comprise 50–70% of WBC; neutrophilia drives most elevated white-cell counts seen in bacterial infection." },
  { a: "wbc",  b: "lymph",    direction: "positive", kind: "physiological", note: "Lymphocytes are the second largest WBC fraction; lymphocytosis shifts WBC upward in viral infections and lymphoid malignancy." },

  // ── Liver Health — new correlations ──────────────────────────────────────────
  { a: "alp",  b: "ggt",  direction: "positive", kind: "physiological", note: "GGT elevation confirms hepatic origin of raised ALP; isolated ALP without GGT rise points to bone, not liver." },
  { a: "alp",  b: "bili", direction: "positive", kind: "physiological", note: "Both elevated in obstructive cholestasis; conjugated bilirubin accumulates when bile flow is blocked at duct or canalicular level." },
  { a: "alt",  b: "bili", direction: "positive", kind: "physiological", note: "Hepatocellular damage impairs bilirubin conjugation; jaundice appears when processing capacity is overwhelmed by extensive liver-cell loss." },
  { a: "fib4", b: "alt",  direction: "positive", kind: "derived",       note: "FIB-4 score uses ALT as a direct numerical input; elevated ALT inflates FIB-4, reflecting hepatic inflammatory and fibrotic activity." },
  { a: "fib4", b: "ast",  direction: "positive", kind: "derived",       note: "AST is a FIB-4 component; AST:ALT ratio >1 combined with elevated FIB-4 suggests advanced hepatic fibrosis or cirrhosis." },
  { a: "fib4", b: "plt",  direction: "negative", kind: "derived",       note: "Platelet count is a FIB-4 input; thrombocytopenia in cirrhosis drives FIB-4 upward, marking progression to advanced fibrosis." },

  // ── Kidney Health — new correlations ─────────────────────────────────────────
  { a: "egfr", b: "egfrc", direction: "positive", kind: "physiological", note: "Both estimate glomerular filtration rate; eGFRc (cystatin C) is more accurate in muscle-wasting states where creatinine underestimates GFR." },
  { a: "ualb", b: "creat", direction: "positive", kind: "derived",       note: "Urine albumin-to-creatinine ratio uses both; ACR corrects for urine concentration, making spot-sample albuminuria reliable." },
  { a: "ualb", b: "egfr",  direction: "negative", kind: "physiological", note: "Low eGFR and high albuminuria are the two pillars of CKD staging; together they predict renal and cardiovascular outcomes." },
  { a: "ucr",  b: "creat", direction: "positive", kind: "physiological", note: "Urine creatinine reflects tubular secretion; comparison with serum creatinine helps assess both glomerular filtration and tubular function." },

  // ── Hormonal Health — new correlations ───────────────────────────────────────
  { a: "tsh",   b: "tpoab", direction: "positive", kind: "physiological", note: "TPO antibodies attack thyroid peroxidase, impairing hormone synthesis and driving compensatory TSH elevation in autoimmune hypothyroidism." },
  { a: "tpoab", b: "tgab",  direction: "positive", kind: "physiological", note: "Both thyroid autoantibodies coexist in Hashimoto's thyroiditis; TPO Ab is more sensitive while TgAb confirms autoimmune aetiology." },
  { a: "e2",    b: "lh",    direction: "positive", kind: "physiological", note: "Rising estradiol in the follicular phase triggers the LH surge, inducing ovulation at mid-cycle via positive feedback." },
  { a: "e2",    b: "prog",  direction: "negative", kind: "physiological", note: "Estradiol dominates the follicular phase; progesterone dominates the luteal phase — together they map the full menstrual cycle." },
  { a: "lh",    b: "fsh",   direction: "positive", kind: "physiological", note: "LH and FSH are pituitary gonadotropins that coordinate follicular maturation, ovulation, and corpus luteum function." },
  { a: "amh",   b: "e2",    direction: "negative", kind: "physiological", note: "Low AMH signals diminished ovarian reserve; oestradiol may paradoxically rise early as FSH drives fewer remaining follicles harder." },

  // ── Metabolic Health — new correlations ──────────────────────────────────────
  { a: "bmi",   b: "glu",   direction: "positive", kind: "physiological", note: "Excess adiposity drives insulin resistance; fasting glucose rises progressively with increasing BMI within the metabolic syndrome phenotype." },
  { a: "bmi",   b: "ins",   direction: "positive", kind: "physiological", note: "Obesity promotes compensatory hyperinsulinaemia as peripheral tissue sensitivity falls — the hallmark of early insulin resistance." },
  { a: "bmi",   b: "hba1c", direction: "positive", kind: "physiological", note: "Adiposity correlates with glycated haemoglobin; each unit BMI increase raises HbA1c risk via progressive insulin resistance." },

  // ── Heart Health — new correlations ──────────────────────────────────────────
  { a: "lpa",   b: "ldl",   direction: "positive", kind: "physiological", note: "Lp(a) adds independent cardiovascular risk beyond LDL; both elevated together substantially increase atherosclerotic event probability." },
  { a: "lpa",   b: "tc",    direction: "positive", kind: "physiological", note: "Lp(a) contributes to total cholesterol burden; its atherogenic impact per unit exceeds LDL, especially above 50 mg/dL." },

  // ── Inflammation & Immunity — new correlations ────────────────────────────────
  { a: "rf",    b: "esr",   direction: "positive", kind: "physiological", note: "Rheumatoid factor and ESR both rise in active rheumatoid arthritis; persistent RF with high ESR indicates seropositive inflammatory disease." },
  { a: "rf",    b: "crp",   direction: "positive", kind: "physiological", note: "Both elevated in inflammatory arthritis; CRP tracks acute disease activity while RF confirms seropositive status and joint-destruction risk." },

  // ── Cancer Screening — new correlations ──────────────────────────────────────
  { a: "ca125", b: "e2",    direction: "positive", kind: "physiological", note: "CA-125 is elevated in endometriosis; estradiol drives ectopic endometrial lesion growth, linking ovarian hormone level to tumour marker." },

  // ── Cross-category — new correlations ────────────────────────────────────────
  { a: "ua",    b: "creat", direction: "positive", kind: "physiological", note: "Uric acid and creatinine both accumulate in renal impairment; rising creatinine with hyperuricaemia confirms declining renal clearance capacity." },

  // ── Viral Studies — correlations ──────────────────────────────────────────────
  { a: "vdrl",  b: "rpr",   direction: "positive", kind: "physiological", note: "Both non-treponemal syphilis screens detect cardiolipin antibodies; titres rise with active infection and fall with treatment." },
  { a: "vdrl",  b: "tpab",  direction: "positive", kind: "physiological", note: "VDRL screens for syphilis; TP Ab confirms true positives, distinguishing syphilis from biological false-positive reactions." },
  { a: "rpr",   b: "tpab",  direction: "positive", kind: "physiological", note: "RPR is the initial screen; TP Ab confirms syphilis diagnosis, ruling out false positives from lupus or pregnancy." },
  { a: "vdrl",  b: "crp",   direction: "positive", kind: "physiological", note: "Active syphilis drives systemic inflammation; elevated CRP may accompany reactive VDRL in secondary or tertiary disease." },
  { a: "vdrl",  b: "esr",   direction: "positive", kind: "physiological", note: "Spirochaetal infection elevates acute-phase proteins; raised ESR correlates with active syphilis, especially secondary-stage disease." },
  { a: "hbsag", b: "hbsab", direction: "negative", kind: "physiological", note: "HBsAg and HBsAb are mutually exclusive; protective antibody eliminates surface antigen — coexistence only in a rare serological window." },
  { a: "hbsag", b: "hbcab", direction: "positive", kind: "physiological", note: "HBcAb confirms HBsAg as true HBV infection; HBcAb positive with HBsAg negative suggests resolved or occult hepatitis B." },
  { a: "hbsab", b: "hbcab", direction: "positive", kind: "physiological", note: "Both positive indicates resolved past Hepatitis B with natural immunity, distinct from vaccine immunity where only HBsAb is present." },
  { a: "hbsag", b: "alt",   direction: "positive", kind: "physiological", note: "Active HBV infection causes hepatocellular inflammation; ALT elevation directly reflects liver-injury severity in HBsAg-positive patients." },
  { a: "hbsag", b: "ast",   direction: "positive", kind: "physiological", note: "HBV-driven hepatocellular damage elevates AST; AST:ALT ratio above 2:1 suggests transition from acute to chronic hepatitis B." },
  { a: "hcvab", b: "alt",   direction: "positive", kind: "physiological", note: "Chronic HCV infection causes persistent liver inflammation; elevated ALT in HCV Ab-positive patients suggests ongoing viral replication." },
  { a: "hcvab", b: "hbsag", direction: "positive", kind: "physiological", note: "HBV/HCV coinfection accelerates liver fibrosis; reactive HCV Ab patients should always be screened for concurrent Hepatitis B." },
];

/** Panels that include a given biomarker. */
export function panelsFor(id: string): Panel[] {
  return PANELS.filter(p => p.biomarkerIds.includes(id));
}

/** Correlations touching a biomarker, normalised so `other` is the partner marker. */
export function correlationsFor(id: string): {
  other: string;
  direction: Correlation["direction"];
  kind: Correlation["kind"];
  note: string;
}[] {
  const out: { other: string; direction: Correlation["direction"]; kind: Correlation["kind"]; note: string }[] = [];
  for (const c of CORRELATIONS) {
    if (c.a === id)      out.push({ other: c.b, direction: c.direction, kind: c.kind, note: c.note });
    else if (c.b === id) out.push({ other: c.a, direction: c.direction, kind: c.kind, note: c.note });
  }
  return out;
}

// ── Relationship axes — biological-system clusters ────────────────────────────
//
// The cross-system insight stage reasons cluster-first. Each axis lists the markers,
// symptoms, profile fields, and life-event kinds that activate it. computeActiveAxes()
// (lib/relationshipAxes.ts) filters to axes that have ≥1 present biomarker or symptom.
export const RELATIONSHIP_AXES: RelationshipAxis[] = [
  {
    id: "cardio_metabolic",
    name: "Cardiometabolic",
    description: "Lipids, glucose handling, adiposity, and blood pressure — the classic metabolic-syndrome cluster.",
    biomarkerIds: ["tc", "ldl", "hdl", "trig", "apob", "lpa", "glu", "hba1c", "ins", "homa", "bmi", "whr", "whtr", "70cb687e-8c24-4c42-a004-7ea4d1c4b4f3", "sbp", "dbp", "ratio", "tghdl", "ua"],
    biomarkerNames: ["Hip Circumference", "Weight"],
    profileFields: ["familyHistory"],
  },
  {
    id: "cardio_brain",
    name: "Cardiovascular–Brain",
    description: "Atherogenic burden, central adiposity, pressure, and glycaemic load driving long-term vascular brain-aging risk.",
    biomarkerIds: ["ldl", "apob", "lpa", "sbp", "dbp", "hba1c", "homo", "whr", "whtr", "70cb687e-8c24-4c42-a004-7ea4d1c4b4f3"],
    profileFields: ["familyHistory", "age"],
  },
  {
    id: "metabolic_liver",
    name: "Metabolic–Liver",
    description: "Insulin-resistance markers crossing into hepatic enzymes — fatty-liver and metabolic-liver disease pattern.",
    biomarkerIds: ["alt", "ast", "ggt", "trig", "glu", "hba1c", "ins", "bmi", "whr", "whtr", "70cb687e-8c24-4c42-a004-7ea4d1c4b4f3", "fib4"],
    lifeEventKinds: ["medication", "supplement", "condition"],
  },
  {
    id: "metabolic_kidney",
    name: "Metabolic–Kidney",
    description: "Glycaemic and blood-pressure load crossing into filtration markers — diabetic / hypertensive kidney risk.",
    biomarkerIds: ["egfr", "egfrc", "creat", "cysc", "ualb", "ucr", "glu", "hba1c", "sbp", "dbp", "na", "k"],
  },
  {
    id: "hormonal_fertility",
    name: "Hormonal–Fertility",
    description: "Cycle hormones, ovarian reserve, androgens, and SHBG — weighted by cycle context, contraception, and fertility goal. Broad fallback; more specific axes (androgen_metabolic_reproductive, prolactin_thyroid_reproductive, hormone_binding_shbg) provide deeper reasoning.",
    biomarkerIds: ["amh", "fsh", "lh", "e2", "prog", "tsh", "ft4", "ft3", "tpoab", "testo", "dheas", "shbg", "prolactin"],
    profileFields: ["cycleRegularity", "fertilityGoal", "contraception", "lifeStage"],
    cyclePhases: ["Follicular", "Luteal", "Ovulation", "Menstruation", "IVF stim", "Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester"],
    biomarkerNames: ["Free Testosterone", "AFC", "Antral Follicle Count"],
  },
  {
    id: "hormonal_bone",
    name: "Hormonal–Bone",
    description: "Oestrogen status plus mineral/vitamin D axis driving bone-loss trajectory in perimenopause and beyond.",
    biomarkerIds: ["e2", "vd", "ca", "cca", "phos", "mg", "alp"],
    profileFields: ["lifeStage", "familyHistory"],
  },
  {
    id: "thyroid_metabolic",
    name: "Thyroid–Lipid–Metabolic",
    description: "Thyroid status influencing lipid and metabolic patterns; subclinical hypothyroidism raises LDL and can mimic metabolic syndrome. Hyperthyroidism lowers cholesterol and raises heart rate.",
    biomarkerIds: ["tsh", "ft4", "ft3", "tpoab", "tgab", "ldl", "tc", "trig", "apob", "hdl"],
    symptomKeys: ["fatigue", "weight_change", "cold_intolerance", "constipation", "palpitations"],
  },
  {
    id: "thyroid_reproductive",
    name: "Thyroid–Reproductive",
    description: "Thyroid dysfunction affecting cycle regularity, ovulation, and fertility timing. Both hypo- and hyperthyroidism can cause anovulation; TSH optimisation is a first-line fertility step.",
    biomarkerIds: ["tsh", "ft4", "ft3", "tpoab", "prolactin", "fsh", "lh", "e2"],
    profileFields: ["cycleRegularity", "fertilityGoal"],
    cyclePhases: ["Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester"],
  },
  {
    id: "blood_iron_energy",
    name: "Iron–Energy",
    description: "Iron stores and transport plus red-cell indices, weighted by menstrual loss and fatigue.",
    biomarkerIds: ["fer", "iron", "trf", "tibc", "isat", "hgb", "hct", "mcv", "mch", "rdw"],
    symptomKeys: ["fatigue", "heavy_periods"],
    profileFields: ["periodHeaviness"],
  },
  {
    id: "blood_b12_folate",
    name: "B12–Folate",
    description: "B12, folate, and downstream homocysteine; macrocytic anaemia and pre-conception folate context.",
    biomarkerIds: ["vb12", "fol", "mcv", "homo", "hgb"],
    profileFields: ["fertilityGoal"],
  },
  {
    id: "inflammation_immune",
    name: "Inflammation & Immunity",
    description: "Acute-phase reactants and white-cell differentials — infection, autoimmune, allergy, or systemic inflammatory burden. Use cbc_immune_differential for CBC-specific reasoning and platelet_inflammation_iron for platelet context.",
    biomarkerIds: ["crp", "esr", "wbc", "neut", "lymph", "mono", "eosi", "baso", "plt", "fer", "rf", "alb", "glob"],
    symptomKeys: ["allergy", "eczema", "asthma", "fatigue", "fever"],
    lifeEventKinds: ["condition", "medication"],
  },
  {
    id: "inflammation_cardio",
    name: "Inflammation–Cardiovascular",
    description: "Inflammatory load amplifying atherogenic and insulin-resistance risk; central adiposity is a key driver.",
    biomarkerIds: ["crp", "apob", "ldl", "lpa", "ins", "sbp", "whr", "whtr", "70cb687e-8c24-4c42-a004-7ea4d1c4b4f3"],
  },
  {
    id: "nutrient_bone",
    name: "Nutrient–Bone",
    description: "Vitamin D, calcium, phosphate, magnesium — the bone-mineral axis independent of hormonal status.",
    biomarkerIds: ["vd", "ca", "cca", "phos", "mg", "alp"],
  },
  {
    id: "liver_medication_supplement_safety",
    name: "Liver / Medication & Supplement Safety",
    description: "Liver enzymes, kidney function, and electrolytes weighed against active medications and supplements. Covers hepatotoxic drug monitoring, potassium-altering agents (ACEi/ARB, spironolactone), NSAIDs + kidney, and supplement interactions.",
    biomarkerIds: ["alt", "ast", "ggt", "bili", "alp", "fib4", "egfr", "creat", "k", "na", "inr"],
    biomarkerNames: ["INR", "International Normalised Ratio"],
    lifeEventKinds: ["medication", "supplement"],
  },
  {
    id: "urine_kidney_metabolic",
    name: "Urine–Kidney–Metabolic",
    description: "Urine dipstick and ACR cross-checked with serum filtration and glycaemic markers.",
    biomarkerIds: ["uprot", "ualb", "uglu", "uerythro", "uwbc_u", "egfr", "creat", "hba1c"],
  },
  {
    id: "cancer_screening_context",
    name: "Cancer-screening Context",
    description: "Tumour markers in their clinical context — interpret with care; nonspecific markers don't imply cancer. PSA, CA-125, CEA, AFP, and CA19-9 all require clinical context, symptoms, imaging, and rate-of-rise to be interpretable.",
    biomarkerIds: ["ca125", "psa"],
    biomarkerNames: ["CEA", "AFP", "CA19-9", "CA15-3", "Free PSA"],
    profileFields: ["age", "familyHistory"],
    symptomKeys: ["urinary_symptoms", "pelvic_pain"],
    lifeEventKinds: ["condition"],
  },
  // ── New axes added in Stage 2 expansion ─────────────────────────────────────

  // ── Metabolic / cardiovascular / liver / kidney ───────────────────────────
  {
    id: "lipid_liver_biliary",
    name: "Lipid–Liver–Biliary",
    description: "Lipids, liver enzymes, and biliary markers together — connects metabolic liver disease, cholestatic patterns, and thyroid as a competing explanation for lipid changes.",
    biomarkerIds: ["ldl", "hdl", "trig", "apob", "tc", "alt", "ast", "ggt", "alp", "bili", "tsh", "ft4"],
    lifeEventKinds: ["medication", "supplement"],
  },
  {
    id: "fibrosis_risk_triage",
    name: "Liver Fibrosis Risk Triage",
    description: "FIB-4-based triage: age, AST, ALT, and platelet count. Low platelets combined with elevated AST/ALT suggests bridging fibrosis risk. Interpret cautiously — platelet and enzyme changes from other causes can distort the score.",
    biomarkerIds: ["alt", "ast", "plt", "alb", "bili", "ggt", "fib4"],
    lifeEventKinds: ["condition", "medication"],
    kind: "validity",
  },
  {
    id: "uric_acid_cardio_renal_metabolic",
    name: "Uric Acid–Cardiorenal–Metabolic",
    description: "Uric acid in context of kidney function, blood pressure, triglycerides, and metabolic syndrome. Elevated uric acid reflects impaired renal excretion and/or metabolic excess.",
    biomarkerIds: ["ua", "egfr", "creat", "sbp", "dbp", "trig", "glu", "hba1c", "ins", "bmi", "whr"],
    biomarkerNames: ["Gout History"],
    profileFields: ["familyHistory"],
  },
  {
    id: "electrolyte_kidney_medication",
    name: "Electrolyte–Kidney–Medication",
    description: "Sodium, potassium, bicarbonate, and kidney function — particularly relevant when diuretics, ACE inhibitors, ARBs, SGLT2 inhibitors, or NSAIDs are active. Potassium + kidney + medication is a safety triangle.",
    biomarkerIds: ["na", "k", "cl", "co2", "osm", "egfr", "creat", "urea", "sbp", "dbp"],
    lifeEventKinds: ["medication"],
  },
  {
    id: "glucose_context_validity",
    name: "Glucose Interpretation Validity",
    description: "Flags when HbA1c or glucose results may be less reliable: iron deficiency/anaemia distorts HbA1c via RBC turnover; steroid medications raise glucose; non-fasting timing affects insulin/glucose interpretation; pregnancy changes reference ranges.",
    biomarkerIds: ["hba1c", "glu", "ins", "homa", "fer", "hgb", "mcv", "rdw"],
    lifeEventKinds: ["medication", "condition"],
    profileFields: ["lifeStage"],
    cyclePhases: ["Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester"],
    kind: "validity",
  },

  // ── Hormonal / reproductive ───────────────────────────────────────────────
  {
    id: "androgen_metabolic_reproductive",
    name: "Androgen–Metabolic–Reproductive",
    description: "PCOS and androgen excess bridge: testosterone, DHEA-S, SHBG, LH:FSH ratio, insulin resistance, and metabolic markers. Covers ovarian vs adrenal androgen direction, low SHBG as metabolic risk amplifier, and cycle impact.",
    biomarkerIds: ["testo", "dheas", "shbg", "lh", "fsh", "amh", "ins", "homa", "glu", "hba1c", "trig", "hdl", "bmi", "whr"],
    biomarkerNames: ["Free Testosterone", "Androstenedione", "Free Androgen Index"],
    symptomKeys: ["hirsutism", "acne", "hair_loss", "cycle_irregular"],
    profileFields: ["cycleRegularity", "fertilityGoal"],
  },
  {
    id: "hormone_binding_shbg",
    name: "SHBG & Hormone Binding",
    description: "SHBG bridges metabolic, thyroid, liver, and androgen interpretation. Low SHBG in insulin resistance inflates free androgens even when total testosterone looks normal; high SHBG from OCP or thyroid disease suppresses free hormone bioavailability.",
    biomarkerIds: ["shbg", "testo", "e2", "ins", "glu", "hba1c", "tsh", "ft4", "alt", "ast", "bmi"],
    lifeEventKinds: ["medication"],
    kind: "validity",
  },
  {
    id: "prolactin_thyroid_reproductive",
    name: "Prolactin–Thyroid–Reproductive",
    description: "Prolactin in context of thyroid and reproductive function. Hypothyroidism causes secondary hyperprolactinaemia. Hyperprolactinaemia causes anovulation and irregular cycles. Both must be excluded before a PCOS diagnosis.",
    biomarkerIds: ["prolactin", "tsh", "ft4", "ft3", "tpoab", "fsh", "lh", "e2", "prog"],
    symptomKeys: ["galactorrhea", "amenorrhea", "cycle_irregular", "headache"],
    profileFields: ["cycleRegularity", "fertilityGoal", "contraception"],
    cyclePhases: ["Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester"],
    lifeEventKinds: ["medication"],
  },
  {
    id: "adrenal_androgen_axis",
    name: "Adrenal–Androgen",
    description: "Adrenal contribution to androgen excess: DHEA-S, androstenedione, and 17-OHP in context of virilization symptoms and cycle irregularity. Distinguishes ovarian from adrenal androgen source. Nonclassic CAH screening context via 17-OHP.",
    biomarkerIds: ["dheas", "testo", "shbg"],
    biomarkerNames: ["Androstenedione", "17-OHP", "17-Hydroxyprogesterone", "17-OH Progesterone"],
    symptomKeys: ["hirsutism", "acne", "hair_loss", "virilization", "cycle_irregular"],
  },
  {
    id: "hpa_stress_metabolic",
    name: "HPA Axis–Stress–Metabolic",
    description: "Cortisol and DHEA-S in context of metabolic and stress markers. Cortisol timing caveat is essential. Elevated cortisol raises glucose and blood pressure; suppressed cortisol with steroid use is a safety flag.",
    biomarkerIds: ["dheas", "glu", "ins", "hba1c", "trig", "sbp", "dbp", "na", "k"],
    biomarkerNames: ["Cortisol", "Morning Cortisol"],
    symptomKeys: ["fatigue", "weight_change", "sleep_poor", "burnout"],
    lifeEventKinds: ["medication", "condition"],
    kind: "validity",
  },
  {
    id: "female_longevity_transition",
    name: "Female Longevity Transition",
    description: "Perimenopause to menopause transition linking declining oestrogen with cardiometabolic and bone risk. AMH/FSH reserve context, lipid changes, and bone mineral density converge in this window.",
    biomarkerIds: ["fsh", "lh", "e2", "amh", "ldl", "apob", "lpa", "hba1c", "trig", "vd", "ca", "cca"],
    profileFields: ["lifeStage", "familyHistory", "age"],
    cyclePhases: ["Menstruation"],
    symptomKeys: ["hot_flashes", "night_sweats", "cycle_irregular", "fatigue"],
  },
  {
    id: "reproductive_timing_validity",
    name: "Reproductive Marker Timing Validity",
    description: "Flags results that are uninterpretable without correct cycle timing: FSH on cycle day 2–5 only, progesterone in luteal phase only, LH near ovulation, oestradiol context-dependent. Prevents misleading fertility conclusions from off-timing draws.",
    biomarkerIds: ["fsh", "lh", "e2", "prog", "amh", "prolactin"],
    profileFields: ["cycleRegularity", "contraception", "fertilityGoal"],
    cyclePhases: ["Follicular", "Luteal", "Ovulation", "Menstruation"],
    kind: "validity",
  },

  // ── Blood / immune / nutrients ───────────────────────────────────────────
  {
    id: "anemia_morphology_axis",
    name: "Anaemia Morphology & Cause",
    description: "RBC morphology indices (MCV, MCH, RDW) cross-referenced with iron, B12/folate, kidney function, inflammation, and blood loss. Distinguishes iron-deficiency, B12/folate, thalassaemia trait, chronic disease, and haemolytic patterns.",
    biomarkerIds: ["hgb", "hct", "rbc", "mcv", "mch", "mchc", "rdw", "fer", "iron", "isat", "vb12", "fol", "homo", "crp", "egfr", "creat"],
    biomarkerNames: ["Reticulocytes", "Reticulocyte Count"],
    symptomKeys: ["fatigue", "heavy_periods", "breathlessness"],
    profileFields: ["periodHeaviness", "fertilityGoal", "ethnicity"],
  },
  {
    id: "cbc_immune_differential",
    name: "CBC Immune Differential",
    description: "White-cell differential subtypes — neutrophilia (bacterial/stress), lymphopenia (viral/stress/steroid), eosinophilia (allergy/parasite/medication), monocytosis (chronic infection/inflammatory), basophilia (myeloproliferative/allergy).",
    biomarkerIds: ["wbc", "neut", "neut_pct", "lymph", "lymph_pct", "mono", "mono_pct", "eosi", "eosi_pct", "baso", "baso_pct", "crp"],
    symptomKeys: ["allergy", "eczema", "asthma", "fever", "infection_recent"],
    lifeEventKinds: ["medication", "condition"],
  },
  {
    id: "platelet_inflammation_iron",
    name: "Platelet–Inflammation–Iron",
    description: "Platelet count interpreted with iron status, CRP, and liver markers. Reactive thrombocytosis in iron deficiency or inflammation is benign; thrombocytopenia in liver disease (low platelets + FIB-4) flags fibrosis risk.",
    biomarkerIds: ["plt", "mpv", "fer", "iron", "crp", "esr", "wbc", "alt", "ast", "fib4"],
    lifeEventKinds: ["medication", "condition"],
  },
  {
    id: "protein_inflammation_liver_kidney",
    name: "Protein–Inflammation–Liver–Kidney",
    description: "Low albumin differential: inflammation/acute illness (albumin drops with rising CRP), kidney protein loss (albuminuria), liver synthetic failure (enzymes + albumin), or nutritional depletion. Globulin and A/G ratio add immune context.",
    biomarkerIds: ["alb", "tprot", "glob", "agr", "crp", "esr", "alt", "ast", "bili", "alp", "egfr", "creat", "ualb", "ucr"],
  },
  {
    id: "bone_parathyroid_mineral_axis",
    name: "Bone–Parathyroid–Mineral",
    description: "Comprehensive bone-mineral axis including PTH. Low vitamin D + high PTH = secondary hyperparathyroidism. Kidney function changes mineral balance. Menopause context + ALP for bone/liver distinction.",
    biomarkerIds: ["vd", "ca", "cca", "phos", "mg", "alp", "egfr", "creat", "e2"],
    biomarkerNames: ["PTH", "Parathyroid Hormone", "Parathyroid hormone (PTH)"],
    profileFields: ["lifeStage", "familyHistory"],
    lifeEventKinds: ["medication"],
  },
  {
    id: "energy_fatigue_differential",
    name: "Energy & Fatigue Differential",
    description: "Bridges multiple fatigue-causing lab patterns: iron depletion, thyroid dysfunction, B12/folate, vitamin D, inflammation, glycaemic instability, and cortisol. Prevents the app from attributing fatigue to a single cause when multiple contributors are present.",
    biomarkerIds: ["hgb", "fer", "tsh", "ft4", "vb12", "fol", "crp", "glu", "hba1c", "alb"],
    biomarkerNames: ["Cortisol"],
    symptomKeys: ["fatigue", "brain_fog", "sleep_poor", "burnout"],
  },
  {
    id: "inflammation_acute_vs_chronic_validity",
    name: "Acute vs Chronic Inflammation Validity",
    description: "Prevents a single elevated CRP from being framed as chronic inflammatory burden. Recent illness, vaccination, injury, or intense exercise drives acute CRP spikes that are not cardiovascular or immune-burden signals.",
    biomarkerIds: ["crp", "esr", "wbc", "neut", "fer"],
    symptomKeys: ["fever", "infection_recent", "injury_recent"],
    lifeEventKinds: ["condition"],
    kind: "validity",
  },

  // ── Urine / screening / safety ────────────────────────────────────────────
  {
    id: "urine_infection_kidney",
    name: "Urine Infection & Kidney",
    description: "Urine leukocytes, nitrites, RBCs, and protein for UTI-vs-kidney interpretation. Contamination guardrail. Pregnancy UTI escalation context. Blood + protein combined with kidney function markers.",
    biomarkerIds: ["uwbc_u", "urbc_u", "uprot", "usg", "uph", "egfr", "creat"],
    biomarkerNames: ["Nitrites", "Urine Nitrites", "Urine Leucocytes", "Urine Leukocytes", "Urine Bacteria"],
    symptomKeys: ["urinary_symptoms", "pelvic_pain", "fever"],
    profileFields: ["lifeStage"],
    cyclePhases: ["Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester"],
  },
  {
    id: "prostate_psa_context",
    name: "Prostate & PSA Context",
    description: "PSA interpretation: age-specific context, PSA velocity (rate of rise), free:total PSA ratio, and confounders (BPH, prostatitis, recent ejaculation, cycling, procedures). Shared-decision-making framing; no single PSA value is diagnostic.",
    biomarkerIds: ["psa"],
    biomarkerNames: ["Free PSA", "Free Prostate-Specific Antigen", "PSA velocity"],
    symptomKeys: ["urinary_symptoms"],
    profileFields: ["age", "familyHistory"],
    lifeEventKinds: ["condition"],
  },
];

/** Relationship axes that include a given biomarker. */
export function axesFor(biomarkerId: string): RelationshipAxis[] {
  return RELATIONSHIP_AXES.filter(a => a.biomarkerIds.includes(biomarkerId));
}
