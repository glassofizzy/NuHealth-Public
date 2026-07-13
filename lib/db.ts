import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { v4 as uuid } from "uuid";
import { PANELS, CORRELATIONS } from "./biomarkerRelations";
import { BIOMARKER_ALIASES } from "./biomarkerAliases";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH  = process.env.TEST_DB_PATH ?? path.join(DATA_DIR, "biomarkers.db");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, "uploads"), { recursive: true });

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (_db) return _db;
  _db = new Database(DB_PATH);
  _db.pragma("journal_mode = WAL");
  _db.pragma("foreign_keys = ON");
  initSchema(_db);
  return _db;
}

function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT,
      created_at  TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS biomarkers (
      id               TEXT PRIMARY KEY,
      category_id      TEXT REFERENCES categories(id),
      name             TEXT NOT NULL,
      unit             TEXT,
      description      TEXT,
      phase_dependent  INTEGER DEFAULT 0,
      gender_dependent INTEGER DEFAULT 0,
      likely_changes   INTEGER DEFAULT 0,
      created_at       TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reference_ranges (
      id           TEXT PRIMARY KEY,
      biomarker_id TEXT REFERENCES biomarkers(id) ON DELETE CASCADE,
      ref_min      REAL,
      ref_max      REAL,
      optimal_min  REAL,
      optimal_max  REAL,
      ref_text     TEXT,
      gender       TEXT,
      age_min      INTEGER,
      age_max      INTEGER,
      cycle_phase  TEXT,
      label        TEXT
    );

    CREATE TABLE IF NOT EXISTS lab_reports (
      id          TEXT PRIMARY KEY,
      report_date TEXT NOT NULL,
      lab_name    TEXT,
      file_path   TEXT,
      file_hash   TEXT UNIQUE,
      created_at  TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS test_results (
      id           TEXT PRIMARY KEY,
      report_id    TEXT REFERENCES lab_reports(id) ON DELETE CASCADE,
      biomarker_id TEXT REFERENCES biomarkers(id),
      value        REAL NOT NULL,
      status       TEXT,
      cycle_phase  TEXT,
      cycle_day    INTEGER,
      notes        TEXT,
      created_at   TEXT DEFAULT (datetime('now'))
    );

  `);

  migrate(db);
  scheduleBackup(db);
}

// ── Schema migrations ─────────────────────────────────────────────────────────
// Uses PRAGMA user_version as the migration counter.
// Each migration is wrapped in a transaction and idempotent.
// To add a new biomarker / change a range / recategorise:
//   1. Bump SCHEMA_VERSION
//   2. Add `if (v < N) { db.transaction(() => { /* change */ db.pragma('user_version = N'); })(); }`
// Existing test_results are NEVER touched by migrations — values/status are stored
// independently and do not recalculate from reference_ranges after save.

/** Latest migration number. BUMP THIS with every new migration — it gates the
 *  automatic pre-migration backup below, and db.test.ts asserts a fully-migrated
 *  DB lands exactly here, so a migration can't ship without the bump. */
export const SCHEMA_VERSION = 62;

/** GUARDRAIL: the DB holds real health data, and ANY process that opens it
 *  (dev server boot, a stray script) runs pending migrations. Before the first
 *  pending migration mutates anything, snapshot the file. Backup failure ABORTS
 *  the migration — never mutate what we couldn't snapshot. Tests (TEST_DB_PATH)
 *  skip unless they opt in via PREMIGRATION_BACKUP=1. */
function preMigrationBackup(db: Database.Database, fromVersion: number) {
  if (process.env.TEST_DB_PATH && process.env.PREMIGRATION_BACKUP !== "1") return;
  if (fromVersion === 0) return; // brand-new DB — nothing to lose yet
  const dir = path.join(path.dirname(DB_PATH), "backups");
  fs.mkdirSync(dir, { recursive: true });
  db.pragma("wal_checkpoint(TRUNCATE)"); // fold the WAL in so the file copy is complete
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  fs.copyFileSync(DB_PATH, path.join(dir, `pre-migration-v${fromVersion}-${stamp}.db`));
  // Keep the 10 most recent pre-migration snapshots (monthly backups are separate).
  // .db only — opening a snapshot can leave -wal/-shm sidecars beside it.
  const old = fs.readdirSync(dir)
    .filter(f => f.startsWith("pre-migration-") && f.endsWith(".db"))
    .sort().slice(0, -10);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
}

function migrate(db: Database.Database) {
  const v = db.pragma("user_version", { simple: true }) as number;

  if (v < SCHEMA_VERSION) preMigrationBackup(db, v);

  // life_events existed from v0 (it lived in initSchema until C5); migrations 6/43/51/52/53
  // read or ALTER it, so any pre-54 DB — including a fresh one, which runs the full chain —
  // needs the table to exist before they run. Migration 54 archives it; post-54 boots must
  // NOT recreate it, which is why this DDL is gated here instead of living in initSchema.
  if (v < 54) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS life_events (
        id         TEXT PRIMARY KEY,
        parent_id  TEXT REFERENCES life_events(id) ON DELETE SET NULL,
        label      TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date   TEXT,
        kind       TEXT NOT NULL,
        dose       TEXT,
        notes      TEXT
      );
    `);
  }

  if (v < 1) {
    // Migration 1: initial seed.
    // INSERT OR IGNORE for categories/biomarkers — safe on existing DBs with data.
    // INSERT OR REPLACE for reference_ranges — updates ranges if they changed.
    db.transaction(() => {
      seedData(db);
      db.pragma("user_version = 1");
    })();
  }

  if (v < 2) {
    // Migration 2: ApoB reference range correction.
    // Source: Function Health — WARNING threshold is >1.15 g/L (not 1.26).
    // Updates metadata only; existing test_result values/status are snapshots and unchanged.
    db.transaction(() => {
      db.prepare(`UPDATE reference_ranges SET ref_max = 1.15 WHERE biomarker_id = 'apob' AND cycle_phase IS NULL`).run();
      db.pragma("user_version = 2");
    })();
  }

  if (v < 3) {
    // Migration 3: Full reference range audit against NHS, Mayo Clinic, Cleveland Clinic,
    // AASLD, AHA/ACC, Tietz, Endocrine Society, KDIGO, and other authoritative sources.
    // All changes are metadata only — test_result values and statuses are untouched.
    db.transaction(() => {
      const upd = (id: string, col: string, val: number) =>
        db.prepare(`UPDATE reference_ranges SET ${col} = ? WHERE id = ?`).run(val, id);

      // Heart
      upd("ldl_default",   "ref_max",    3.0);   // NHS target <3.0, was 3.4
      upd("hdl_default",   "ref_min",    1.2);   // AHA female threshold, was 1.0
      upd("homo_default",  "ref_max",   15.0);   // Standard upper 15 μmol/L, was 15.4

      // Metabolic
      upd("glu_default",   "ref_min",    3.9);   // WHO lower 3.9 mmol/L, was 4.0

      // Blood/CBC
      upd("mch_default",   "ref_max",   33.0);   // Cleveland Clinic upper 33 pg, was 32
      upd("rdw_default",   "ref_max",   14.5);   // Medscape upper 14.5%, was 14.0
      upd("mpv_default",   "ref_min",    7.5);   // Cleveland Clinic lower 7.5 fL, was 5.6
      upd("mpv_default",   "ref_max",   11.5);   // Cleveland Clinic upper 11.5 fL, was 12.2
      upd("mono_default",  "ref_min",    0.2);   // Medscape lower 0.2 ×10⁹/L, was 0.0
      upd("mono_default",  "optimal_min",0.2);

      // Liver
      upd("alb_default",   "ref_max",   50.0);   // Cleveland Clinic upper 50 g/L, was 52
      upd("bili_default",  "ref_max",   21.0);   // Standard upper 21 μmol/L, was 30
      upd("alt_default",   "ref_max",   35.0);   // AASLD female upper 35 U/L, was 45
      upd("ast_default",   "ref_max",   35.0);   // Female-specific upper 35 U/L, was 40

      // Kidney
      upd("na_default",    "ref_min",  133.0);   // StatPearls lower 133 mmol/L, was 134
      upd("cl_default",    "ref_min",   96.0);   // Cleveland Clinic 96–106, was 101
      upd("cl_default",    "ref_max",  106.0);   //   was 110
      upd("cl_default",    "optimal_min", 100.0);//   was 102
      upd("cl_default",    "optimal_max", 106.0);//   was 108
      upd("co2_default",   "ref_min",   22.0);   // StatPearls normal 22–28, was 19
      upd("urea_default",  "ref_min",    2.5);   // NHS lower 2.5 mmol/L, was 2.8
      upd("urea_default",  "ref_max",    7.8);   // NHS upper 7.8 mmol/L, was 7.6
      upd("creat_default", "ref_min",   45.0);   // NHS female lower 45 μmol/L, was 49
      upd("egfr_default",  "ref_min",   90.0);   // KDIGO normal ≥90, was 60
      upd("egfrc_default", "ref_min",   90.0);   // Same — Cystatin C eGFR, was 60
      upd("ca_default",    "ref_max",    2.6);   // Medscape upper 2.6 mmol/L, was 2.55
      upd("ua_default",    "ref_max",  357.0);   // Tietz female upper 357 μmol/L, was 404
      upd("ualb_default",  "ref_max",   30.0);   // Clinical microalbuminuria threshold, was 20
      upd("rf_default",    "ref_max",   14.0);   // Medscape negative <14 IU/mL, was 20

      // Vitamins & Minerals
      upd("fer_default",   "ref_min",   13.0);   // Quest/Cleveland Clinic female lower, was 4.6
      upd("fer_default",   "ref_max",  150.0);   // Cleveland Clinic female upper, was 204
      upd("trf_default",   "ref_min",    2.0);   // URMC lower 2.0 g/L, was 1.8
      upd("isat_default",  "ref_min",   15.0);   // Medscape female lower 15%, was 12
      upd("mg_default",    "ref_max",    0.95);  // MedlinePlus upper 0.95 mmol/L, was 1.07
      upd("vb12_default",  "ref_min",  148.0);   // NHS deficiency threshold 148 pmol/L, was 138
      upd("fol_default",   "ref_min",   13.5);   // WHO normal lower 13.5 nmol/L, was 7.0
      upd("vd_default",    "ref_min",   30.0);   // Endocrine Society sufficiency ≥30 ng/mL, was 20

      // Hormones
      upd("tsh_default",   "ref_max",    4.5);   // ATA mainstream upper 4.5 mIU/L, was 4.94

      // Phase-specific — Progesterone Luteal optimal min
      upd("prog_Luteal",   "optimal_min", 16.0); // NHS ovulation threshold 16 nmol/L, was 10

      db.pragma("user_version = 3");
    })();
  }

  if (v < 4) {
    // Migration 4: 11-category restructure.
    // Renames 7 categories, adds 3 new ones (Biometrics, Cancer Screening, Urine Analysis),
    // moves 6 misclassified biomarkers, adds ~40 new markers.
    // Existing test_results are untouched.
    db.transaction(() => {
      // 1. Rename categories
      db.prepare(`UPDATE categories SET name = 'Metabolic Health'               WHERE id = 'metabolic'`).run();
      db.prepare(`UPDATE categories SET name = 'Blood Health'                   WHERE id = 'blood'`).run();
      db.prepare(`UPDATE categories SET name = 'Inflammation & Immunity'        WHERE id = 'inflammation'`).run();
      db.prepare(`UPDATE categories SET name = 'Liver Health'                   WHERE id = 'liver'`).run();
      db.prepare(`UPDATE categories SET name = 'Kidney Health'                  WHERE id = 'kidney'`).run();
      db.prepare(`UPDATE categories SET name = 'Nutrients, Vitamins & Minerals' WHERE id = 'vitamins'`).run();
      db.prepare(`UPDATE categories SET name = 'Hormonal Health'                WHERE id = 'hormones'`).run();

      // 2. Add 3 new categories
      const ic = db.prepare(`INSERT OR IGNORE INTO categories (id, name, description) VALUES (?, ?, ?)`);
      ic.run("biometrics", "Biometrics",        "Physical measurements and vital signs.");
      ic.run("cancer",     "Cancer Screening",  "Tumour markers and early cancer screening tests.");
      ic.run("urine",      "Urine Analysis",    "Urine dipstick and microscopy results.");

      // 3. Move 6 biomarkers to correct categories
      const mv = db.prepare(`UPDATE biomarkers SET category_id = ? WHERE id = ?`);
      mv.run("vitamins",     "homo");   // Homocysteine → Nutrients
      mv.run("metabolic",    "ua");    // Uric Acid → Metabolic Health
      mv.run("inflammation", "esr");   // ESR → Inflammation & Immunity
      mv.run("inflammation", "rf");    // Rheumatoid Factor → Inflammation & Immunity
      mv.run("vitamins",     "ca");    // Calcium → Nutrients
      mv.run("vitamins",     "phos");  // Phosphate → Nutrients

      // 4. Add new biomarkers
      const ib = db.prepare(`INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, cycle_phase, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

      const addBio = (
        id: string, cat: string, name: string, unit: string, desc: string,
        rMin: number | null, rMax: number | null, oMin: number | null, oMax: number | null,
        refText: string | null = null
      ) => {
        ib.run(id, cat, name, unit, desc, 0, 0, 1);
        if (rMin !== null || refText !== null) {
          ir.run(`${id}_default`, id, rMin, rMax, oMin, oMax, refText, null, "Default");
        }
      };

      // Biometrics
      addBio("height",  "biometrics", "Height",             "cm",      "Body height measurement.",                                                  null,  null,   null,  null);
      addBio("weight",  "biometrics", "Weight",             "kg",      "Body weight measurement.",                                                  null,  null,   null,  null);
      addBio("bmi",     "biometrics", "BMI",                "kg/m²",   "Body mass index; ≥25 overweight, ≥30 obese.",                               18.5,  24.9,   20.0,  23.0);
      addBio("sbp",     "biometrics", "Systolic BP",        "mmHg",    "Top blood pressure reading; ≥130 is elevated.",                             90.0,  130.0,  100.0, 120.0);
      addBio("dbp",     "biometrics", "Diastolic BP",       "mmHg",    "Bottom blood pressure reading; ≥85 is elevated.",                           60.0,  85.0,   65.0,  80.0);
      addBio("pulse",   "biometrics", "Resting Heart Rate", "bpm",     "Resting pulse; lower values indicate cardiovascular fitness.",              50.0,  100.0,  55.0,  75.0);

      // Metabolic Health
      addBio("eag",     "metabolic",  "Est. Average Glucose","mmol/L", "Estimated 3-month average blood glucose derived from HbA1c.",              3.9,   6.9,    4.4,   5.7);
      addBio("tghdl",   "metabolic",  "TG:HDL-C Ratio",     "",        "Triglyceride to HDL ratio; >1.7 suggests insulin resistance.",              0.0,   1.7,    0.0,   1.1);

      // Blood Health
      addBio("mchc",     "blood", "MCHC",           "g/dL", "Mean corpuscular haemoglobin concentration; low in iron deficiency anaemia.",         32.0,  36.0,   33.0,  35.0);
      addBio("neut_pct", "blood", "Neutrophils %",  "%",    "Neutrophil percentage of white cells; elevated in bacterial infection.",               45.0,  75.0,   50.0,  70.0);
      addBio("lymph_pct","blood", "Lymphocytes %",  "%",    "Lymphocyte percentage; low in immunosuppression, high in viral infection.",            20.0,  45.0,   25.0,  40.0);
      addBio("mono_pct", "blood", "Monocytes %",    "%",    "Monocyte percentage; elevated in chronic inflammation.",                              2.0,   10.0,   3.0,   8.0);
      addBio("eosi_pct", "blood", "Eosinophils %",  "%",    "Eosinophil percentage; elevated in allergy and parasitic infection.",                  1.0,   6.0,    1.0,   4.0);
      addBio("baso_pct", "blood", "Basophils %",    "%",    "Basophil percentage; rarely elevated; seen in allergic reactions.",                   0.0,   1.0,    0.0,   0.5);

      // Liver Health
      addBio("agr",  "liver", "A/G Ratio",   "",  "Albumin-to-globulin ratio; low may indicate liver disease or chronic inflammation.",           1.1,   2.5,    1.3,   2.0);
      addBio("fib4", "liver", "FIB-4 Index", "",  "Non-invasive liver fibrosis score derived from age, AST, ALT, and platelet count.",           0.0,   1.3,    0.0,   1.0);

      // Kidney Health
      addBio("buncr", "kidney", "BUN/Creatinine Ratio", "",         "Elevated ratio suggests dehydration; normal ratio favours intrinsic kidney disease.", 10.0, 20.0, 12.0, 18.0);
      addBio("osm",   "kidney", "Serum Osmolality",     "mOsm/kg", "Concentration of dissolved particles in blood; outside range signals fluid imbalance.", 275.0, 295.0, 280.0, 292.0);

      // Nutrients, Vitamins & Minerals
      addBio("tibc", "vitamins", "TIBC",             "μmol/L", "Total iron binding capacity; elevated in iron deficiency.",                       45.0,  80.0,   50.0,  70.0);
      addBio("cca",  "vitamins", "Corrected Calcium", "mmol/L", "Calcium adjusted for albumin; more accurate marker of calcium status.",          2.1,   2.6,    2.2,   2.45);

      // Cancer Screening
      addBio("fobt",  "cancer", "FOBT",   "",     "Faecal occult blood test; detects hidden blood that may indicate bowel cancer.",               null,  null,   null,  null,  "Negative");
      addBio("ca125", "cancer", "CA 125", "U/mL", "Tumour marker used in ovarian cancer screening; elevated in various conditions.",              0.0,   35.0,   0.0,   20.0);

      // Urine Analysis
      addBio("uph",      "urine", "Urine pH",              "",      "Acidity of urine; very low or high may indicate diet or kidney issues.",     4.5,   8.5,    5.5,   7.5);
      addBio("usg",      "urine", "Urine Specific Gravity","",      "Concentration of urine; low indicates over-hydration or kidney issues.",     1.001, 1.035,  1.010, 1.025);
      addBio("uwbc_u",   "urine", "Urine WBC",             "/HPF",  "White blood cells in urine; elevated suggests urinary tract infection.",     0.0,   5.0,    0.0,   2.0);
      addBio("urbc_u",   "urine", "Urine RBC",             "/HPF",  "Red blood cells in urine; elevated suggests kidney or bladder irritation.",  0.0,   3.0,    0.0,   1.0);
      addBio("ucolour",  "urine", "Urine Colour",          "",      "Colour of urine; dark may indicate dehydration or liver issues.",            null,  null,   null,  null,  "Yellow");
      addBio("uclarity", "urine", "Urine Clarity",         "",      "Clarity of urine; cloudy may indicate infection or crystals.",               null,  null,   null,  null,  "Clear");
      addBio("unitrite", "urine", "Nitrite",               "",      "Nitrite in urine indicates bacterial infection (UTI).",                      null,  null,   null,  null,  "Negative");
      addBio("uprot",    "urine", "Urine Protein",         "mg/dL", "Protein in urine; persistently elevated indicates kidney damage.",           0.0,   14.0,   0.0,   8.0);
      addBio("uglu",     "urine", "Urine Glucose",         "mmol/L","Glucose in urine; present in diabetes or renal glycosuria.",                 0.0,   0.8,    0.0,   0.0);
      addBio("uketo",    "urine", "Urine Ketones",         "",      "Ketones in urine; elevated in fasting, low-carb diets, or diabetic ketoacidosis.", null, null, null, null, "Negative");
      addBio("uubg",     "urine", "Urobilinogen",          "μmol/L","Bilirubin breakdown product in urine; elevated in liver disease or haemolysis.", 0.0, 17.0,  0.0,   10.0);
      addBio("ubili",    "urine", "Urine Bilirubin",       "",      "Bilirubin in urine; positive indicates liver or bile duct disease.",          null,  null,   null,  null,  "Negative");
      addBio("uleu",     "urine", "Leucocyte Esterase",    "",      "Enzyme released by white cells; positive suggests urinary tract infection.",  null,  null,   null,  null,  "Negative");
      addBio("uerythro", "urine", "Urine Erythrocytes",    "/μL",   "Erythrocytes in urine; elevated may indicate kidney stone or inflammation.",  0.0,   25.0,   0.0,   10.0);
      addBio("ucasts",   "urine", "Urine Casts",           "/LPF",  "Cylindrical particles in urine; certain types indicate kidney disease.",     0.0,   2.0,    0.0,   0.0);
      addBio("ucryst",   "urine", "Urine Crystals",        "",      "Crystals in urine; some types linked to kidney stones.",                     null,  null,   null,  null,  "None");
      addBio("ubact",    "urine", "Urine Bacteria",        "",      "Bacteria in urine; significant amounts indicate infection.",                 null,  null,   null,  null,  "None/Rare");
      addBio("uyeast",   "urine", "Urine Yeast",           "",      "Yeast in urine; may indicate vaginal contamination or fungal infection.",    null,  null,   null,  null,  "None");

      db.pragma("user_version = 4");
    })();
  }

  if (v < 5) {
    // Migration 5: biomarker relations support.
    // Corrects `likely_changes` stability flags (v4 blanket-set every new marker
    // to 1) and adds thyroid antibodies. Metadata only — test_results untouched.
    db.transaction(() => {
      const ib = db.prepare(`INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, cycle_phase, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

      // Thyroid antibodies — stable autoimmune markers
      ib.run("tpoab", "hormones", "Thyroid Peroxidase Antibodies", "IU/mL", "Autoantibody against thyroid enzyme; elevated in Hashimoto's and autoimmune thyroid disease.", 0, 0, 0);
      ir.run("tpoab_default", "tpoab", 0, 34, 0, 34, null, null, "Default");
      ib.run("tgab", "hormones", "Thyroglobulin Antibodies", "IU/mL", "Autoantibody against thyroglobulin; elevated in autoimmune thyroid disease.", 0, 0, 0);
      ir.run("tgab_default", "tgab", 0, 115, 0, 115, null, null, "Default");

      // Correct stability flags — see plan "Research Findings · Part 1"
      const stable = ["lpa","height","hgb","hct","rbc","mcv","mch","mchc","plt","creat","egfr","egfrc","cysc","na","k","cl","co2","osm","ca","cca","phos","mg","tprot","alb","glob","agr","tsh","ft4","amh","rf","bili","ratio","fib4","ca125","hba1c","eag","tpoab","tgab"];
      const volatile = ["glu","ins","homa","tc","ldl","hdl","apob","trig","tghdl","crp","esr","wbc","neut","lymph","mono","eosi","baso","neut_pct","lymph_pct","mono_pct","eosi_pct","baso_pct","rdw","mpv","iron","isat","fer","trf","tibc","alt","ast","ggt","alp","urea","buncr","ua","ualb","ucr","homo","vb12","fol","vd","e2","prog","lh","fsh","sbp","dbp","pulse","weight","bmi","uph","usg","uwbc_u","urbc_u","uprot","uglu","uubg","uerythro","ucasts"];
      const ph = (n: number) => Array(n).fill("?").join(",");
      db.prepare(`UPDATE biomarkers SET likely_changes = 0 WHERE id IN (${ph(stable.length)})`).run(...stable);
      db.prepare(`UPDATE biomarkers SET likely_changes = 1 WHERE id IN (${ph(volatile.length)})`).run(...volatile);

      db.pragma("user_version = 5");
    })();
  }

  if (v < 6) {
    // Migration 6: cycle_phase on life events + Pregnancy trimester ranges for Progesterone.
    // Adds cycle_phase column to life_events so fertility events can encode the phase,
    // enabling auto-resolution of phase-specific reference ranges for any reading within
    // the event's date window.
    db.transaction(() => {
      db.prepare("ALTER TABLE life_events ADD COLUMN cycle_phase TEXT").run();

      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, cycle_phase, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      ir.run("prog_Pregnancy_-_1st_Trimester", "prog", 8.9,  468.4, 15.0, 200.0, null, "Pregnancy - 1st Trimester", "Pregnancy - 1st Trimester");
      ir.run("prog_Pregnancy_-_2nd_Trimester", "prog", 71.6, 303.1, 80.0, 200.0, null, "Pregnancy - 2nd Trimester", "Pregnancy - 2nd Trimester");
      ir.run("prog_Pregnancy_-_3rd_Trimester", "prog", 88.7, 771.2, 100.0, 500.0, null, "Pregnancy - 3rd Trimester", "Pregnancy - 3rd Trimester");

      db.pragma("user_version = 6");
    })();
  }

  if (v < 7) {
    // Migration 7: biomarker deduplication + naming standard.
    // Problem: the save API creates UUID biomarkers when extracted names don't
    // exactly match canonical seeded names (e.g. "Luteinising Hormone" ≠ "LH").
    // These UUID duplicates accumulate test_results while canonical IDs have 0.
    //
    // Fix:
    //   Step 1 — redirect test_results from UUID duplicates to canonical IDs,
    //            then delete the UUID biomarkers.
    //   Step 2 — rename canonical IDs to "Full Name (Short)" standard format
    //            so future exact-match saves use the new canonical name.
    db.transaction(() => {
      // Step 1: merge known UUID duplicates into canonical biomarker IDs
      const dupes: { uuidName: string; canonicalId: string }[] = [
        { uuidName: "Estradiol (E2)",               canonicalId: "e2"  },
        { uuidName: "Follicular Stimulating Hormone", canonicalId: "fsh" },
        { uuidName: "Luteinising Hormone",            canonicalId: "lh"  },
      ];
      for (const { uuidName, canonicalId } of dupes) {
        const uuidBio = db.prepare(
          "SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?) AND id != ?"
        ).get(uuidName, canonicalId) as { id: string } | undefined;
        if (uuidBio) {
          db.prepare("UPDATE test_results SET biomarker_id = ? WHERE biomarker_id = ?")
            .run(canonicalId, uuidBio.id);
          db.prepare("DELETE FROM reference_ranges WHERE biomarker_id = ?").run(uuidBio.id);
          db.prepare("DELETE FROM biomarkers WHERE id = ?").run(uuidBio.id);
        }
      }

      // Step 2: rename canonical biomarkers to "Full Name (Short)" standard
      db.prepare("UPDATE biomarkers SET name = 'Estradiol (E2)'                     WHERE id = 'e2'").run();
      db.prepare("UPDATE biomarkers SET name = 'Luteinising Hormone (LH)'           WHERE id = 'lh'").run();
      db.prepare("UPDATE biomarkers SET name = 'Follicular Stimulating Hormone (FSH)' WHERE id = 'fsh'").run();

      db.pragma("user_version = 7");
    })();
  }

  if (v < 8) {
    // Migration 8: provenance columns, inclusive boundary flags, user profile,
    // AI insights table, pending biomarkers staging, ethnicity on ranges.
    db.transaction(() => {
      // Provenance columns on test_results (GAP-2, GAP-8, GAP-9)
      db.prepare("ALTER TABLE test_results ADD COLUMN lab_ref_text TEXT").run();
      db.prepare("ALTER TABLE test_results ADD COLUMN lab_flag TEXT").run();
      db.prepare("ALTER TABLE test_results ADD COLUMN lab_unit TEXT").run();
      db.prepare("ALTER TABLE test_results ADD COLUMN value_operator TEXT").run();

      // Inclusive boundary flags on reference_ranges (GAP-1)
      // DEFAULT 1 = inclusive; existing rows inherit inclusive behaviour (no change)
      db.prepare("ALTER TABLE reference_ranges ADD COLUMN ref_min_inclusive INTEGER DEFAULT 1").run();
      db.prepare("ALTER TABLE reference_ranges ADD COLUMN ref_max_inclusive INTEGER DEFAULT 1").run();

      // Ethnicity column for future ethnic-specific ranges (GAP-13)
      db.prepare("ALTER TABLE reference_ranges ADD COLUMN ethnicity TEXT").run();

      // User profile table (GAP-13)
      db.prepare(`CREATE TABLE IF NOT EXISTS user_profile (
        id         TEXT PRIMARY KEY DEFAULT 'default',
        sex        TEXT,
        birth_year INTEGER,
        ethnicity  TEXT
      )`).run();

      // AI-generated insights cache (GAP-16)
      db.prepare(`CREATE TABLE IF NOT EXISTS report_insights (
        id                TEXT PRIMARY KEY,
        report_id         TEXT REFERENCES lab_reports(id) ON DELETE CASCADE,
        generated_at      TEXT NOT NULL,
        model             TEXT NOT NULL,
        prompt_version    INTEGER NOT NULL DEFAULT 1,
        content           TEXT NOT NULL,
        user_acknowledged INTEGER DEFAULT 0
      )`).run();

      // Pending biomarkers staging for onboarding flow
      db.prepare(`CREATE TABLE IF NOT EXISTS pending_biomarkers (
        id         TEXT PRIMARY KEY,
        raw_name   TEXT NOT NULL,
        unit       TEXT,
        proposed   TEXT NOT NULL,
        llm_source TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        status     TEXT DEFAULT 'pending'
      )`).run();

      // Mark known "less-than" style upper bounds as exclusive (ref_max_inclusive = 0).
      // These are single-sided markers where the boundary value itself is NOT in-range.
      // e.g. hsCRP <3.0 mg/L: a result of exactly 3.0 is at-risk, not optimal.
      const exclusiveMaxIds = [
        "crp_default",    // hsCRP  <3.0 mg/L
        "rf_default",     // RF     <14 IU/mL
        "apob_default",   // ApoB   <1.15 g/L (updated in migration 2)
        "homo_default",   // Homocysteine <15 μmol/L
        "ca125_default",  // CA 125 <35 U/mL
        "tpoab_default",  // TPO-Ab <34 IU/mL
        "tgab_default",   // TgAb   <115 IU/mL
      ];
      const ph = exclusiveMaxIds.map(() => "?").join(",");
      db.prepare(`UPDATE reference_ranges SET ref_max_inclusive = 0 WHERE id IN (${ph})`).run(...exclusiveMaxIds);

      db.pragma("user_version = 8");
    })();
  }

  if (v < 9) {
    // Migration 9: gender-specific reference ranges (GAP-3).
    // The existing _default rows use population-average (largely female-aligned) ranges.
    // Adding explicit F/M rows so resolveRanges() can return sex-specific values when
    // the user profile is known. Sources: NHS, Cleveland Clinic, AASLD, Tietz, AHA.
    db.transaction(() => {
      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges
        (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, gender, cycle_phase, label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

      // Blood counts differ significantly by sex
      ir.run("hgb_F",   "hgb",   12.0, 16.0,  12.5,  15.5, null, "F", null, "Female");
      ir.run("hgb_M",   "hgb",   13.5, 17.5,  14.0,  16.5, null, "M", null, "Male");
      ir.run("hct_F",   "hct",   36.0, 46.0,  38.0,  44.0, null, "F", null, "Female");
      ir.run("hct_M",   "hct",   41.0, 53.0,  43.0,  50.0, null, "M", null, "Male");
      ir.run("rbc_F",   "rbc",    3.9,  5.2,   4.0,   5.0, null, "F", null, "Female");
      ir.run("rbc_M",   "rbc",    4.5,  6.5,   4.8,   6.0, null, "M", null, "Male");

      // Ferritin (μg/L): female stores are much smaller than male
      ir.run("fer_F",   "fer",   13.0, 150.0,  30.0, 100.0, null, "F", null, "Female");
      ir.run("fer_M",   "fer",   30.0, 400.0,  60.0, 200.0, null, "M", null, "Male");

      // Creatinine (μmol/L): lower muscle mass means lower female production
      ir.run("creat_F", "creat", 45.0,  90.0,  55.0,  80.0, null, "F", null, "Female");
      ir.run("creat_M", "creat", 60.0, 110.0,  65.0, 100.0, null, "M", null, "Male");

      // ALT/AST (U/L): AASLD recommends sex-specific upper limits
      ir.run("alt_F",   "alt",    7.0,  35.0,  10.0,  25.0, null, "F", null, "Female");
      ir.run("alt_M",   "alt",    7.0,  40.0,  10.0,  32.0, null, "M", null, "Male");
      ir.run("ast_F",   "ast",   10.0,  35.0,  10.0,  25.0, null, "F", null, "Female");
      ir.run("ast_M",   "ast",   10.0,  40.0,  10.0,  32.0, null, "M", null, "Male");

      // ESR (mm/hr): Westergren method — female upper limit is higher
      ir.run("esr_F",   "esr",    0.0,  20.0,   0.0,  10.0, null, "F", null, "Female");
      ir.run("esr_M",   "esr",    0.0,  15.0,   0.0,   8.0, null, "M", null, "Male");

      // Uric Acid (μmol/L): Tietz sex-specific ranges
      ir.run("ua_F",    "ua",   166.0, 357.0, 180.0, 300.0, null, "F", null, "Female");
      ir.run("ua_M",    "ua",   202.0, 416.0, 220.0, 380.0, null, "M", null, "Male");

      // HDL Cholesterol (mmol/L): AHA — women have naturally higher HDL
      ir.run("hdl_F",   "hdl",    1.2,   2.5,   1.5,   2.5, null, "F", null, "Female");
      ir.run("hdl_M",   "hdl",    1.0,   2.0,   1.3,   2.0, null, "M", null, "Male");

      db.pragma("user_version = 9");
    })();
  }

  if (v < 10) {
    // Migration 10: AMH age-stratified ranges (GAP-4) + TSH pregnancy ranges (GAP-5).
    // AMH declines steeply with age — a single range gives false alarms for women over 35.
    // Sources: ACOG, SART, Fertility & Sterility age-specific nomograms.
    // TSH trimester ranges per ATA 2017 guidelines.
    db.transaction(() => {
      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges
        (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, gender, age_min, age_max, cycle_phase, label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

      // AMH (ng/mL) — female, age-stratified
      ir.run("amh_F_25_30", "amh", 1.5, 7.5, 2.0, 6.0, null, "F", 25, 30, null, "Female 25–30");
      ir.run("amh_F_31_35", "amh", 1.0, 5.0, 1.5, 4.5, null, "F", 31, 35, null, "Female 31–35");
      ir.run("amh_F_36_40", "amh", 0.5, 3.5, 1.0, 3.0, null, "F", 36, 40, null, "Female 36–40");
      ir.run("amh_F_41_44", "amh", 0.3, 2.0, 0.5, 1.8, null, "F", 41, 44, null, "Female 41–44");
      ir.run("amh_F_45_99", "amh", 0.1, 1.0, 0.1, 1.0, null, "F", 45, 99, null, "Female 45+");

      // TSH (mIU/L) — pregnancy trimester ranges per ATA 2017 guidelines
      // Lower in T1 because hCG cross-stimulates thyroid receptors
      ir.run("tsh_Pregnancy_-_1st_Trimester", "tsh", 0.1, 2.5, 0.1, 2.0, null, null, null, null, "Pregnancy - 1st Trimester", "Pregnancy - 1st Trimester");
      ir.run("tsh_Pregnancy_-_2nd_Trimester", "tsh", 0.2, 3.0, 0.2, 2.5, null, null, null, null, "Pregnancy - 2nd Trimester", "Pregnancy - 2nd Trimester");
      ir.run("tsh_Pregnancy_-_3rd_Trimester", "tsh", 0.3, 3.0, 0.3, 2.5, null, null, null, null, "Pregnancy - 3rd Trimester", "Pregnancy - 3rd Trimester");

      db.pragma("user_version = 10");
    })();
  }

  if (v < 11) {
    // Migration 11: add biomarker_id FK to pending_biomarkers so enrichment can
    // link a pending review entry back to the live biomarker row it describes.
    db.transaction(() => {
      db.prepare("ALTER TABLE pending_biomarkers ADD COLUMN biomarker_id TEXT REFERENCES biomarkers(id) ON DELETE CASCADE").run();
      db.pragma("user_version = 11");
    })();
  }

  if (v < 12) {
    // Migration 12: qualitative result support (GAP-10) + detection-limit operator (GAP-8)
    // + RF canonical cutoff correction.
    db.transaction(() => {
      // Qualitative expected value per biomarker (e.g. "Negative" for urine markers)
      db.prepare("ALTER TABLE biomarkers ADD COLUMN qualitative_expected TEXT").run();

      // Qualitative result stored per test result (e.g. "Nil", "Trace", "Negative")
      db.prepare("ALTER TABLE test_results ADD COLUMN qualitative_result TEXT").run();

      // Seed qualitative_expected for urine and urinalysis biomarkers
      const urineQualitative: [string, string][] = [
        ["unitrite",  "Negative"],
        ["uglu",      "Negative"],
        ["uketo",     "Negative"],
        ["ubili",     "Negative"],
        ["uleu",      "Negative"],
        ["uery",      "Negative"],
        ["uprot",     "Negative"],
        ["urobil",    "Normal"],
        ["uclarity",  "Clear"],
        ["ubact",     "Negative"],
        ["uyeast",    "Negative"],
        ["ucryst",    "Negative"],
      ];
      for (const [id, expected] of urineQualitative) {
        db.prepare("UPDATE biomarkers SET qualitative_expected = ? WHERE id = ?").run(expected, id);
      }

      // Update RF canonical cutoff from 14 → 20 (exclusive <20 IU/mL).
      // Rationale: most major labs (LabCorp, Eurofins, Mito Health, Quest) use <20 IU/mL
      // as the normal threshold. The previous value of 14 (Medscape) caused false atrisk
      // alerts for the very common 14–19 IU/mL range. Bound remains exclusive so
      // value=20 is still "atrisk" per standard clinical interpretation.
      db.prepare("UPDATE reference_ranges SET ref_max = 20.0, ref_max_inclusive = 0 WHERE id = 'rf_default'").run();

      db.pragma("user_version = 12");
    })();
  }

  if (v < 13) {
    // Migration 13: Biomarker Library CMS tables.
    // Panels, correlations, and aliases move from static .ts files to the DB
    // so CMS edits persist across restarts. Static files become seed-only documentation.
    db.transaction(() => {
      db.prepare(`CREATE TABLE IF NOT EXISTS biomarker_panels (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE,
        description TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS biomarker_panel_members (
        panel_id     TEXT NOT NULL REFERENCES biomarker_panels(id) ON DELETE CASCADE,
        biomarker_id TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
        PRIMARY KEY (panel_id, biomarker_id)
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS biomarker_correlations (
        id           TEXT PRIMARY KEY,
        biomarker_id TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
        related_id   TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
        direction    TEXT NOT NULL CHECK(direction IN ('positive','negative')),
        note         TEXT,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(biomarker_id, related_id)
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS biomarker_aliases (
        alias        TEXT NOT NULL,
        biomarker_id TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
        PRIMARY KEY (alias)
      )`).run();

      // Seed panels from static PANELS array (preserves semantic IDs).
      // Guard: only insert panel_members whose biomarker_id exists in this DB at migration
      // time. Biomarkers added in later migrations (e.g. viral studies in v16) will be
      // linked when that migration seeds its own panel rows — INSERT OR IGNORE is safe there.
      const insertPanel = db.prepare("INSERT OR IGNORE INTO biomarker_panels (id, name, description) VALUES (?,?,?)");
      const insertMember = db.prepare("INSERT OR IGNORE INTO biomarker_panel_members (panel_id, biomarker_id) VALUES (?,?)");
      const checkBioExists = db.prepare("SELECT 1 FROM biomarkers WHERE id = ?");
      for (const p of PANELS) {
        insertPanel.run(p.id, p.name, p.description);
        for (const bid of p.biomarkerIds) {
          if (checkBioExists.get(bid)) insertMember.run(p.id, bid);
        }
      }

      // Seed correlations — both directions; same note for both rows.
      // Guard: skip correlations where either end biomarker doesn't exist yet.
      const insertCorr = db.prepare(
        "INSERT OR IGNORE INTO biomarker_correlations (id,biomarker_id,related_id,direction,note) VALUES (?,?,?,?,?)"
      );
      for (const c of CORRELATIONS) {
        if (checkBioExists.get(c.a) && checkBioExists.get(c.b)) {
          insertCorr.run(uuid(), c.a, c.b, c.direction, c.note);
          insertCorr.run(uuid(), c.b, c.a, c.direction, c.note);
        }
      }

      // Seed aliases from static BIOMARKER_ALIASES object.
      // Guard: skip aliases whose biomarker doesn't exist yet.
      const insertAlias = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?,?)");
      for (const [alias, biomarkerId] of Object.entries(BIOMARKER_ALIASES)) {
        if (checkBioExists.get(biomarkerId)) insertAlias.run(alias, biomarkerId);
      }

      db.pragma("user_version = 13");
    })();
  }

  if (v < 14) {
    // Migration 14: Fix stale RF result saved before valueOperator feature (GAP-8).

    // Rheumatoid Factor value=20 with operator NULL was saved when the app treated
    // value=20 as ">= ref_max(20)" → "atrisk". The correct reading is "<20 IU/mL"
    // (below detection limit) → "optimal" per the detection-limit branch in computeStatus().
    db.transaction(() => {
      db.prepare(`
        UPDATE test_results
        SET value_operator = '<', status = 'optimal'
        WHERE biomarker_id = 'rf'
          AND value = 20
          AND value_operator IS NULL
          AND status = 'atrisk'
      `).run();
      db.pragma("user_version = 14");
    })();
  }

  if (v < 15) {
    // Migration 15: Fix qualitative_expected metadata bugs from migration 12, and backfill
    // missing qualitative urine chemistry results for any report that has a urine panel
    // (identified by having a Urine Specific Gravity result).
    //
    // Root causes fixed:
    //   1. Migration 12 used wrong biomarker IDs: "uery" (should be "uerythro") and
    //      "urobil" (should be "uubg"), so qualitative_expected was never set for these.
    //   2. Urine Colour biomarker lacked a qualitative_expected value.
    //   3. Reports uploaded before qualitative Pattern-D parser support was in place are
    //      missing all qualitative urine chemistry results.
    //   4. Alias collision: "Bilirubin", "Leukocytes", "Erythrocytes", "Glucose" were
    //      routed to blood-marker IDs (bili, wbc, rbc, glu) instead of urine IDs, causing
    //      silent per-report deduplication against existing blood results.
    db.transaction(() => {
      // Fix 1: set qualitative_expected that migration 12 missed (wrong IDs)
      db.prepare("UPDATE biomarkers SET qualitative_expected = 'Negative' WHERE id = 'uerythro'").run();
      // Urobilinogen: Eurofins (and many labs) report as "Negative"; expected = "Negative"
      db.prepare("UPDATE biomarkers SET qualitative_expected = 'Negative' WHERE id = 'uubg'").run();

      // Fix 2: seed Urine Colour expected value (missing from migration 12)
      db.prepare("UPDATE biomarkers SET qualitative_expected = 'Yellow' WHERE id = 'ucolour'").run();

      // Fix 3: backfill missing qualitative results for urine panels.
      // We identify urine-panel reports via the Urine Specific Gravity marker ("usg"),
      // which is always numeric and was correctly saved. For each such report that
      // lacks a given qualitative urine marker, insert a result with value=0 (sentinel)
      // and the expected qualitative result ("Negative" for all standard chemistry markers).
      const qualBackfill: Array<[string, string]> = [
        ["unitrite", "Negative"],  // Nitrite
        ["uprot",    "Negative"],  // Urine Protein
        ["uglu",     "Negative"],  // Urine Glucose
        ["uketo",    "Negative"],  // Urine Ketones
        ["ubili",    "Negative"],  // Urine Bilirubin
        ["uleu",     "Negative"],  // Leucocyte Esterase
        ["uerythro", "Negative"],  // Urine Erythrocytes
        ["uubg",     "Negative"],  // Urobilinogen
      ];

      for (const [bioId, qualResult] of qualBackfill) {
        const missingReports = db.prepare(`
          SELECT r.id AS report_id
          FROM lab_reports r
          WHERE EXISTS (
            SELECT 1 FROM test_results WHERE report_id = r.id AND biomarker_id = 'usg'
          )
          AND NOT EXISTS (
            SELECT 1 FROM test_results WHERE report_id = r.id AND biomarker_id = ?
          )
        `).all(bioId) as { report_id: string }[];

        for (const { report_id } of missingReports) {
          db.prepare(`
            INSERT INTO test_results
              (id, report_id, biomarker_id, value, status, qualitative_result, created_at)
            VALUES (?, ?, ?, 0, 'optimal', ?, datetime('now'))
          `).run(uuid(), report_id, bioId, qualResult);
        }
      }

      db.pragma("user_version = 15");
    })();
  }

  if (v < 16) {
    // Migration 16: Add "Viral Studies" category + 8 viral serology biomarkers (VDRL, RPR,
    // TP Ab, HIV Ag/Ab Combo, HBsAg, HBsAb, HBcAb, HCV Ab).
    // Also seeds ~60 new correlations across existing biomarker categories (calcium,
    // blood indices, liver, kidney, hormonal, metabolic, heart, inflammation) and adds
    // FOBT aliases. All inserts use INSERT OR IGNORE — safe on fresh installs where
    // migration 13 already seeded from the updated static files.
    db.transaction(() => {
      // ── 1. New category ────────────────────────────────────────────────────
      db.prepare("INSERT OR IGNORE INTO categories (id, name, description) VALUES (?,?,?)").run(
        "viral",
        "Viral Studies",
        "Viral serology: syphilis, HIV, and hepatitis B/C screening and confirmatory markers."
      );

      // ── 2. New biomarkers ──────────────────────────────────────────────────
      const insertBm = db.prepare(`
        INSERT OR IGNORE INTO biomarkers
          (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes, qualitative_expected)
        VALUES (?,?,?,?,?,?,?,?,?)
      `);
      const viralBiomarkers: [string, string, string, string, string, number, number, number, string | null][] = [
        ["vdrl",    "viral", "VDRL",            "",       "Non-treponemal syphilis screening; reactive titres rise with active infection and fall after successful treatment.", 0, 0, 0, "Non-reactive"],
        ["rpr",     "viral", "RPR",             "",       "Non-treponemal syphilis screen interchangeable with VDRL; titre tracks treatment response and re-infection.",        0, 0, 0, "Non-reactive"],
        ["tpab",    "viral", "TP Ab",           "",       "Treponemal confirmatory test for syphilis; remains reactive lifelong even after successful antibiotic treatment.",   0, 0, 0, "Non-reactive"],
        ["hivcomb", "viral", "HIV Ag/Ab Combo", "",       "Fourth-generation HIV screen detecting p24 antigen and antibody; reactive result requires confirmatory testing.",   0, 0, 0, "Non-reactive"],
        ["hbsag",   "viral", "HBsAg",           "",       "Hepatitis B surface antigen; positive indicates active infection or chronic carrier state requiring follow-up.",    0, 0, 0, "Non-reactive"],
        ["hbsab",   "viral", "HBsAb",           "mIU/mL", "Hepatitis B surface antibody; ≥10 mIU/mL indicates protective immunity from vaccination or resolved infection.",   0, 0, 0, null],
        ["hbcab",   "viral", "HBcAb",           "",       "Hepatitis B core antibody; positive with negative HBsAg suggests resolved infection with natural immunity.",        0, 0, 0, "Non-reactive"],
        ["hcvab",   "viral", "HCV Ab",          "",       "Hepatitis C screening antibody; reactive result requires HCV RNA testing to confirm active versus past infection.",  0, 0, 0, "Non-reactive"],
      ];
      for (const row of viralBiomarkers) insertBm.run(...row);

      // ── 3. Reference ranges ────────────────────────────────────────────────
      const insertRange = db.prepare(`
        INSERT OR IGNORE INTO reference_ranges
          (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, cycle_phase, label)
        VALUES (?,?,?,?,?,?,?,?,?)
      `);
      // Qualitative non-reactive markers (ref_text only, no numeric range)
      for (const id of ["vdrl", "rpr", "tpab", "hivcomb", "hbsag", "hbcab", "hcvab"]) {
        insertRange.run(`${id}_default`, id, null, null, null, null, "Non-reactive", null, "Default");
      }
      // HBsAb: numeric — ≥10 mIU/mL = protective
      insertRange.run("hbsab_default", "hbsab", 10, null, 10, null, null, null, "Protective (≥10 mIU/mL)");

      // ── 4. Panel ───────────────────────────────────────────────────────────
      db.prepare("INSERT OR IGNORE INTO biomarker_panels (id, name, description) VALUES (?,?,?)").run(
        "viral",
        "Viral Studies",
        "Viral serology: syphilis, HIV, and hepatitis B/C screening and confirmatory markers."
      );
      const insertMember = db.prepare("INSERT OR IGNORE INTO biomarker_panel_members (panel_id, biomarker_id) VALUES (?,?)");
      for (const bid of ["vdrl", "rpr", "tpab", "hivcomb", "hbsag", "hbsab", "hbcab", "hcvab"]) {
        insertMember.run("viral", bid);
      }

      // ── 5. New aliases ─────────────────────────────────────────────────────
      const insertAlias = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?,?)");
      const newAliases: [string, string][] = [
        // FOBT (previously had zero aliases)
        ["fobt test",                                "fobt"],
        ["faecal occult blood",                      "fobt"],
        ["fecal occult blood",                       "fobt"],
        ["occult blood",                             "fobt"],
        ["stool occult blood",                       "fobt"],
        ["guaiac test",                              "fobt"],
        ["hemoccult",                                "fobt"],
        ["fobt (stool)",                             "fobt"],
        // VDRL
        ["vdrl",                                     "vdrl"],
        ["vdrl test",                                "vdrl"],
        ["venereal disease research laboratory",     "vdrl"],
        ["vdrl (titre)",                             "vdrl"],
        ["vdrl serology",                            "vdrl"],
        ["vdrl syphilis",                            "vdrl"],
        // RPR
        ["rpr",                                      "rpr"],
        ["rapid plasma reagin",                      "rpr"],
        ["rpr test",                                 "rpr"],
        ["rpr titre",                                "rpr"],
        ["rpr (titre)",                              "rpr"],
        ["rpr syphilis",                             "rpr"],
        // TP Ab
        ["tp ab",                                    "tpab"],
        ["tpab",                                     "tpab"],
        ["treponema pallidum antibody",              "tpab"],
        ["tppa",                                     "tpab"],
        ["tpha",                                     "tpab"],
        ["fta-abs",                                  "tpab"],
        ["fta abs",                                  "tpab"],
        ["syphilis igg",                             "tpab"],
        ["t. pallidum ab",                           "tpab"],
        ["treponema pallidum haemagglutination",     "tpab"],
        ["treponema pallidum particle agglutination","tpab"],
        // HIV Ag/Ab Combo
        ["hivcomb",                                  "hivcomb"],
        ["hiv ag/ab combo",                          "hivcomb"],
        ["hiv combo",                                "hivcomb"],
        ["hiv 1/2 ag/ab",                            "hivcomb"],
        ["hiv 4th gen",                              "hivcomb"],
        ["hiv antigen antibody",                     "hivcomb"],
        ["hiv screen",                               "hivcomb"],
        ["hiv ab",                                   "hivcomb"],
        ["hiv antibody",                             "hivcomb"],
        ["4th generation hiv",                       "hivcomb"],
        ["hiv 1/2 antibody",                         "hivcomb"],
        // HBsAg
        ["hbsag",                                    "hbsag"],
        ["hbs ag",                                   "hbsag"],
        ["hepatitis b surface antigen",              "hbsag"],
        ["hbsag (qualitative)",                      "hbsag"],
        ["hep b surface ag",                         "hbsag"],
        ["hepatitis b antigen",                      "hbsag"],
        // HBsAb
        ["hbsab",                                    "hbsab"],
        ["anti-hbs",                                 "hbsab"],
        ["hbs ab",                                   "hbsab"],
        ["hepatitis b surface antibody",             "hbsab"],
        ["hbsab (quantitative)",                     "hbsab"],
        ["anti-hbs ab",                              "hbsab"],
        ["hep b surface ab",                         "hbsab"],
        // HBcAb
        ["hbcab",                                    "hbcab"],
        ["anti-hbc",                                 "hbcab"],
        ["hbc ab",                                   "hbcab"],
        ["hepatitis b core antibody",                "hbcab"],
        ["anti-hbc total",                           "hbcab"],
        ["hep b core ab",                            "hbcab"],
        ["hepatitis b core ab",                      "hbcab"],
        // HCV Ab
        ["hcvab",                                    "hcvab"],
        ["hcv ab",                                   "hcvab"],
        ["hepatitis c antibody",                     "hcvab"],
        ["anti-hcv",                                 "hcvab"],
        ["hcv antibody",                             "hcvab"],
        ["hep c ab",                                 "hcvab"],
        ["anti-hcv ab",                              "hcvab"],
        ["hepatitis c ab",                           "hcvab"],
      ];
      for (const [alias, biomarkerId] of newAliases) insertAlias.run(alias, biomarkerId);

      // ── 6. New correlations — all existing-biomarker pairs + viral ─────────
      // INSERT OR IGNORE: safe against duplicates and against fresh installs
      // where migration 13 already seeded from the updated static files.
      const insertCorr = db.prepare(
        "INSERT OR IGNORE INTO biomarker_correlations (id,biomarker_id,related_id,direction,note) VALUES (?,?,?,?,?)"
      );
      const newCorrelations: [string, string, "positive"|"negative", "derived"|"physiological", string][] = [
        // Nutrients, Vitamins & Minerals
        ["ca",    "cca",  "positive", "derived",       "Corrected calcium adjusts serum calcium for albumin level; hypoalbuminaemia falsely lowers measured total calcium."],
        ["ca",    "alb",  "negative", "physiological", "Low albumin reduces measured total calcium; corrected calcium adds 0.02 mmol/L per g/L fall in albumin."],
        ["ca",    "vd",   "positive", "physiological", "Vitamin D drives intestinal calcium absorption; deficiency causes hypocalcaemia and secondary hyperparathyroidism."],
        ["ca",    "phos", "negative", "physiological", "Calcium and phosphate maintain reciprocal balance; their product is tightly regulated to prevent soft-tissue calcification."],
        ["cca",   "alb",  "negative", "derived",       "Corrected calcium is algebraically derived from serum albumin; each 1 g/L fall in albumin lowers measured calcium 0.02 mmol/L."],
        ["vd",    "phos", "positive", "physiological", "Vitamin D promotes renal phosphate reabsorption; deficiency causes hypophosphataemia, contributing to osteomalacia."],
        ["vd",    "mg",   "positive", "physiological", "Magnesium is required for renal vitamin D activation; hypomagnesaemia impairs 25-OH to 1,25-OH conversion."],
        ["vd",    "fer",  "positive", "physiological", "Vitamin D and iron deficiency frequently coexist; iron is required for the hydroxylase enzymes that activate vitamin D."],
        ["trf",   "tibc", "positive", "derived",       "Transferrin is the principal protein measured by TIBC; transferrin concentration directly determines total iron-binding capacity."],
        ["trf",   "iron", "positive", "physiological", "Transferrin transports iron in plasma; the proportion of transferrin bound to iron equals the iron-saturation percentage."],
        ["vb12",  "fol",  "positive", "physiological", "B12 and folate cooperate in one-carbon metabolism; deficiency of either produces megaloblastic anaemia with elevated homocysteine."],
        // Blood Health
        ["hgb",   "hct",      "positive", "derived",       "Haematocrit ≈ 3 × haemoglobin; both fall in anaemia and rise in polycythaemia, tracking the same red-cell mass."],
        ["hgb",   "rbc",      "positive", "physiological", "Haemoglobin is carried inside red blood cells; RBC count and Hgb fall together in most types of anaemia."],
        ["rdw",   "fer",      "negative", "physiological", "Iron depletion causes anisocytosis before frank anaemia appears; rising RDW with low ferritin is the earliest iron-deficiency pattern."],
        ["rdw",   "vb12",     "negative", "physiological", "B12 deficiency produces macrocytes of varying size; elevated RDW with low B12 indicates a megaloblastic haematopoietic process."],
        ["neut",  "neut_pct", "positive", "derived",       "Neutrophil absolute count and percentage represent the same population; absolute count is more clinically actionable in neutropenia."],
        ["lymph", "lymph_pct","positive", "derived",       "Lymphocyte absolute count and percentage track the same cells; absolute count is preferred for lymphopenia assessment."],
        ["mono",  "mono_pct", "positive", "derived",       "Monocyte count and percentage represent the same population; absolute count matters in monocytosis and bone-marrow evaluation."],
        ["eosi",  "eosi_pct", "positive", "derived",       "Eosinophil count and percentage both indicate eosinophilia; absolute count is preferred for allergy and parasite-load monitoring."],
        ["baso",  "baso_pct", "positive", "derived",       "Basophil count and percentage represent the same population; marked basophilia raises suspicion for myeloproliferative neoplasm."],
        ["wbc",   "neut",     "positive", "physiological", "Neutrophils comprise 50–70% of WBC; neutrophilia drives most elevated white-cell counts seen in bacterial infection."],
        ["wbc",   "lymph",    "positive", "physiological", "Lymphocytes are the second largest WBC fraction; lymphocytosis shifts WBC upward in viral infections and lymphoid malignancy."],
        // Liver Health
        ["alp",   "ggt",  "positive", "physiological", "GGT elevation confirms hepatic origin of raised ALP; isolated ALP without GGT rise points to bone, not liver."],
        ["alp",   "bili", "positive", "physiological", "Both elevated in obstructive cholestasis; conjugated bilirubin accumulates when bile flow is blocked at duct or canalicular level."],
        ["alt",   "bili", "positive", "physiological", "Hepatocellular damage impairs bilirubin conjugation; jaundice appears when processing capacity is overwhelmed by extensive liver-cell loss."],
        ["fib4",  "alt",  "positive", "derived",       "FIB-4 score uses ALT as a direct numerical input; elevated ALT inflates FIB-4, reflecting hepatic inflammatory and fibrotic activity."],
        ["fib4",  "ast",  "positive", "derived",       "AST is a FIB-4 component; AST:ALT ratio >1 combined with elevated FIB-4 suggests advanced hepatic fibrosis or cirrhosis."],
        ["fib4",  "plt",  "negative", "derived",       "Platelet count is a FIB-4 input; thrombocytopenia in cirrhosis drives FIB-4 upward, marking progression to advanced fibrosis."],
        // Kidney Health
        ["egfr",  "egfrc", "positive", "physiological", "Both estimate glomerular filtration rate; eGFRc (cystatin C) is more accurate in muscle-wasting states where creatinine underestimates GFR."],
        ["ualb",  "creat", "positive", "derived",       "Urine albumin-to-creatinine ratio uses both; ACR corrects for urine concentration, making spot-sample albuminuria reliable."],
        ["ualb",  "egfr",  "negative", "physiological", "Low eGFR and high albuminuria are the two pillars of CKD staging; together they predict renal and cardiovascular outcomes."],
        ["ucr",   "creat", "positive", "physiological", "Urine creatinine reflects tubular secretion; comparison with serum creatinine helps assess both glomerular filtration and tubular function."],
        // Hormonal Health
        ["tsh",   "tpoab", "positive", "physiological", "TPO antibodies attack thyroid peroxidase, impairing hormone synthesis and driving compensatory TSH elevation in autoimmune hypothyroidism."],
        ["tpoab", "tgab",  "positive", "physiological", "Both thyroid autoantibodies coexist in Hashimoto's thyroiditis; TPO Ab is more sensitive while TgAb confirms autoimmune aetiology."],
        ["e2",    "lh",    "positive", "physiological", "Rising estradiol in the follicular phase triggers the LH surge, inducing ovulation at mid-cycle via positive feedback."],
        ["e2",    "prog",  "negative", "physiological", "Estradiol dominates the follicular phase; progesterone dominates the luteal phase — together they map the full menstrual cycle."],
        ["lh",    "fsh",   "positive", "physiological", "LH and FSH are pituitary gonadotropins that coordinate follicular maturation, ovulation, and corpus luteum function."],
        ["amh",   "e2",    "negative", "physiological", "Low AMH signals diminished ovarian reserve; oestradiol may paradoxically rise early as FSH drives fewer remaining follicles harder."],
        // Metabolic Health
        ["bmi",   "glu",   "positive", "physiological", "Excess adiposity drives insulin resistance; fasting glucose rises progressively with increasing BMI within the metabolic syndrome phenotype."],
        ["bmi",   "ins",   "positive", "physiological", "Obesity promotes compensatory hyperinsulinaemia as peripheral tissue sensitivity falls — the hallmark of early insulin resistance."],
        ["bmi",   "hba1c", "positive", "physiological", "Adiposity correlates with glycated haemoglobin; each unit BMI increase raises HbA1c risk via progressive insulin resistance."],
        // Heart Health
        ["lpa",   "ldl",   "positive", "physiological", "Lp(a) adds independent cardiovascular risk beyond LDL; both elevated together substantially increase atherosclerotic event probability."],
        ["lpa",   "tc",    "positive", "physiological", "Lp(a) contributes to total cholesterol burden; its atherogenic impact per unit exceeds LDL, especially above 50 mg/dL."],
        // Inflammation & Immunity
        ["rf",    "esr",   "positive", "physiological", "Rheumatoid factor and ESR both rise in active rheumatoid arthritis; persistent RF with high ESR indicates seropositive inflammatory disease."],
        ["rf",    "crp",   "positive", "physiological", "Both elevated in inflammatory arthritis; CRP tracks acute disease activity while RF confirms seropositive status and joint-destruction risk."],
        // Cancer Screening
        ["ca125", "e2",    "positive", "physiological", "CA-125 is elevated in endometriosis; estradiol drives ectopic endometrial lesion growth, linking ovarian hormone level to tumour marker."],
        // Cross-category
        ["ua",    "creat", "positive", "physiological", "Uric acid and creatinine both accumulate in renal impairment; rising creatinine with hyperuricaemia confirms declining renal clearance capacity."],
        // Viral Studies
        ["vdrl",  "rpr",   "positive", "physiological", "Both non-treponemal syphilis screens detect cardiolipin antibodies; titres rise with active infection and fall with treatment."],
        ["vdrl",  "tpab",  "positive", "physiological", "VDRL screens for syphilis; TP Ab confirms true positives, distinguishing syphilis from biological false-positive reactions."],
        ["rpr",   "tpab",  "positive", "physiological", "RPR is the initial screen; TP Ab confirms syphilis diagnosis, ruling out false positives from lupus or pregnancy."],
        ["vdrl",  "crp",   "positive", "physiological", "Active syphilis drives systemic inflammation; elevated CRP may accompany reactive VDRL in secondary or tertiary disease."],
        ["vdrl",  "esr",   "positive", "physiological", "Spirochaetal infection elevates acute-phase proteins; raised ESR correlates with active syphilis, especially secondary-stage disease."],
        ["hbsag", "hbsab", "negative", "physiological", "HBsAg and HBsAb are mutually exclusive; protective antibody eliminates surface antigen — coexistence only in a rare serological window."],
        ["hbsag", "hbcab", "positive", "physiological", "HBcAb confirms HBsAg as true HBV infection; HBcAb positive with HBsAg negative suggests resolved or occult hepatitis B."],
        ["hbsab", "hbcab", "positive", "physiological", "Both positive indicates resolved past Hepatitis B with natural immunity, distinct from vaccine immunity where only HBsAb is present."],
        ["hbsag", "alt",   "positive", "physiological", "Active HBV infection causes hepatocellular inflammation; ALT elevation directly reflects liver-injury severity in HBsAg-positive patients."],
        ["hbsag", "ast",   "positive", "physiological", "HBV-driven hepatocellular damage elevates AST; AST:ALT ratio above 2:1 suggests transition from acute to chronic hepatitis B."],
        ["hcvab", "alt",   "positive", "physiological", "Chronic HCV infection causes persistent liver inflammation; elevated ALT in HCV Ab-positive patients suggests ongoing viral replication."],
        ["hcvab", "hbsag", "positive", "physiological", "HBV/HCV coinfection accelerates liver fibrosis; reactive HCV Ab patients should always be screened for concurrent Hepatitis B."],
      ];
      for (const [a, b, direction, , note] of newCorrelations) {
        insertCorr.run(uuid(), a, b, direction, note);
        insertCorr.run(uuid(), b, a, direction, note);
      }

      db.pragma("user_version = 16");
    })();
  }

  if (v < 17) {
    // Migration 17: (A) Merge lab-branded / alternate-name duplicates (TSH, FT4, ESR)
    // into their canonical biomarker entries.
    // (B) Delete every biomarker that has never had a test result — keeps the
    //     Library clean. They will be re-created automatically (via the normal
    //     PDF-import + pending-review flow) when a future upload contains them.
    db.transaction(() => {
      // Helper: re-point results from a duplicate name into a canonical biomarker,
      // register aliases, and delete the duplicate row.
      function mergeDuplicate(canonicalName: string, duplicateName: string, aliases: string[]) {
        const canonical = db.prepare(
          "SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?) LIMIT 1"
        ).get(canonicalName) as { id: string } | undefined;
        const duplicate = db.prepare(
          "SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?) LIMIT 1"
        ).get(duplicateName) as { id: string } | undefined;
        if (!canonical || !duplicate || canonical.id === duplicate.id) return;
        db.prepare("UPDATE test_results SET biomarker_id = ? WHERE biomarker_id = ?")
          .run(canonical.id, duplicate.id);
        for (const alias of aliases) {
          db.prepare(
            "INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?, ?)"
          ).run(alias, canonical.id);
        }
        db.prepare("DELETE FROM biomarkers WHERE id = ?").run(duplicate.id);
      }

      // TSH (Roche) → canonical TSH
      mergeDuplicate("TSH", "TSH (Roche)", ["tsh (roche)", "tsh roche", "tsh-roche"]);

      // Free Thyroxine (FT4) → canonical Free T4
      mergeDuplicate("Free T4", "Free Thyroxine (FT4)", [
        "free thyroxine (ft4)", "free thyroxine(ft4)", "thyroxine free (ft4)",
      ]);

      // Erythrocyte Sedimentation Rate (ESR) → canonical ESR
      mergeDuplicate("ESR", "Erythrocyte Sedimentation Rate (ESR)", [
        "erythrocyte sedimentation rate (esr)", "erythrocyte sedimentation rate",
        "sed rate (esr)",
      ]);

      // Part B: delete every biomarker that has no test results at all.
      // reference_ranges, biomarker_aliases, and pending_biomarkers all
      // cascade-delete when the parent biomarker row is removed.
      // Skip in the test environment — a fresh test DB has no production
      // test_results, so this would wipe the entire seeded catalog.
      if (!process.env.TEST_DB_PATH) {
        db.prepare(`
          DELETE FROM biomarkers
          WHERE id NOT IN (SELECT DISTINCT biomarker_id FROM test_results)
        `).run();
      }

      db.pragma("user_version = 17");
    })();
  }

  if (v < 18) {
    // Migration 18: IVF cycle tracking — ivf_cycles + stim_cycle_days tables.
    // ivf_cycles links to life_events via SET NULL FK (cycle deletion preserves timeline).
    // stim_cycle_days stores per-day stim data; labs (E2/LH/P4/FSH) are synced atomically
    // to test_results — this table stores no lab columns itself.
    // Also ensures core fertility biomarkers (e2, lh, prog, fsh) exist for lab sync.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ivf_cycles (
          id               TEXT PRIMARY KEY,
          life_event_id    TEXT REFERENCES life_events(id) ON DELETE SET NULL,
          name             TEXT NOT NULL,
          start_date       TEXT NOT NULL,
          retrieval_date   TEXT,
          status           TEXT NOT NULL DEFAULT 'planned',
          protocol         TEXT,
          clinic_name      TEXT,
          doctor_name      TEXT,
          notes            TEXT,
          created_at       TEXT DEFAULT (datetime('now')),
          updated_at       TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS stim_cycle_days (
          id               TEXT PRIMARY KEY,
          cycle_id         TEXT NOT NULL REFERENCES ivf_cycles(id) ON DELETE CASCADE,
          date             TEXT NOT NULL,
          cycle_day        INTEGER,
          day_type         TEXT DEFAULT 'monitoring',
          medications      TEXT NOT NULL DEFAULT '[]',
          follicles        TEXT NOT NULL DEFAULT '[]',
          endo_thickness   REAL,
          trigger_data     TEXT,
          clinical_notes   TEXT NOT NULL DEFAULT '[]',
          source           TEXT NOT NULL DEFAULT 'manual',
          created_at       TEXT DEFAULT (datetime('now')),
          updated_at       TEXT DEFAULT (datetime('now')),
          UNIQUE(cycle_id, date)
        );
      `);

      // Ensure core stim-lab biomarkers exist (migration 17 may have deleted them
      // if the user had no prior test results for these markers).
      db.prepare(`INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit, phase_dependent, gender_dependent)
                  VALUES ('e2', 'hormones', 'Estradiol (E2)', 'pmol/L', 1, 1)`).run();
      db.prepare(`INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit, phase_dependent, gender_dependent)
                  VALUES ('lh', 'hormones', 'Luteinising Hormone (LH)', 'IU/L', 1, 1)`).run();
      db.prepare(`INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit, phase_dependent, gender_dependent)
                  VALUES ('prog', 'hormones', 'Progesterone', 'nmol/L', 1, 1)`).run();
      db.prepare(`INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit, phase_dependent, gender_dependent)
                  VALUES ('fsh', 'hormones', 'Follicular Stimulating Hormone (FSH)', 'IU/L', 1, 1)`).run();

      db.pragma("user_version = 18");
    })();
  }

  if (v < 19) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ivf_retrieval_outcomes (
          id                TEXT PRIMARY KEY,
          cycle_id          TEXT NOT NULL REFERENCES ivf_cycles(id) ON DELETE CASCADE,
          retrieval_date    TEXT,
          eggs_retrieved    INTEGER,
          eggs_mature       INTEGER,
          eggs_fertilized   INTEGER,
          blastocysts       TEXT NOT NULL DEFAULT '[]',
          pgt_a_done        INTEGER NOT NULL DEFAULT 0,
          euploid_count     INTEGER,
          outcome_notes     TEXT,
          discussion_points TEXT NOT NULL DEFAULT '[]',
          status            TEXT NOT NULL DEFAULT 'completed',
          created_at        TEXT DEFAULT (datetime('now')),
          updated_at        TEXT DEFAULT (datetime('now'))
        );
      `);
      db.pragma("user_version = 19");
    })();
  }

  if (v < 20) {
    // Migration 20 (Sprint L): AI Prompt Settings CMS.
    // Singleton app_settings row holds operator-customised LLM system prompts.
    // NULL column = use the built-in constant. Custom prompts apply to NEW LLM
    // calls only — cached report_insights rows are never regenerated.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          id              TEXT PRIMARY KEY DEFAULT 'default',
          insights_prompt TEXT,
          enrich_prompt   TEXT,
          updated_at      TEXT DEFAULT (datetime('now'))
        );
      `);
      db.prepare("INSERT OR IGNORE INTO app_settings (id) VALUES ('default')").run();
      db.pragma("user_version = 20");
    })();
  }

  if (v < 21) {
    // Migration 21 (Sprint N): Retest Schedule + Life-Event Correlations.
    // - retest_interval_days: per-biomarker default retest cadence (NULL = no cadence).
    // - retest_treatment_rules: treatment-driven retest windows (e.g. retest TSH 6 weeks
    //   after a levothyroxine dose change), matched by life-event kind + label LIKE pattern.
    // - country_code/latitude_band on user_profile: locale relevance filter (suppress
    //   climate-irrelevant insights; consumed by the AI Analysis payload).
    // - retest_templates/correlation_templates on app_settings: CMS-editable copy
    //   (NULL = use built-in defaults). Follows Sprint L's column-per-feature pattern.
    db.transaction(() => {
      db.prepare("ALTER TABLE biomarkers ADD COLUMN retest_interval_days INTEGER").run();

      db.exec(`
        CREATE TABLE IF NOT EXISTS retest_treatment_rules (
          id              TEXT PRIMARY KEY,
          biomarker_id    TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
          event_kind      TEXT NOT NULL,
          label_pattern   TEXT NOT NULL,
          interval_days   INTEGER NOT NULL,
          reason_template TEXT NOT NULL
        );
      `);

      db.prepare("ALTER TABLE user_profile ADD COLUMN country_code TEXT").run();
      db.prepare("ALTER TABLE user_profile ADD COLUMN latitude_band TEXT").run();

      db.prepare("ALTER TABLE app_settings ADD COLUMN retest_templates TEXT").run();
      db.prepare("ALTER TABLE app_settings ADD COLUMN correlation_templates TEXT").run();

      // Seed per-biomarker retest cadence (days). Only sets markers that exist.
      const setInterval = db.prepare("UPDATE biomarkers SET retest_interval_days = ? WHERE id = ?");
      const intervals: [number, string[]][] = [
        [365, ["vd", "vb12", "fol", "fer", "hba1c", "tsh", "ft4", "tc", "ldl", "hdl", "apob", "lpa", "crp", "homo", "tpoab", "tgab"]],
        [180, ["iron", "isat", "tibc", "trf", "tghdl"]],
        [730, ["creat", "egfr", "na", "k", "cl", "ca", "phos", "mg", "urea"]],
      ];
      for (const [days, ids] of intervals) {
        for (const id of ids) setInterval.run(days, id);
      }

      // Seed treatment-driven retest rules. label_pattern is a LOWER LIKE pattern;
      // multiple alternatives are stored as separate rows for the same biomarker.
      const insertRule = db.prepare(`
        INSERT OR IGNORE INTO retest_treatment_rules
          (id, biomarker_id, event_kind, label_pattern, interval_days, reason_template)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const checkBio = db.prepare("SELECT 1 FROM biomarkers WHERE id = ?");
      const rules: [string, string, string, string, number, string][] = [
        ["tsh-levothyroxine", "tsh",   "medication", "%levothyroxine%", 42, "Started {eventLabel} on {eventDate} — many guidelines retest TSH ~6 weeks after a dose change."],
        ["tsh-synthroid",     "tsh",   "medication", "%synthroid%",     42, "Started {eventLabel} on {eventDate} — many guidelines retest TSH ~6 weeks after a dose change."],
        ["tsh-levothroid",    "tsh",   "medication", "%levothroid%",    42, "Started {eventLabel} on {eventDate} — many guidelines retest TSH ~6 weeks after a dose change."],
        ["tsh-methimazole",   "tsh",   "medication", "%methimazole%",   42, "Started {eventLabel} on {eventDate} — retest TSH ~6 weeks after an antithyroid dose change."],
        ["tsh-carbimazole",   "tsh",   "medication", "%carbimazole%",   42, "Started {eventLabel} on {eventDate} — retest TSH ~6 weeks after an antithyroid dose change."],
        ["ldl-statin",        "ldl",   "medication", "%statin%",        90, "Started {eventLabel} on {eventDate} — retest lipids ~6–12 weeks after starting; ALT/AST and CK are often checked too."],
        ["fer-iron",          "fer",   "supplement", "%iron%",          90, "Started {eventLabel} on {eventDate} — recheck ferritin ~3 months into supplementation."],
        ["fer-ferrous",       "fer",   "supplement", "%ferrous%",       90, "Started {eventLabel} on {eventDate} — recheck ferritin ~3 months into supplementation."],
        ["vd-vitamind",       "vd",    "supplement", "%vitamin d%",     90, "Started {eventLabel} on {eventDate} — recheck vitamin D ~3 months into supplementation."],
        ["vd-cholecalciferol","vd",    "supplement", "%cholecalciferol%",90,"Started {eventLabel} on {eventDate} — recheck vitamin D ~3 months into supplementation."],
        ["vb12-b12",          "vb12",  "supplement", "%b12%",           90, "Started {eventLabel} on {eventDate} — recheck B12 ~3 months into supplementation."],
        ["hba1c-metformin",   "hba1c", "medication", "%metformin%",     90, "Started {eventLabel} on {eventDate} — HbA1c reflects ~3 months, so recheck about a quarter after a change."],
        ["hba1c-semaglutide", "hba1c", "medication", "%semaglutide%",   90, "Started {eventLabel} on {eventDate} — HbA1c reflects ~3 months, so recheck about a quarter after a change."],
        ["hba1c-ozempic",     "hba1c", "medication", "%ozempic%",       90, "Started {eventLabel} on {eventDate} — HbA1c reflects ~3 months, so recheck about a quarter after a change."],
      ];
      for (const r of rules) {
        if (checkBio.get(r[1])) insertRule.run(...r);
      }

      db.pragma("user_version = 21");
    })();
  }

  if (v < 22) {
    // Migration 22 (Female Lab Intelligence): the foundation for the Clinical Pattern
    // Map. Adds (1) female-context profile fields, (2) a structured symptom intake, and
    // (3) androgen/thyroid biomarkers some pattern detectors (lib/patterns.ts) reason over.
    // All profile columns are nullable (NULL = not provided). Reference ranges for the new
    // markers are best-effort starting points — CMS-tunable via Settings → Library.
    db.transaction(() => {
      // 1. Female-context columns on user_profile.
      for (const col of [
        "life_stage TEXT",        // cycle_optimization | fertility_planning | egg_freezing_ivf | pregnancy_prep | postpartum | perimenopause | performance | longevity | endo_pcos_support
        "fertility_goal TEXT",    // trying_to_conceive | not_trying | preventing | exploring
        "contraception TEXT",     // none | combined_ocp | progestin_only | iud_hormonal | iud_copper | implant | other
        "cycle_regularity TEXT",  // regular | irregular | absent | unknown
        "cycle_length_days INTEGER",
        "period_heaviness TEXT",  // light | moderate | heavy | very_heavy
        "family_history TEXT",    // short free-text notes (e.g. "cardiometabolic, thyroid")
      ]) {
        db.prepare(`ALTER TABLE user_profile ADD COLUMN ${col}`).run();
      }

      // 2. Structured symptom intake (single-user app — no user_id; one row per symptom).
      db.exec(`
        CREATE TABLE IF NOT EXISTS health_symptoms (
          id         TEXT PRIMARY KEY,
          symptom    TEXT NOT NULL,
          severity   TEXT,
          onset      TEXT,
          active     INTEGER NOT NULL DEFAULT 1,
          notes      TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(symptom)
        );
      `);

      // 3. Catalog additions — androgen + thyroid markers used by the pattern detectors.
      const insertBio = db.prepare(`INSERT OR IGNORE INTO biomarkers
        (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      insertBio.run("testo", "hormones", "Total Testosterone", "nmol/L",
        "Primary androgen; elevated in PCOS, low with under-fuelling or pituitary suppression.", 0, 1, 1);
      insertBio.run("shbg", "hormones", "Sex Hormone Binding Globulin (SHBG)", "nmol/L",
        "Carrier protein for sex hormones; low SHBG raises free androgen activity.", 0, 1, 1);
      insertBio.run("dheas", "hormones", "DHEA-Sulphate (DHEA-S)", "μmol/L",
        "Adrenal androgen; elevated in some PCOS and adrenal conditions.", 0, 1, 1);
      insertBio.run("ft3", "hormones", "Free T3", "pmol/L",
        "Active thyroid hormone; low in under-fuelling and hypothyroidism.", 0, 0, 1);

      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges
        (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, gender, age_min, age_max, cycle_phase, label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      ir.run("testo_F", "testo", 0.3, 1.7, null, null, null, "F", null, null, null, "Female");
      ir.run("shbg_F",  "shbg",  30,  90,  null, null, null, "F", null, null, null, "Female");
      ir.run("dheas_F", "dheas", 1.0, 9.0, null, null, null, "F", null, null, null, "Female");
      ir.run("ft3_default", "ft3", 3.1, 6.8, null, null, null, null, null, null, null, "Default");

      const setInterval = db.prepare("UPDATE biomarkers SET retest_interval_days = ? WHERE id = ?");
      for (const id of ["testo", "shbg", "dheas", "ft3"]) setInterval.run(365, id);

      // Aliases for lab-report name variants.
      const insertAlias = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?,?)");
      const aliases: [string, string][] = [
        ["testosterone", "testo"], ["total testosterone", "testo"], ["testosterone total", "testo"], ["testosterone, total", "testo"],
        ["shbg", "shbg"], ["sex hormone binding globulin", "shbg"], ["sex hormone-binding globulin", "shbg"],
        ["dhea-s", "dheas"], ["dheas", "dheas"], ["dhea sulphate", "dheas"], ["dhea sulfate", "dheas"], ["dehydroepiandrosterone sulphate", "dheas"], ["dehydroepiandrosterone sulfate", "dheas"],
        ["free t3", "ft3"], ["ft3", "ft3"], ["free triiodothyronine", "ft3"], ["triiodothyronine free", "ft3"], ["free tri-iodothyronine (ft3)", "ft3"],
      ];
      for (const [a, id] of aliases) insertAlias.run(a, id);

      // Correlations (both directions; guard both ends exist).
      const insertCorr = db.prepare("INSERT OR IGNORE INTO biomarker_correlations (id,biomarker_id,related_id,direction,note) VALUES (?,?,?,?,?)");
      const checkBio = db.prepare("SELECT 1 FROM biomarkers WHERE id = ?");
      const corrs: [string, string, "positive" | "negative", string][] = [
        ["testo", "shbg", "negative", "SHBG binds testosterone; low SHBG raises free (active) androgen even when total testosterone looks normal."],
        ["tsh", "ft3", "negative", "Pituitary feedback: TSH rises as active thyroid hormone (T3) falls."],
        ["ft3", "ft4", "positive", "Free T4 is converted to the active hormone free T3; they usually move together."],
        ["testo", "lh", "positive", "LH drives ovarian androgen output; a high LH:FSH ratio with raised testosterone is a PCOS-type pattern."],
        ["dheas", "testo", "positive", "Both are androgens; adrenal DHEA-S and ovarian testosterone often rise together in hyperandrogenism."],
      ];
      for (const [a, b, dir, note] of corrs) {
        if (checkBio.get(a) && checkBio.get(b)) {
          insertCorr.run(uuid(), a, b, dir, note);
          insertCorr.run(uuid(), b, a, dir, note);
        }
      }

      db.pragma("user_version = 22");
    })();
  }

  if (v < 23) {
    // Migration 23 (Sprint E): Gynaecological Imaging category and biomarkers.
    // Adds scan-derived structural measurements for fibroids, endometriosis, and
    // uterine assessment. Includes scan_findings table for per-fibroid metadata
    // (location, FIGO type, 3D dimensions, cavity involvement).
    db.transaction(() => {
      // 1. New imaging category.
      db.prepare(`INSERT OR IGNORE INTO categories (id, name, description) VALUES (?, ?, ?)`)
        .run("imaging", "Gynaecological Imaging",
             "Scan-derived structural measurements from ultrasound and MRI reports.");

      // 2. Imaging biomarkers (endo_thick is phase_dependent=1; all gender_dependent=0).
      const insertBio = db.prepare(`INSERT OR IGNORE INTO biomarkers
        (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

      insertBio.run("endo_thick", "imaging", "Endometrial Thickness (ET)", "mm",
        "Thickness of the uterine lining on ultrasound; varies with cycle phase and is key for implantation readiness.", 1, 0, 1);
      insertBio.run("jz_thick", "imaging", "Junctional Zone Thickness (JZ)", "mm",
        "Inner myometrial layer thickness; ≥12mm meets MUSA consensus criteria for adenomyosis.", 0, 0, 0);
      insertBio.run("uterine_vol", "imaging", "Uterine Volume", "mL",
        "Total uterine volume on ultrasound; enlarged uterus may indicate fibroids or adenomyosis.", 0, 0, 0);
      insertBio.run("ovarian_vol_l", "imaging", "Left Ovarian Volume", "mL",
        "Left ovarian volume; normal 3–10 mL. Elevated in PCOS; reduced in diminished ovarian reserve.", 0, 0, 0);
      insertBio.run("ovarian_vol_r", "imaging", "Right Ovarian Volume", "mL",
        "Right ovarian volume; normal 3–10 mL. Elevated in PCOS; reduced in diminished ovarian reserve.", 0, 0, 0);
      insertBio.run("endometrioma_size", "imaging", "Endometrioma Size", "mm",
        "Largest diameter of an endometrioma (chocolate cyst); >30mm warrants clinical review.", 0, 0, 0);
      insertBio.run("fibroid_largest", "imaging", "Largest Fibroid Size", "mm",
        "Mean diameter of the dominant or largest fibroid; key metric for monitoring growth over time.", 0, 0, 0);
      insertBio.run("fibroid_count", "imaging", "Fibroid Count", "count",
        "Total number of distinct fibroids identified on scan.", 0, 0, 0);
      insertBio.run("fibroid_vol", "imaging", "Largest Fibroid Volume", "cm³",
        "Volume of the dominant fibroid in cm³; calculated from 3D dimensions or reported directly.", 0, 0, 0);

      // 3. Retest cadence.
      const setInterval = db.prepare("UPDATE biomarkers SET retest_interval_days = ? WHERE id = ?");
      const retestDays: [string, number | null][] = [
        ["endo_thick", null], ["jz_thick", 365], ["uterine_vol", 365],
        ["ovarian_vol_l", 365], ["ovarian_vol_r", 365],
        ["endometrioma_size", 182], ["fibroid_largest", 182],
        ["fibroid_count", 182], ["fibroid_vol", 182],
      ];
      for (const [id, days] of retestDays) setInterval.run(days, id);

      // 4. Reference ranges.
      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges
        (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, gender, age_min, age_max, cycle_phase, label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

      // endo_thick: phase-dependent (phase_dependent=1 → cycle phase selector shown).
      ir.run("endo_thick_default",    "endo_thick", 4, 16, 8, 14, null, null, null, null, null,         "Default");
      ir.run("endo_thick_follicular", "endo_thick", 4, 10, 6,  9, null, null, null, null, "Follicular", "Follicular");
      ir.run("endo_thick_midcycle",   "endo_thick", 7, 14, 8, 14, null, null, null, null, "Mid-cycle",  "Mid-cycle (periovulatory)");
      ir.run("endo_thick_luteal",     "endo_thick", 7, 14, 8, 14, null, null, null, null, "Luteal",     "Luteal");
      ir.run("endo_thick_ivfstim",    "endo_thick", 7, 14, 8, 14, null, null, null, null, "IVF stim",   "IVF stim monitoring");

      // jz_thick: <8mm optimal; 8–<12mm borderline; ≥12mm atrisk (MUSA adenomyosis criterion).
      ir.run("jz_thick_default",         "jz_thick",         null, 12,  null, 8,   null, null, null, null, null, "Default");
      // uterine_vol: ≤120mL optimal; 120–<200mL borderline; ≥200mL atrisk.
      ir.run("uterine_vol_default",      "uterine_vol",      null, 200, null, 120, null, null, null, null, null, "Default");
      // ovarian volumes: 3–10mL normal.
      ir.run("ovarian_vol_l_default",    "ovarian_vol_l",    3,   10,  null, null, null, null, null, null, null, "Default");
      ir.run("ovarian_vol_r_default",    "ovarian_vol_r",    3,   10,  null, null, null, null, null, null, null, "Default");
      // endometrioma: >30mm atrisk; no optimal (any size is a finding).
      ir.run("endometrioma_default",     "endometrioma_size", null, 30, null, null, null, null, null, null, null, "Default");
      // fibroid_largest: ≤50mm optimal; >50–80mm borderline; >80mm atrisk.
      ir.run("fibroid_largest_default",  "fibroid_largest",  null, 80, null, 50,  null, null, null, null, null, "Default");
      // fibroid_count: ≤3 optimal; >3–5 borderline; >5 atrisk.
      ir.run("fibroid_count_default",    "fibroid_count",    null, 5,  null, 3,   null, null, null, null, null, "Default");
      // fibroid_vol: no reference cutoffs (trend-only; status will show as "—").

      // Mark upper bounds for jz_thick and uterine_vol as exclusive (value = ref_max → atrisk).
      db.prepare("UPDATE reference_ranges SET ref_max_inclusive = 0 WHERE id IN ('jz_thick_default', 'uterine_vol_default')").run();

      // 5. scan_findings table for per-lesion metadata.
      db.exec(`
        CREATE TABLE IF NOT EXISTS scan_findings (
          id              TEXT PRIMARY KEY,
          report_id       TEXT REFERENCES lab_reports(id) ON DELETE SET NULL,
          scan_date       TEXT NOT NULL,
          finding_type    TEXT NOT NULL DEFAULT 'fibroid',
          finding_num     INTEGER NOT NULL DEFAULT 1,
          dim_x           REAL,
          dim_y           REAL,
          dim_z           REAL,
          mean_mm         REAL,
          volume_cm3      REAL,
          location        TEXT,
          subtype         TEXT,
          figo_class      TEXT,
          cavity_impact   TEXT,
          notes           TEXT,
          created_at      TEXT DEFAULT (datetime('now')),
          updated_at      TEXT DEFAULT (datetime('now'))
        );
      `);

      // 6. DB aliases for scan report name variants.
      const insertAlias = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?,?)");
      const imagingAliases: [string, string][] = [
        ["endometrial thickness",      "endo_thick"],
        ["endometrial thickness (et)", "endo_thick"],
        ["et",                         "endo_thick"],
        ["endo thickness",             "endo_thick"],
        ["endometrium",                "endo_thick"],
        ["junctional zone",            "jz_thick"],
        ["junctional zone thickness",  "jz_thick"],
        ["jz",                         "jz_thick"],
        ["jz thickness",               "jz_thick"],
        ["uterine volume",             "uterine_vol"],
        ["uterus volume",              "uterine_vol"],
        ["ut volume",                  "uterine_vol"],
        ["left ovarian volume",        "ovarian_vol_l"],
        ["left ovary volume",          "ovarian_vol_l"],
        ["l ovarian volume",           "ovarian_vol_l"],
        ["ovary l volume",             "ovarian_vol_l"],
        ["right ovarian volume",       "ovarian_vol_r"],
        ["right ovary volume",         "ovarian_vol_r"],
        ["r ovarian volume",           "ovarian_vol_r"],
        ["ovary r volume",             "ovarian_vol_r"],
        ["endometrioma",               "endometrioma_size"],
        ["endometrioma size",          "endometrioma_size"],
        ["chocolate cyst",             "endometrioma_size"],
        ["endometrioma diameter",      "endometrioma_size"],
        ["fibroid size",               "fibroid_largest"],
        ["fibroid",                    "fibroid_largest"],
        ["fibroid mean",               "fibroid_largest"],
        ["largest fibroid",            "fibroid_largest"],
        ["dominant fibroid",           "fibroid_largest"],
        ["fibroid mean diameter",      "fibroid_largest"],
        ["fibroid (mean)",             "fibroid_largest"],
        ["fibroid count",              "fibroid_count"],
        ["number of fibroids",         "fibroid_count"],
        ["fibroids",                   "fibroid_count"],
        ["fibroid volume",             "fibroid_vol"],
        ["fibroid vol",                "fibroid_vol"],
        ["fibroid volume (cm3)",       "fibroid_vol"],
      ];
      for (const [alias, bioId] of imagingAliases) insertAlias.run(alias, bioId);

      // 7. Clinical panel.
      db.prepare("INSERT OR IGNORE INTO biomarker_panels (id, name, description) VALUES (?,?,?)")
        .run("gyn_imaging", "Gynaecological Imaging", "Scan-derived structural measurements from ultrasound.");
      const insertMember = db.prepare("INSERT OR IGNORE INTO biomarker_panel_members (panel_id, biomarker_id) VALUES (?,?)");
      const existsBio = db.prepare("SELECT 1 FROM biomarkers WHERE id = ?");
      for (const bid of [
        "endo_thick", "jz_thick", "uterine_vol",
        "fibroid_largest", "fibroid_count", "fibroid_vol",
        "endometrioma_size", "ovarian_vol_l", "ovarian_vol_r",
      ]) {
        if (existsBio.get(bid)) insertMember.run("gyn_imaging", bid);
      }

      db.pragma("user_version = 23");
    })();
  }

  if (v < 24) {
    // Migration 24 (IVF Financials): expense tracking per IVF cycle.
    // ivf_expense_items: line-item costs (medication lump sums + other procedure costs).
    // ivf_coverage:      Medisave / insurance / grant reimbursements.
    // Out-of-pocket = sum(expenses) - sum(coverage) — computed at read time.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ivf_expense_items (
          id            TEXT PRIMARY KEY,
          cycle_id      TEXT NOT NULL REFERENCES ivf_cycles(id) ON DELETE CASCADE,
          category      TEXT NOT NULL,
          name          TEXT NOT NULL,
          quantity      REAL,
          unit          TEXT,
          cost_per_unit REAL,
          total_amount  REAL NOT NULL,
          currency      TEXT NOT NULL DEFAULT 'SGD',
          notes         TEXT,
          created_at    TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS ivf_coverage (
          id             TEXT PRIMARY KEY,
          cycle_id       TEXT NOT NULL REFERENCES ivf_cycles(id) ON DELETE CASCADE,
          coverage_type  TEXT NOT NULL,
          provider_name  TEXT,
          amount         REAL NOT NULL,
          currency       TEXT NOT NULL DEFAULT 'SGD',
          notes          TEXT,
          created_at     TEXT DEFAULT (datetime('now'))
        );
      `);

      db.pragma("user_version = 24");
    })();
  }

  if (v < 25) {
    // Migration 25 — insights critic log. Stage 4 (Clinical Critic) writes any
    // rule violations it catches here; consulted via an admin route for prompt tuning.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS insights_critic_log (
          id           TEXT PRIMARY KEY,
          report_id    TEXT NOT NULL,
          generated_at TEXT NOT NULL,
          violations   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_insights_critic_log_report
          ON insights_critic_log (report_id, generated_at DESC);
      `);
      db.pragma("user_version = 25");
    })();
  }

  if (v < 26) {
    // Migration 26 — Biomarker freshness scoring + temporal compatibility.
    // - volatility_class on biomarkers: 10-class clinical taxonomy that encodes both
    //   volatility AND "how to use old result" framing for the LLM. Source of truth for
    //   freshness; retest_interval_days becomes an optional per-biomarker override.
    // - freshness_windows on app_settings: CMS-editable JSON map keyed by class
    //   (NULL = use code defaults in lib/freshness.ts).
    // - freshness_prompt_addition / temporal_compatibility_prompt_addition: CMS-editable
    //   prompt fragment overrides that substitute the default text in Stages 1 and 2.
    // No UPDATE on test_results — freshness is computed at read time.
    db.transaction(() => {
      db.prepare(`
        ALTER TABLE biomarkers ADD COLUMN volatility_class TEXT
          CHECK (volatility_class IN (
            'stable_genetic',
            'structural_imaging',
            'glycemic',
            'lipid',
            'ovarian_reserve',
            'nutrient',
            'liver_enzyme',
            'inflammation',
            'reproductive_hormone',
            'urine'
          ))
      `).run();

      db.prepare("ALTER TABLE app_settings ADD COLUMN freshness_windows TEXT").run();
      db.prepare("ALTER TABLE app_settings ADD COLUMN freshness_prompt_addition TEXT").run();
      db.prepare("ALTER TABLE app_settings ADD COLUMN temporal_compatibility_prompt_addition TEXT").run();

      // ── Backfill volatility_class. Lists mirror the user's clinical taxonomy. ────
      const ph = (n: number) => Array(n).fill("?").join(",");
      const setClass = (cls: string, ids: string[]) => {
        if (ids.length === 0) return;
        db.prepare(`UPDATE biomarkers SET volatility_class = ? WHERE id IN (${ph(ids.length)})`).run(cls, ...ids);
      };

      setClass("stable_genetic", ["lpa"]);
      // structural_imaging: all biomarkers in the imaging category (v23 sprint), plus any future dxa/cac.
      db.prepare("UPDATE biomarkers SET volatility_class = 'structural_imaging' WHERE category_id = 'imaging' OR id IN ('dxa','cac')").run();
      setClass("glycemic", ["hba1c", "eag", "glu", "ins", "homa"]);
      setClass("lipid", ["tc", "ldl", "hdl", "trig", "apob", "ratio", "tghdl"]);
      setClass("ovarian_reserve", ["amh"]);
      setClass("liver_enzyme", ["alt", "ast", "ggt", "alp", "bili", "fib4", "agr", "tprot", "alb", "glob"]);
      setClass("inflammation", [
        "crp", "esr", "wbc", "neut", "lymph", "mono", "eosi", "baso",
        "neut_pct", "lymph_pct", "mono_pct", "eosi_pct", "baso_pct",
        "rdw", "mpv", "rf",
      ]);
      setClass("reproductive_hormone", [
        "fsh", "lh", "e2", "prog",
        "testo", "shbg", "dheas",
        "tsh", "ft4", "ft3", "tpoab", "tgab",
        "ca125",
      ]);
      // urine: dipstick + microscopy markers. Includes "u*" prefixed and "u*_u" suffixed ids.
      setClass("urine", [
        "uph", "usg", "uwbc_u", "urbc_u",
        "uprot", "uglu", "uubg", "uerythro", "ucasts",
        "uketo", "ubili", "uleu", "uery", "unitrite", "urobil",
        "ubact", "uyeast", "ucryst", "uclarity",
      ]);
      // nutrient: nutrients + everything else (electrolytes, kidney panel, blood counts,
      // viral serology, biometrics). Conservative medium-volatility default.
      db.prepare("UPDATE biomarkers SET volatility_class = 'nutrient' WHERE volatility_class IS NULL").run();

      // ── Seed retest_interval_days from class default, but only where currently NULL. ──
      // Preserves v21 overrides and treatment-rule-driven cadences.
      const seedInterval = db.prepare("UPDATE biomarkers SET retest_interval_days = ? WHERE retest_interval_days IS NULL AND volatility_class = ?");
      const intervalDefaults: [number | null, string][] = [
        [null, "stable_genetic"],     // never expires
        [730,  "structural_imaging"], // 24 mo
        [365,  "lipid"],
        [365,  "ovarian_reserve"],
        [365,  "nutrient"],
        [90,   "glycemic"],
        [90,   "liver_enzyme"],
        [56,   "inflammation"],
        [180,  "reproductive_hormone"], // 6 mo general fertility baseline
        [28,   "urine"],
      ];
      for (const [days, cls] of intervalDefaults) {
        if (days != null) seedInterval.run(days, cls);
      }

      db.pragma("user_version = 26");
    })();
  }

  if (v < 27) {
    // Migration 27 (Sprint U Workstream 6): Freshness/volatility_class becomes the
    // sole source of truth for retest cadence. NULL out all retest_interval_days
    // values that v21 and v26 had seeded — those were clinical defaults from before
    // the temporal model existed and now disagree in places (Lp(a) is stable_genetic
    // and should not have an annual cadence; HbA1c is glycemic with a 3-month window,
    // not 12). The retest engine now reads volatility_class through
    // lib/freshness.ts; retest_interval_days is preserved as an *override-only*
    // column for clinicians who later set a per-biomarker exception via the CMS.
    db.transaction(() => {
      db.prepare("UPDATE biomarkers SET retest_interval_days = NULL").run();
      db.pragma("user_version = 27");
    })();
  }

  if (v < 28) {
    // Migration 28 (Sprint U): Urine culture & antibiotic sensitivity as clinical episodes.
    //
    // A urine culture records a point-in-time infection episode — not a recurring patient
    // attribute. Resistance is a property of the bacteria in this specific infection;
    // a new UTI may have an entirely different sensitivity profile. Storing sensitivities
    // as biomarker rows would imply longitudinal trends that are clinically meaningless.
    //
    // Design: extend life_events (kind='infection') with two new linked tables.
    // parent_id on life_events already supports grouping episodes under a parent condition
    // (e.g. "Recurrent UTI" parent → individual episode children).
    db.transaction(() => {
      // Microbiology culture evidence attached to an infection life event.
      // 1:1 with the life_event; 1:N with sensitivity_results.
      db.exec(`
        CREATE TABLE IF NOT EXISTS microbiology_cultures (
          id                TEXT PRIMARY KEY,
          life_event_id     TEXT NOT NULL REFERENCES life_events(id) ON DELETE CASCADE,
          report_id         TEXT REFERENCES lab_reports(id) ON DELETE SET NULL,
          specimen_type     TEXT NOT NULL DEFAULT 'urine',
          organism_name     TEXT,
          viable_count      REAL,
          viable_count_unit TEXT NOT NULL DEFAULT 'CFU/mL',
          growth_result     TEXT NOT NULL DEFAULT 'No Growth',
          notes             TEXT,
          created_at        TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS sensitivity_results (
          id                TEXT PRIMARY KEY,
          culture_id        TEXT NOT NULL REFERENCES microbiology_cultures(id) ON DELETE CASCADE,
          antibiotic        TEXT NOT NULL,
          sensitivity_class TEXT NOT NULL CHECK(sensitivity_class IN ('S','I','R')),
          mic_value         REAL,
          mic_unit          TEXT,
          created_at        TEXT DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_sensitivity_culture
          ON sensitivity_results(culture_id);
      `);

      db.pragma("user_version = 28");
    })();
  }

  if (v < 29) {
    // Migration 29: Re-seed viral study aliases with correct UUID biomarker IDs.
    // Migration 13's seeding used short-form IDs ("vdrl", "hbsab", etc.) that
    // never existed as biomarker rows, so those aliases were silently skipped.
    // Also seeds HAV IgG aliases which were entirely absent from the static map.
    db.transaction(() => {
      const upsert = db.prepare(
        "INSERT INTO biomarker_aliases (alias, biomarker_id) VALUES (?,?) ON CONFLICT(alias) DO UPDATE SET biomarker_id = excluded.biomarker_id"
      );
      const biomarkerExists = db.prepare("SELECT 1 FROM biomarkers WHERE id = ?");
      const viralAliases: [string, string][] = [
        // VDRL
        ["vdrl",                                     "53bd739a-9050-4415-a18e-a616832691fd"],
        ["vdrl test",                                "53bd739a-9050-4415-a18e-a616832691fd"],
        ["venereal disease research laboratory",     "53bd739a-9050-4415-a18e-a616832691fd"],
        ["vdrl (titre)",                             "53bd739a-9050-4415-a18e-a616832691fd"],
        ["vdrl serology",                            "53bd739a-9050-4415-a18e-a616832691fd"],
        ["vdrl syphilis",                            "53bd739a-9050-4415-a18e-a616832691fd"],
        // TP Ab
        ["tp ab",                                    "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["tpab",                                     "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["treponema pallidum antibody",              "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["tppa",                                     "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["tpha",                                     "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["fta-abs",                                  "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["fta abs",                                  "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["syphilis igg",                             "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["t. pallidum ab",                           "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["treponema pallidum haemagglutination",     "97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        ["treponema pallidum particle agglutination","97775a4f-c78f-4b1a-93aa-1e67ae621015"],
        // HIV Ag/Ab Combo
        ["hivcomb",                                  "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv ag/ab combo",                          "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv combo",                                "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv 1/2 ag/ab",                            "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv 4th gen",                              "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv antigen antibody",                     "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv screen",                               "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv ab",                                   "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv antibody",                             "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["4th generation hiv",                       "98753790-b5d2-4388-a970-02d0faf653b5"],
        ["hiv 1/2 antibody",                         "98753790-b5d2-4388-a970-02d0faf653b5"],
        // HBsAg
        ["hbsag",                                    "e1eecc91-c732-4329-885c-0c06f897cdd2"],
        ["hbs ag",                                   "e1eecc91-c732-4329-885c-0c06f897cdd2"],
        ["hepatitis b surface antigen",              "e1eecc91-c732-4329-885c-0c06f897cdd2"],
        ["hbsag (qualitative)",                      "e1eecc91-c732-4329-885c-0c06f897cdd2"],
        ["hep b surface ag",                         "e1eecc91-c732-4329-885c-0c06f897cdd2"],
        ["hepatitis b antigen",                      "e1eecc91-c732-4329-885c-0c06f897cdd2"],
        // HBsAb
        ["hbsab",                                    "07eeb051-fa4b-42d5-bf27-93e70481690c"],
        ["anti-hbs",                                 "07eeb051-fa4b-42d5-bf27-93e70481690c"],
        ["hbs ab",                                   "07eeb051-fa4b-42d5-bf27-93e70481690c"],
        ["hepatitis b surface antibody",             "07eeb051-fa4b-42d5-bf27-93e70481690c"],
        ["hbsab (quantitative)",                     "07eeb051-fa4b-42d5-bf27-93e70481690c"],
        ["anti-hbs ab",                              "07eeb051-fa4b-42d5-bf27-93e70481690c"],
        ["hep b surface ab",                         "07eeb051-fa4b-42d5-bf27-93e70481690c"],
        // HCV Ab
        ["hcvab",                                    "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        ["hcv ab",                                   "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        ["hepatitis c antibody",                     "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        ["anti-hcv",                                 "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        ["hcv antibody",                             "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        ["hep c ab",                                 "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        ["anti-hcv ab",                              "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        ["hepatitis c ab",                           "c706e811-e0b2-40cf-bd26-8584654fd06a"],
        // HAV IgG (new — was entirely absent)
        ["hepatitis a virus igg antibody",           "e7c8de2b-1468-411b-8125-d10f09c51eaf"],
        ["hav igg",                                  "e7c8de2b-1468-411b-8125-d10f09c51eaf"],
        ["anti-hav igg",                             "e7c8de2b-1468-411b-8125-d10f09c51eaf"],
        ["hepatitis a igg",                          "e7c8de2b-1468-411b-8125-d10f09c51eaf"],
        ["hepatitis a antibody igg",                 "e7c8de2b-1468-411b-8125-d10f09c51eaf"],
        ["hav antibody igg",                         "e7c8de2b-1468-411b-8125-d10f09c51eaf"],
      ];
      for (const [alias, id] of viralAliases) {
        if (biomarkerExists.get(id)) upsert.run(alias, id);
      }
      db.pragma("user_version = 29");
    })();
  }

  if (v < 30) {
    // Migration 30: Admin-controlled display order for biomarker categories
    // and biomarkers within each category. Backfills from current UI order so
    // existing screens do not jump after the migration.
    db.transaction(() => {
      db.prepare("ALTER TABLE categories ADD COLUMN sort_order INTEGER").run();
      db.prepare("ALTER TABLE biomarkers ADD COLUMN sort_order INTEGER").run();

      const categories = db.prepare("SELECT id FROM categories ORDER BY rowid").all() as { id: string }[];
      const updateCategoryOrder = db.prepare("UPDATE categories SET sort_order = ? WHERE id = ?");
      categories.forEach((cat, index) => updateCategoryOrder.run(index + 1, cat.id));

      const updateBiomarkerOrder = db.prepare("UPDATE biomarkers SET sort_order = ? WHERE id = ?");
      for (const cat of categories) {
        const biomarkers = db
          .prepare("SELECT id FROM biomarkers WHERE category_id = ? ORDER BY name, rowid")
          .all(cat.id) as { id: string }[];
        biomarkers.forEach((bio, index) => updateBiomarkerOrder.run(index + 1, bio.id));
      }

      db.pragma("user_version = 30");
    })();
  }

  if (v < 31) {
    // Migration 31: Waist-to-Hip Ratio (WHR) — seeded with gender-stratified reference
    // ranges per WHO 2011 guidelines. WHR is a stronger predictor of cardiovascular and
    // metabolic risk than BMI alone because it captures central adiposity independently
    // of overall body size.
    // Thresholds (WHO/Heart Foundation): Men ≥0.90, Women ≥0.85 = substantially increased risk.
    // Optimal targets: Men <0.85, Women <0.80 (longevity-grade evidence).
    db.transaction(() => {
      const biometricsCat = (
        db.prepare("SELECT id FROM categories WHERE LOWER(name) = 'biometrics'").get() as { id: string } | undefined
      )?.id;

      if (!biometricsCat) {
        console.warn("[migration 31] biometrics category not found — skipping WHR seed");
        db.pragma("user_version = 31");
        return;
      }

      db.prepare(`
        INSERT OR IGNORE INTO biomarkers
          (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes, volatility_class)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        "whr", biometricsCat,
        "Waist-to-Hip Ratio (WHR)", "",
        "Ratio of waist to hip circumference; a marker of central adiposity and cardiovascular risk.",
        0, 1, 1, null
      );

      const ir = db.prepare(`
        INSERT OR REPLACE INTO reference_ranges
          (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max,
           ref_text, gender, age_min, age_max, cycle_phase, label,
           ref_min_inclusive, ref_max_inclusive)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      // Male: normal <0.90 (ref_max exclusive), optimal <0.85
      ir.run("whr_M", "whr", null, 0.90, null, 0.85, null, "M", null, null, null, "Male", 1, 0);
      // Female: normal <0.85 (ref_max exclusive), optimal <0.80
      ir.run("whr_F", "whr", null, 0.85, null, 0.80, null, "F", null, null, null, "Female", 1, 0);

      // Aliases for lab-report name variants
      const ia = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?, ?)");
      for (const alias of ["whr", "waist hip ratio", "waist-hip ratio", "waist to hip ratio", "w/h ratio"]) {
        ia.run(alias, "whr");
      }

      // Correlations — look up related biomarkers by name at migration time
      const ic = db.prepare(
        "INSERT OR IGNORE INTO biomarker_correlations (id, biomarker_id, related_id, direction, note) VALUES (?, ?, ?, ?, ?)"
      );
      const byName = (name: string) =>
        (db.prepare("SELECT id FROM biomarkers WHERE LOWER(name) LIKE ?").get(`%${name.toLowerCase()}%`) as { id: string } | undefined)?.id;

      const correlations: [string, "positive" | "negative", string][] = [
        ["body mass index",  "positive", "Both BMI and WHR reflect adiposity; high WHR with normal BMI signals hidden central fat."],
        ["waist circumference", "positive", "Waist circumference is the numerator of WHR; they rise together with abdominal fat."],
        ["triglyceride",    "positive", "Central adiposity drives hepatic triglyceride overproduction and raises serum levels."],
        ["hdl cholesterol", "negative", "Visceral fat lowers HDL-C through increased hepatic lipase activity."],
        ["glucose",         "positive", "Abdominal fat mass promotes insulin resistance, elevating fasting glucose."],
      ];

      for (const [name, direction, note] of correlations) {
        const relId = byName(name);
        if (!relId || relId === "whr") continue;
        const pairId = `whr_${relId.slice(0, 8)}`;
        const revId  = `${relId.slice(0, 8)}_whr`;
        const rev: "positive" | "negative" = direction;
        try {
          ic.run(pairId, "whr", relId, direction, note);
          ic.run(revId,  relId, "whr", rev, note);
        } catch { /* skip if either end already exists */ }
      }

      db.pragma("user_version = 31");
    })();
  }

  if (v < 32) {
    // Migration 32: Live fertility biomarker UUID cleanup.
    //
    // This is a deliberate exception to the normal "metadata-only" migration
    // convention above. Three fertility hormone markers were approved from
    // uploads before their canonical IDs existed in the live DB. Keeping them
    // under UUIDs breaks ID-based panels, aliases, correlations, and pattern
    // detectors, so this migration normalises those uploaded rows in place.
    db.transaction(() => {
      const legacy = {
        testo: "bc968fec-787f-4bd1-a0fe-22d578936a42",
        dheas: "a46bd6c2-c41a-47ee-8e28-2407bd4b5283",
        prolactin: "4df55936-73bc-47de-bac9-8ca4af44c45f",
      };

      const exists = (id: string) =>
        Boolean(db.prepare("SELECT 1 FROM biomarkers WHERE id = ?").get(id));

      const nextCategoryOrder = (
        db.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM categories").get() as { n: number }
      ).n;
      db.prepare(`
        INSERT OR IGNORE INTO categories (id, name, description, sort_order)
        VALUES ('hormones', 'Hormones', 'Endocrine and reproductive hormone markers.', ?)
      `).run(nextCategoryOrder);

      const nextBioOrder = (categoryId: string) =>
        (db.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM biomarkers WHERE category_id = ?")
          .get(categoryId) as { n: number }).n;

      const upsertBio = db.prepare(`
        INSERT INTO biomarkers
          (id, category_id, name, unit, description, phase_dependent, gender_dependent,
           likely_changes, volatility_class, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          category_id = excluded.category_id,
          name = excluded.name,
          unit = excluded.unit,
          description = excluded.description,
          phase_dependent = excluded.phase_dependent,
          gender_dependent = excluded.gender_dependent,
          likely_changes = excluded.likely_changes,
          volatility_class = COALESCE(biomarkers.volatility_class, excluded.volatility_class),
          sort_order = COALESCE(biomarkers.sort_order, excluded.sort_order)
      `);

      const ensureBio = (
        id: string,
        name: string,
        unit: string,
        description: string,
        genderDependent = 1
      ) => {
        upsertBio.run(
          id, "hormones", name, unit, description,
          0, genderDependent, 1, "reproductive_hormone", nextBioOrder("hormones")
        );
      };

      if (exists(legacy.testo) || exists("testo")) {
        ensureBio(
          "testo",
          "Total Testosterone",
          "nmol/L",
          "Primary androgen; elevated in PCOS, low with under-fuelling or pituitary suppression."
        );
      }
      if (exists(legacy.dheas) || exists("dheas")) {
        ensureBio(
          "dheas",
          "DHEA-Sulphate (DHEA-S)",
          "μmol/L",
          "Adrenal androgen; elevated in some PCOS and adrenal conditions."
        );
      }
      if (exists(legacy.prolactin) || exists("prolactin")) {
        ensureBio(
          "prolactin",
          "Prolactin",
          "ug/L",
          "Pituitary hormone involved in lactation and reproductive function."
        );
      }

      // Capture the uploaded Prolactin reference range before removing the UUID row.
      const legacyProlactinRange = db.prepare(`
        SELECT ref_min, ref_max, optimal_min, optimal_max, ref_text
        FROM reference_ranges
        WHERE biomarker_id = ?
        ORDER BY rowid
        LIMIT 1
      `).get(legacy.prolactin) as {
        ref_min: number | null; ref_max: number | null;
        optimal_min: number | null; optimal_max: number | null;
        ref_text: string | null;
      } | undefined;

      const upsertRange = db.prepare(`
        INSERT OR REPLACE INTO reference_ranges
          (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max,
           ref_text, gender, age_min, age_max, cycle_phase, label,
           ref_min_inclusive, ref_max_inclusive)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      if (exists("testo")) {
        upsertRange.run("testo_F", "testo", 0.3, 1.7, null, null, null, "F", null, null, null, "Female", 1, 1);
      }
      if (exists("dheas")) {
        upsertRange.run("dheas_F", "dheas", 1.0, 9.0, null, null, null, "F", null, null, null, "Female", 1, 1);
      }
      if (exists("prolactin")) {
        upsertRange.run(
          "prolactin_F",
          "prolactin",
          legacyProlactinRange?.ref_min ?? 4.8,
          legacyProlactinRange?.ref_max ?? 23.3,
          legacyProlactinRange?.optimal_min ?? null,
          legacyProlactinRange?.optimal_max ?? null,
          legacyProlactinRange?.ref_text ?? null,
          "F",
          null,
          null,
          null,
          "Female",
          1,
          1
        );
      }

      // Historical result cleanup: convert only when the canonical unit changes.
      db.prepare(`
        UPDATE test_results
        SET biomarker_id = 'testo',
            value = value * 3.467,
            lab_unit = COALESCE(lab_unit, 'ng/mL')
        WHERE biomarker_id = ?
      `).run(legacy.testo);
      db.prepare(`
        UPDATE test_results
        SET biomarker_id = 'dheas',
            value = value * 0.02714,
            lab_unit = COALESCE(lab_unit, 'ug/dL')
        WHERE biomarker_id = ?
      `).run(legacy.dheas);
      db.prepare(`
        UPDATE test_results
        SET biomarker_id = 'prolactin'
        WHERE biomarker_id = ?
      `).run(legacy.prolactin);

      const repoint = (canonicalId: string, legacyId: string) => {
        db.prepare("UPDATE pending_biomarkers SET biomarker_id = ? WHERE biomarker_id = ?").run(canonicalId, legacyId);
        db.prepare("UPDATE biomarker_aliases SET biomarker_id = ? WHERE biomarker_id = ?").run(canonicalId, legacyId);
        db.prepare("UPDATE OR IGNORE biomarker_panel_members SET biomarker_id = ? WHERE biomarker_id = ?").run(canonicalId, legacyId);
        db.prepare("DELETE FROM biomarker_panel_members WHERE biomarker_id = ?").run(legacyId);
        db.prepare("UPDATE OR IGNORE biomarker_correlations SET biomarker_id = ? WHERE biomarker_id = ?").run(canonicalId, legacyId);
        db.prepare("UPDATE OR IGNORE biomarker_correlations SET related_id = ? WHERE related_id = ?").run(canonicalId, legacyId);
        db.prepare("DELETE FROM biomarker_correlations WHERE biomarker_id = ? OR related_id = ?").run(legacyId, legacyId);
      };
      repoint("testo", legacy.testo);
      repoint("dheas", legacy.dheas);
      repoint("prolactin", legacy.prolactin);

      // Legacy uploaded ranges were tied to obsolete UUID rows. Keep canonical
      // ranges above as the active metadata so resolveRanges() remains unambiguous.
      db.prepare("DELETE FROM reference_ranges WHERE biomarker_id IN (?, ?, ?)")
        .run(legacy.testo, legacy.dheas, legacy.prolactin);

      const upsertAlias = db.prepare(`
        INSERT INTO biomarker_aliases (alias, biomarker_id)
        VALUES (?, ?)
        ON CONFLICT(alias) DO UPDATE SET biomarker_id = excluded.biomarker_id
      `);
      const aliases: [string, string][] = [
        ["testosterone", "testo"], ["total testosterone", "testo"],
        ["testosterone total", "testo"], ["testosterone, total", "testo"],
        ["dhea-s", "dheas"], ["dheas", "dheas"], ["dhea sulphate", "dheas"],
        ["dhea sulfate", "dheas"], ["dehydroepiandrosterone sulphate", "dheas"],
        ["dehydroepiandrosterone sulfate", "dheas"],
      ];
      if (exists("prolactin")) {
        aliases.push(["prolactin", "prolactin"], ["prl", "prolactin"], ["serum prolactin", "prolactin"]);
      }
      for (const [alias, biomarkerId] of aliases) {
        if (exists(biomarkerId)) upsertAlias.run(alias, biomarkerId);
      }

      const insertCorr = db.prepare(`
        INSERT OR IGNORE INTO biomarker_correlations
          (id, biomarker_id, related_id, direction, note)
        VALUES (?, ?, ?, ?, ?)
      `);
      const addCorrPair = (a: string, b: string, direction: "positive" | "negative", note: string) => {
        if (!exists(a) || !exists(b)) return;
        insertCorr.run(uuid(), a, b, direction, note);
        insertCorr.run(uuid(), b, a, direction, note);
      };
      addCorrPair(
        "testo",
        "shbg",
        "negative",
        "SHBG binds testosterone; low SHBG raises free androgen activity."
      );
      addCorrPair(
        "testo",
        "lh",
        "positive",
        "LH drives ovarian androgen output; high LH with raised testosterone suggests a PCOS-type pattern."
      );
      addCorrPair(
        "dheas",
        "testo",
        "positive",
        "Both are androgens; adrenal DHEA-S and ovarian testosterone often rise together."
      );

      db.prepare("DELETE FROM biomarkers WHERE id IN (?, ?, ?)")
        .run(legacy.testo, legacy.dheas, legacy.prolactin);

      db.pragma("user_version = 32");
    })();
  }

  if (v < 34) {
    // Migration 34: Waist-to-Height Ratio (WHtR) — derived biometric seeded with a
    // universal reference range. Rule of thumb: waist < half your height (WHtR < 0.5).
    // Source: Ashwell & Hsieh 2005 (BMC Medicine); WHO/BHF cardiometabolic risk guidelines.
    // WHtR is body-size-independent — a 5'0" person and a 6'2" person share the same
    // threshold, making it more equitable than absolute waist circumference.
    db.transaction(() => {
      const biometricsCat = (
        db.prepare("SELECT id FROM categories WHERE LOWER(name) = 'biometrics'").get() as { id: string } | undefined
      )?.id;

      if (!biometricsCat) {
        console.warn("[migration 33] biometrics category not found — skipping WHtR seed");
        db.pragma("user_version = 33");
        return;
      }

      const nextSortOrder = (
        db.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM biomarkers WHERE category_id = ?")
          .get(biometricsCat) as { n: number }
      ).n;

      db.prepare(`
        INSERT OR IGNORE INTO biomarkers
          (id, category_id, name, unit, description, phase_dependent, gender_dependent,
           likely_changes, volatility_class, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        "whtr", biometricsCat,
        "Waist-to-Height Ratio (WHtR)", "",
        "Ratio of waist circumference to height; values ≥ 0.5 indicate excess central adiposity and elevated cardiometabolic risk independent of body size.",
        0, 0, 1, "structural_imaging", nextSortOrder
      );

      // Universal reference range: healthy < 0.5 (exclusive upper bound)
      // Optimal: 0.40–0.49 (mid-healthy, avoiding underweight lean mass loss)
      // At risk: 0.5–0.59; High risk: ≥ 0.60 (Ashwell shape chart tiers)
      const ir = db.prepare(`
        INSERT OR REPLACE INTO reference_ranges
          (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max,
           ref_text, gender, age_min, age_max, cycle_phase, label,
           ref_min_inclusive, ref_max_inclusive)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      ir.run("whtr_healthy", "whtr", null, 0.5, 0.40, 0.49, null, null, null, null, null, "Adults - Healthy", 1, 0);
      ir.run("whtr_atrisk",  "whtr", 0.5,  0.6, null, null, null, null, null, null, null, "Adults - At Risk",  1, 0);
      ir.run("whtr_hirisk",  "whtr", 0.6,  null, null, null, null, null, null, null, null, "Adults - High Risk", 1, 1);

      // Aliases
      const ia = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?, ?)");
      for (const alias of [
        "whtr", "waist height ratio", "waist-height ratio",
        "waist to height ratio", "ashwell ratio",
      ]) {
        ia.run(alias, "whtr");
      }

      // Correlations — look up related biomarkers by name at migration time
      const ic = db.prepare(
        "INSERT OR IGNORE INTO biomarker_correlations (id, biomarker_id, related_id, direction, note) VALUES (?, ?, ?, ?, ?)"
      );
      const byName = (fragment: string) =>
        (db.prepare("SELECT id FROM biomarkers WHERE LOWER(name) LIKE ?")
          .get(`%${fragment.toLowerCase()}%`) as { id: string } | undefined)?.id;

      const correlations: [string, "positive" | "negative", string][] = [
        ["waist-to-hip ratio", "positive", "Both WHtR and WHR measure central adiposity; WHtR adds body-size normalisation."],
        ["body mass index",    "positive", "WHtR and BMI both rise with adiposity; WHtR better detects central fat in tall/short individuals."],
        ["triglyceride",       "positive", "Visceral fat in the abdomen drives hepatic triglyceride overproduction and elevates serum levels."],
        ["hdl cholesterol",    "negative", "Central adiposity lowers HDL-C by upregulating hepatic lipase and impairing reverse cholesterol transport."],
        ["glucose",            "positive", "Abdominal fat mass drives insulin resistance, raising fasting glucose independent of total body weight."],
        ["systolic blood pressure", "positive", "Central adiposity activates the renin-angiotensin-aldosterone system and raises blood pressure."],
      ];

      for (const [nameFragment, direction, note] of correlations) {
        const relId = byName(nameFragment);
        if (!relId || relId === "whtr") continue;
        const pairId = `wht_${relId.slice(0, 8)}`;
        const revId  = `${relId.slice(0, 8)}_wht`;
        try {
          ic.run(pairId, "whtr", relId, direction, note);
          ic.run(revId,  relId, "whtr", direction, note);
        } catch { /* skip if pair already exists */ }
      }

      db.pragma("user_version = 34");
    })();
  }

  if (v < 35) {
    // Migration 35: Synthetic lab_reports row to house auto-computed derived results.
    // WHtR and WHR are stored here so they appear in getLatestResults() and trend views.
    db.prepare(`
      INSERT OR IGNORE INTO lab_reports
        (id, report_date, lab_name, file_path, file_hash, created_at)
      VALUES ('__derived__', date('now'), 'Derived Computations', NULL, NULL, datetime('now'))
    `).run();
    db.pragma("user_version = 35");
  }

  if (v < 36) {
    db.prepare("ALTER TABLE app_settings ADD COLUMN per_pattern_prompt TEXT").run();
    db.prepare("ALTER TABLE app_settings ADD COLUMN cross_system_prompt TEXT").run();
    db.prepare("ALTER TABLE app_settings ADD COLUMN action_prompt TEXT").run();
    db.prepare("ALTER TABLE app_settings ADD COLUMN critic_prompt TEXT").run();
    db.pragma("user_version = 36");
  }

  if (v < 37) {
    db.prepare(`
      CREATE TABLE IF NOT EXISTS llm_stage_traces (
        id TEXT PRIMARY KEY,
        generation_id TEXT NOT NULL,
        report_id TEXT,
        stage INTEGER NOT NULL,
        pattern_id TEXT,
        model_used TEXT,
        prompt_hash TEXT NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cache_read_tokens INTEGER,
        latency_ms INTEGER NOT NULL,
        success INTEGER NOT NULL DEFAULT 1,
        error_message TEXT,
        response TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
    db.prepare("CREATE INDEX IF NOT EXISTS idx_lst_generation ON llm_stage_traces(generation_id)").run();
    db.prepare("CREATE INDEX IF NOT EXISTS idx_lst_report ON llm_stage_traces(report_id)").run();
    db.prepare("CREATE INDEX IF NOT EXISTS idx_lst_prompt ON llm_stage_traces(prompt_hash, stage)").run();
    db.prepare(`
      CREATE TABLE IF NOT EXISTS llm_trace_inputs (
        trace_id TEXT PRIMARY KEY REFERENCES llm_stage_traces(id),
        system_prompt TEXT,
        user_message TEXT
      )
    `).run();
    db.prepare("ALTER TABLE app_settings ADD COLUMN trace_insights_enabled INTEGER DEFAULT 0").run();
    db.pragma("user_version = 37");
  }

  if (v < 38) {
    // Migration 38 (Sprint F): Body Imaging — scalable scan_findings schema + kidney biomarkers.
    // Extends scan_findings with structured organ/finding/grading fields so any body part
    // (kidney, liver, thyroid, joints, etc.) can be stored without schema changes.
    // Seeds the first non-reproductive imaging category and 4 kidney biomarkers.
    db.transaction(() => {
      // 1. Extend scan_findings with structured body-imaging columns.
      //    Wrapped individually so a partially-run migration doesn't fail on restart.
      for (const colDef of [
        "organ TEXT",
        "finding_category TEXT",
        "side TEXT",
        "grading_system TEXT",
        "grade TEXT",
      ]) {
        try { db.prepare(`ALTER TABLE scan_findings ADD COLUMN ${colDef}`).run(); } catch { /* already exists */ }
      }

      // 2. Backfill existing gyn rows so queries on the new columns work immediately.
      try {
        db.prepare("UPDATE scan_findings SET organ = 'uterus',  finding_category = 'measurement' WHERE finding_type = 'uterus'").run();
        db.prepare("UPDATE scan_findings SET organ = 'fibroid', finding_category = 'fibroid'     WHERE finding_type = 'fibroid'").run();
      } catch { /* scan_findings missing on DBs that skipped migration 23 */ }

      // 3. New category for non-reproductive body imaging.
      db.prepare(`INSERT OR IGNORE INTO categories (id, name, description) VALUES (?, ?, ?)`)
        .run("imaging_body", "Body Imaging",
             "Structural measurements from non-reproductive imaging (kidney, liver, thyroid, joints, etc.)");

      // 4. Kidney imaging biomarkers.
      const insertBio = db.prepare(`INSERT OR IGNORE INTO biomarkers
        (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

      insertBio.run("kidney_size_r", "imaging_body", "Right Kidney Length", "cm",
        "Length of the right kidney on ultrasound; normal adult range 9–13 cm. Track for atrophy or enlargement.", 0, 0, 0);
      insertBio.run("kidney_size_l", "imaging_body", "Left Kidney Length", "cm",
        "Length of the left kidney on ultrasound; normal adult range 9–13 cm. Track for atrophy or enlargement.", 0, 0, 0);
      insertBio.run("kidney_cyst_size", "imaging_body", "Kidney Cyst Size", "mm",
        "Mean diameter of the largest kidney cyst. Bosniak grade determines clinical significance; track for growth.", 0, 0, 0);
      insertBio.run("kidney_cyst_count", "imaging_body", "Kidney Cyst Count", "count",
        "Total number of kidney cysts. >3 warrants investigation for polycystic kidney disease.", 0, 0, 0);

      // 5. Volatility class and retest interval (structural_imaging = 24-month freshness).
      db.prepare(`UPDATE biomarkers SET volatility_class = 'structural_imaging', retest_interval_days = 730
        WHERE id IN ('kidney_size_r','kidney_size_l','kidney_cyst_size','kidney_cyst_count')`).run();

      // 6. Reference ranges.
      const ir = db.prepare(`INSERT OR REPLACE INTO reference_ranges
        (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, gender, age_min, age_max, cycle_phase, label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

      // Kidney size: 9–13 cm ref; 9–12 cm optimal.
      ir.run("kidney_size_r_default", "kidney_size_r", 9.0, 13.0, 9.0, 12.0, null, null, null, null, null, "Default");
      ir.run("kidney_size_l_default", "kidney_size_l", 9.0, 13.0, 9.0, 12.0, null, null, null, null, null, "Default");
      // Cyst count: ≤1 optimal; ≤3 ref. >3 warrants polycystic kidney follow-up.
      ir.run("kidney_cyst_count_default", "kidney_cyst_count", null, 3, null, 1, null, null, null, null, null, "Default");
      // Cyst size: trend-only (no fixed upper bound — Bosniak grade is the clinical guide).

      // 7. Aliases.
      const insertAlias = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?,?)");
      const bodyAliases: [string, string][] = [
        ["right kidney length",     "kidney_size_r"],
        ["right kidney size",       "kidney_size_r"],
        ["right kidney",            "kidney_size_r"],
        ["kidney right",            "kidney_size_r"],
        ["r kidney",                "kidney_size_r"],
        ["kidney size right",       "kidney_size_r"],
        ["left kidney length",      "kidney_size_l"],
        ["left kidney size",        "kidney_size_l"],
        ["left kidney",             "kidney_size_l"],
        ["kidney left",             "kidney_size_l"],
        ["l kidney",                "kidney_size_l"],
        ["kidney size left",        "kidney_size_l"],
        ["kidney cyst size",        "kidney_cyst_size"],
        ["renal cyst size",         "kidney_cyst_size"],
        ["renal cyst",              "kidney_cyst_size"],
        ["kidney cyst",             "kidney_cyst_size"],
        ["cyst size",               "kidney_cyst_size"],
        ["kidney cyst diameter",    "kidney_cyst_size"],
        ["kidney cyst count",       "kidney_cyst_count"],
        ["number of cysts",         "kidney_cyst_count"],
        ["renal cysts",             "kidney_cyst_count"],
        ["no of cysts",             "kidney_cyst_count"],
      ];
      for (const [alias, bioId] of bodyAliases) insertAlias.run(alias, bioId);

      // 8. Clinical panel.
      db.prepare("INSERT OR IGNORE INTO biomarker_panels (id, name, description) VALUES (?,?,?)")
        .run("body_imaging", "Body Imaging", "Structural measurements from non-reproductive imaging scans.");
      const insertMember = db.prepare("INSERT OR IGNORE INTO biomarker_panel_members (panel_id, biomarker_id) VALUES (?,?)");
      const existsBio = db.prepare("SELECT 1 FROM biomarkers WHERE id = ?");
      for (const bid of ["kidney_size_r", "kidney_size_l", "kidney_cyst_size", "kidney_cyst_count"]) {
        if (existsBio.get(bid)) insertMember.run("body_imaging", bid);
      }

      db.pragma("user_version = 38");
    })();
  }

  if (v < 39) {
    // Migration 39 (Insights traceability): richer per-call LLM trace fields so the
    // Traces UI can show finish reason, full token/cost accounting, provider fallback,
    // exact resolved model, request ids, and refusal/safety — for debugging and eval.
    // Additive only (snapshot rule); each ALTER guarded so a partial run is restartable.
    db.transaction(() => {
      for (const colDef of [
        "finish_reason TEXT",
        "cache_write_tokens INTEGER",
        "total_tokens INTEGER",
        "reasoning_tokens INTEGER",
        "prompt_version INTEGER",
        "max_tokens INTEGER",
        "resolved_model TEXT",
        "request_id TEXT",
        "refusal_safety TEXT",
        "fallback_from TEXT",
        "fallback_reason TEXT",
      ]) {
        try { db.prepare(`ALTER TABLE llm_stage_traces ADD COLUMN ${colDef}`).run(); } catch { /* already exists */ }
      }
      db.pragma("user_version = 39");
    })();
  }

  if (v < 40) {
    // Migration 40: Vaccines / Immunizations module.
    // Creates 6 new tables, seeds 2 guidelines, 10 vaccines, 20 schedules,
    // 3 condition rules, 9 new serology biomarkers, and vaccine-biomarker links.
    db.transaction(() => {
      // ── 1. Tables ──────────────────────────────────────────────────────────
      db.prepare(`CREATE TABLE IF NOT EXISTS vaccines (
        id                    TEXT PRIMARY KEY,
        name                  TEXT NOT NULL,
        abbr                  TEXT,
        type                  TEXT NOT NULL,
        diseases              TEXT NOT NULL DEFAULT '[]',
        about                 TEXT,
        formulation           TEXT,
        side_effects          TEXT DEFAULT '[]',
        interactions          TEXT DEFAULT '[]',
        contraindications     TEXT DEFAULT '[]',
        flags_contraindicated TEXT DEFAULT '[]',
        sort_order            INTEGER DEFAULT 0,
        created_at            TEXT DEFAULT (datetime('now'))
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS vaccine_guidelines (
        id        TEXT PRIMARY KEY,
        name      TEXT NOT NULL,
        full_name TEXT,
        blurb     TEXT
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS vaccine_schedules (
        id             TEXT PRIMARY KEY,
        vaccine_id     TEXT NOT NULL REFERENCES vaccines(id) ON DELETE CASCADE,
        guideline_id   TEXT NOT NULL REFERENCES vaccine_guidelines(id) ON DELETE CASCADE,
        doses          INTEGER,
        booster_months INTEGER,
        age_min        INTEGER,
        age_max        INTEGER,
        note           TEXT,
        UNIQUE(vaccine_id, guideline_id)
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS vaccine_doses (
        id         TEXT PRIMARY KEY,
        vaccine_id TEXT NOT NULL REFERENCES vaccines(id) ON DELETE CASCADE,
        dose_num   INTEGER,
        date       TEXT NOT NULL,
        brand      TEXT,
        location   TEXT,
        provider   TEXT,
        lot_number TEXT,
        file_path  TEXT,
        file_hash  TEXT,
        effects    TEXT DEFAULT '[]',
        flagged    TEXT DEFAULT '[]',
        created_at TEXT DEFAULT (datetime('now'))
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS vaccine_biomarker_links (
        id           TEXT PRIMARY KEY,
        vaccine_id   TEXT NOT NULL REFERENCES vaccines(id) ON DELETE CASCADE,
        biomarker_id TEXT NOT NULL REFERENCES biomarkers(id) ON DELETE CASCADE,
        role         TEXT NOT NULL,
        note         TEXT,
        UNIQUE(vaccine_id, biomarker_id)
      )`).run();

      db.prepare(`CREATE TABLE IF NOT EXISTS vaccine_condition_rules (
        id              TEXT PRIMARY KEY,
        life_event_kind TEXT,
        label_pattern   TEXT,
        flags           TEXT NOT NULL DEFAULT '[]',
        description     TEXT
      )`).run();

      // ── 1b. Ensure vaccine-related categories exist ────────────────────────
      // INSERT OR IGNORE is safe on production (already exist) and on fresh test DBs (absent).
      // sort_order uses 900+ to place these at the end of any ordering on fresh DBs;
      // on production the row already exists so the INSERT is skipped and sort_order unchanged.
      const ics = db.prepare(`INSERT OR IGNORE INTO categories (id, name, description, sort_order) VALUES (?,?,?,?)`);
      ics.run('viral_studies', 'Viral Studies',
        'Viral serology and immunology: hepatitis, VZV, rubella, COVID-19, and related immunity markers.', 900);
      ics.run('cancer_marker', 'Cancer Markers',
        'Tumour markers, cancer screening tests, and HPV-related cervical screening.', 901);
      // 'inflammation' is seeded in migration 1 on full DBs but may be absent in test scaffolds.
      ics.run('inflammation', 'Inflammation & Immunity',
        'Inflammatory markers, immune function, and autoimmune indicators.', 902);

      // Backfill NULL sort_order on any category row (covers imaging_body and similar
      // categories added in later migrations without a sort_order value).
      const nullCats = db.prepare(`SELECT id FROM categories WHERE sort_order IS NULL ORDER BY rowid`)
        .all() as { id: string }[];
      const maxSortRow = db.prepare(`SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories WHERE sort_order IS NOT NULL`).get() as { m: number };
      let nextSort = maxSortRow.m + 1;
      const updateCatSort = db.prepare(`UPDATE categories SET sort_order = ? WHERE id = ?`);
      for (const { id } of nullCats) updateCatSort.run(nextSort++, id);

      // ── 2. Guidelines ──────────────────────────────────────────────────────
      const ig = db.prepare(`INSERT OR IGNORE INTO vaccine_guidelines
        (id, name, full_name, blurb) VALUES (?,?,?,?)`);
      ig.run('sg',  'Singapore MOH', 'National Adult Immunisation Schedule (NAIS)',
        'Singapore Ministry of Health recommended adult immunisation schedule.');
      ig.run('who', 'WHO', 'WHO adult immunization recommendations',
        'World Health Organization recommendations for adults.');

      // ── 3. Vaccine catalog ─────────────────────────────────────────────────
      const iv = db.prepare(`INSERT OR IGNORE INTO vaccines
        (id,name,abbr,type,diseases,about,formulation,side_effects,interactions,contraindications,flags_contraindicated,sort_order)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);

      iv.run('flu','Influenza','FLU','inactivated',
        JSON.stringify(['Influenza A & B']),
        'Seasonal inactivated influenza vaccine. Reformulated yearly to match circulating strains.',
        'Quadrivalent inactivated (QIV), IM',
        JSON.stringify(['Sore arm at injection site','Low-grade fever','Mild fatigue 1–2 days']),
        JSON.stringify(['May be co-administered with most vaccines','Immunosuppressants can blunt response']),
        JSON.stringify(['Severe egg allergy (use egg-free formulation)','Prior anaphylaxis to influenza vaccine']),
        JSON.stringify(['egg']), 1);

      iv.run('tdap','Tdap / Td booster','TDAP','toxoid',
        JSON.stringify(['Tetanus','Diphtheria','Pertussis']),
        'Combined tetanus, diphtheria and acellular pertussis booster. Td (no pertussis) is an alternative.',
        'Tetanus-diphtheria-acellular pertussis toxoid, IM',
        JSON.stringify(['Injection-site pain & swelling','Headache','Mild fever']),
        JSON.stringify(['No significant drug interactions']),
        JSON.stringify(['Encephalopathy within 7 days of prior pertussis dose','Guillain-Barré within 6 weeks of prior tetanus dose']),
        JSON.stringify([]), 2);

      iv.run('covid','COVID-19','COV','mrna',
        JSON.stringify(['SARS-CoV-2']),
        'mRNA COVID-19 vaccine. Annual booster recommended for continued protection against severe disease.',
        'mRNA (spike protein), IM',
        JSON.stringify(['Sore arm','Fatigue','Headache, chills','Transient fever']),
        JSON.stringify(['Can co-administer with influenza vaccine','Immunosuppressants reduce response']),
        JSON.stringify(['History of myocarditis after a prior mRNA dose (caution)','Anaphylaxis to PEG or a prior dose']),
        JSON.stringify([]), 3);

      iv.run('hepb','Hepatitis B','HEPB','subunit',
        JSON.stringify(['Hepatitis B']),
        'Recombinant hepatitis B surface-antigen vaccine. Protects against chronic liver infection.',
        'Recombinant HBsAg, IM',
        JSON.stringify(['Injection-site soreness','Fatigue','Mild fever']),
        JSON.stringify(['No significant interactions']),
        JSON.stringify(['Yeast hypersensitivity (vaccine is yeast-derived)']),
        JSON.stringify([]), 4);

      iv.run('hepa','Hepatitis A','HEPA','inactivated',
        JSON.stringify(['Hepatitis A']),
        'Inactivated hepatitis A vaccine. Recommended for travel and at-risk adults.',
        'Inactivated HAV, IM',
        JSON.stringify(['Sore arm','Headache','Loss of appetite']),
        JSON.stringify(['No significant interactions']),
        JSON.stringify(['Severe reaction to a prior dose']),
        JSON.stringify([]), 5);

      iv.run('mmr','MMR','MMR','live',
        JSON.stringify(['Measles','Mumps','Rubella']),
        'Live attenuated measles, mumps and rubella vaccine. Rubella immunity matters before pregnancy.',
        'Live attenuated, SC',
        JSON.stringify(['Fever 7–12 days after dose','Transient rash','Joint aches']),
        JSON.stringify(['Space ≥4 weeks from other live vaccines','Antibody/immunoglobulin products blunt response']),
        JSON.stringify(['Pregnancy (live vaccine)','Significant immunosuppression','Anaphylaxis to neomycin']),
        JSON.stringify(['no-live']), 6);

      iv.run('var','Varicella','VAR','live',
        JSON.stringify(['Chickenpox (VZV)']),
        'Live attenuated varicella vaccine. Protects against chickenpox.',
        'Live attenuated, SC',
        JSON.stringify(['Injection-site reaction','Mild varicella-like rash','Low-grade fever']),
        JSON.stringify(['Space ≥4 weeks from other live vaccines','Avoid salicylates for 6 weeks after']),
        JSON.stringify(['Pregnancy (live vaccine)','Significant immunosuppression']),
        JSON.stringify(['no-live']), 7);

      iv.run('hpv','HPV','HPV','subunit',
        JSON.stringify(['Human papillomavirus']),
        'Recombinant HPV vaccine. Prevents cervical and other HPV-related cancers.',
        'Recombinant L1 VLP (9-valent), IM',
        JSON.stringify(['Sore arm','Dizziness / fainting','Headache']),
        JSON.stringify(['No significant interactions']),
        JSON.stringify(['Anaphylaxis to a prior dose or yeast']),
        JSON.stringify([]), 8);

      iv.run('pcv','Pneumococcal','PCV','subunit',
        JSON.stringify(['Streptococcus pneumoniae']),
        'Pneumococcal conjugate / polysaccharide vaccine. Protects against pneumonia and invasive disease.',
        'Conjugate (PCV13/20) ± polysaccharide (PPSV23), IM',
        JSON.stringify(['Injection-site pain','Mild fever','Muscle aches']),
        JSON.stringify(['No significant interactions']),
        JSON.stringify(['Severe reaction to a prior dose']),
        JSON.stringify([]), 9);

      iv.run('zoster','Shingles (Zoster)','RZV','subunit',
        JSON.stringify(['Herpes zoster']),
        'Recombinant zoster vaccine. Prevents shingles and post-herpetic neuralgia.',
        'Recombinant glycoprotein E (RZV), IM',
        JSON.stringify(['Notable injection-site pain','Fatigue, myalgia','Fever 2–3 days']),
        JSON.stringify(['No significant interactions']),
        JSON.stringify(['Anaphylaxis to a prior dose']),
        JSON.stringify([]), 10);

      iv.run('typhoid','Typhoid','TYP','inactivated',
        JSON.stringify(['Salmonella typhi (typhoid fever)']),
        'Recommended for travellers to endemic areas, especially South & Southeast Asia, sub-Saharan Africa, and Central America. The injectable Vi polysaccharide (ViPS) vaccine is widely used; an oral live attenuated (Ty21a) alternative is available.',
        'Vi polysaccharide (ViPS), IM — or oral Ty21a capsules',
        JSON.stringify(['Injection-site pain and redness','Low-grade fever','Headache or mild fatigue']),
        JSON.stringify(['Oral Ty21a: avoid antibiotics and antimalarials (proguanil, mefloquine) within 3 days','ViPS injectable can be co-administered with other travel vaccines']),
        JSON.stringify(['Anaphylaxis to a prior typhoid vaccine dose','Oral Ty21a: avoid in immunocompromised individuals']),
        JSON.stringify(['no-live']), 11);

      // ── 4. Schedules (10 vaccines × 2 guidelines) ─────────────────────────
      const is = db.prepare(`INSERT OR IGNORE INTO vaccine_schedules
        (id,vaccine_id,guideline_id,doses,booster_months,age_min,age_max,note)
        VALUES (?,?,?,?,?,?,?,?)`);

      is.run('flu_sg',   'flu','sg',   null,12,null,null,'Annual for all adults; strongly advised in pregnancy.');
      is.run('flu_who',  'flu','who',  null,12,null,null,'Annual, especially in pregnancy & chronic conditions.');
      is.run('tdap_sg',  'tdap','sg',  null,120,null,null,'Booster every 10 years; one Tdap dose in adulthood.');
      is.run('tdap_who', 'tdap','who', null,120,null,null,'Td booster every 10 years; Tdap once in adulthood + each pregnancy.');
      is.run('covid_sg', 'covid','sg', null,12,null,null,'Annual dose recommended, particularly in pregnancy.');
      is.run('covid_who','covid','who',null,12,null,null,'Annual booster for at-risk adults & pregnancy.');
      is.run('hepb_sg',  'hepb','sg',  3,null,null,null,'3-dose series; check anti-HBs if at risk.');
      is.run('hepb_who', 'hepb','who', 3,null,null,null,'3-dose series at 0, 1 and 6 months.');
      is.run('hepa_sg',  'hepa','sg',  2,null,null,null,'2-dose series for travel & at-risk adults.');
      is.run('hepa_who', 'hepa','who', 2,null,null,null,'2 doses, 6–12 months apart, for at-risk adults.');
      is.run('mmr_sg',   'mmr','sg',   2,null,null,null,'2 doses if no evidence of immunity.');
      is.run('mmr_who',  'mmr','who',  2,null,null,null,'2 doses; confirm rubella immunity in those of child-bearing age.');
      is.run('var_sg',   'var','sg',   2,null,null,null,'2 doses for non-immune adults.');
      is.run('var_who',  'var','who',  2,null,null,null,'2 doses ≥4 weeks apart if non-immune.');
      is.run('hpv_sg',   'hpv','sg',   3,null,null,45,'Recommended for women up to age 26 (catch-up to 45).');
      is.run('hpv_who',  'hpv','who',  2,null,null,45,'2–3 doses; catch-up through age 26–45.');
      is.run('pcv_sg',   'pcv','sg',   1,null,65,null,'From age 65; earlier for chronic disease / immunocompromise.');
      is.run('pcv_who',  'pcv','who',  1,null,65,null,'From age 65, or earlier with chronic conditions.');
      is.run('zoster_sg',  'zoster','sg',  2,null,50,null,'2 doses from age 50.');
      is.run('zoster_who', 'zoster','who', 2,null,50,null,'2 doses from age 50.');
      is.run('typhoid_sg', 'typhoid','sg', 1,36,null,null,'For travel to endemic areas; booster every 3 years for ongoing risk.');
      is.run('typhoid_who','typhoid','who',1,36,null,null,'Single dose; booster every 3 years if continued exposure.');

      // ── 5. Condition rules ─────────────────────────────────────────────────
      const icr = db.prepare(`INSERT OR IGNORE INTO vaccine_condition_rules
        (id,life_event_kind,label_pattern,flags,description) VALUES (?,?,?,?,?)`);
      icr.run('rule_no_live_pregnancy','fertility','%preg%',
        JSON.stringify(['no-live']),
        'Pregnancy: live vaccines deferred; inactivated vaccines (flu, Tdap, COVID-19) encouraged.');
      icr.run('rule_no_live_immuno','condition','%immunosuppress%',
        JSON.stringify(['no-live']),
        'Immunosuppression: live vaccines contraindicated; timing consideration for all vaccines.');
      icr.run('rule_egg_allergy','condition','%egg allergy%',
        JSON.stringify(['egg']),
        'Egg allergy: use egg-free influenza formulations; standard flu vaccine generally safe with minor egg allergy.');

      // ── 6. New serology biomarkers ─────────────────────────────────────────
      const ib40 = db.prepare(`INSERT OR IGNORE INTO biomarkers
        (id,category_id,name,unit,description,phase_dependent,gender_dependent,likely_changes)
        VALUES (?,?,?,?,?,0,0,0)`);
      const ir40 = db.prepare(`INSERT OR IGNORE INTO reference_ranges
        (id,biomarker_id,ref_min,ref_max,optimal_min,optimal_max,ref_text,gender,age_min,age_max,cycle_phase,label)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);

      ib40.run('vzv_igm','viral_studies','VZV IgM',null,
        'VZV IgM antibody; indicates recent or active varicella-zoster infection. Limited sensitivity early in disease.');
      ir40.run('vzv_igm_default','vzv_igm',null,null,null,null,'Negative',null,null,null,null,'Default');

      ib40.run('vzv_iga','viral_studies','VZV IgA',null,
        'VZV IgA antibody; plasma indicator of acute herpes zoster reactivation; used alongside IgG.');
      ir40.run('vzv_iga_default','vzv_iga',null,null,null,null,'Negative',null,null,null,null,'Default');

      ib40.run('covid_spike_igg','viral_studies','SARS-CoV-2 Spike IgG','AU/mL',
        'SARS-CoV-2 spike IgG reflecting vaccine- or infection-induced immunity. Quantitative titres track waning protection.');
      ir40.run('covid_spike_igg_default','covid_spike_igg',null,null,null,null,'Reactive (protective)',null,null,null,null,'Default');

      ib40.run('covid_ncap_igg','viral_studies','SARS-CoV-2 Nucleocapsid IgG',null,
        'SARS-CoV-2 nucleocapsid IgG; positive only after natural infection, distinguishing prior infection from vaccination.');
      ir40.run('covid_ncap_igg_default','covid_ncap_igg',null,null,null,null,'Negative',null,null,null,null,'Default');

      ib40.run('tetanus_igg','viral_studies','Tetanus Toxoid IgG','IU/mL',
        'Tetanus toxoid IgG; ≥0.1 IU/mL indicates protective immunity and guides booster timing.');
      ir40.run('tetanus_igg_default','tetanus_igg',0.1,null,0.1,null,null,null,null,null,null,'Default');

      ib40.run('diphtheria_igg','viral_studies','Diphtheria Antitoxin IgG','IU/mL',
        'Diphtheria antitoxin IgG; confirms protective antibody against diphtheria toxin.');
      ir40.run('diphtheria_igg_default','diphtheria_igg',0.1,null,0.1,null,null,null,null,null,null,'Default');

      ib40.run('hpv_dna','cancer_marker','HPV DNA (hrHPV)',null,
        'High-risk HPV DNA cervical screening. The primary test for cervical cancer prevention; co-tested with cytology.');
      ir40.run('hpv_dna_default','hpv_dna',null,null,null,null,'Not Detected',null,null,null,null,'Default');

      ib40.run('pap_smear','cancer_marker','Cervical Cytology (Pap Smear)',null,
        'Cervical cytology using Bethesda classification. Co-tested with HPV DNA. Expected result: Normal.');
      ir40.run('pap_smear_default','pap_smear',null,null,null,null,'Normal',null,null,null,null,'Default');

      // hbcab biomarker row — referenced in biomarker_aliases but row was missing
      ib40.run('hbcab','viral_studies','Hepatitis B Core Antibody',null,
        'Hepatitis B core antibody (anti-HBc); indicates past or present natural HBV infection. Absent after vaccination alone.');
      ir40.run('hbcab_default','hbcab',null,null,null,null,'Negative',null,null,null,null,'Default');

      // ── 7. Aliases for new + existing biomarkers ───────────────────────────
      const ia = db.prepare("INSERT OR IGNORE INTO biomarker_aliases (alias,biomarker_id) VALUES (?,?)");

      // Rubella IgG, Measles IgG, Mumps IgG, VZV IgG: exist in production with UUID IDs
      // (created by uploading lab reports). Seed with stable short IDs only on fresh DBs;
      // on production, find the existing UUID row by name and register missing aliases.
      const lookupOrSeedBio = (
        stableId: string, cat: string, bioName: string, desc: string,
        refText: string, aliases: string[]
      ): string => {
        const ex = db.prepare("SELECT id FROM biomarkers WHERE name = ?")
          .get(bioName) as { id: string } | undefined;
        const id = ex?.id ?? stableId;
        if (!ex) {
          ib40.run(stableId, cat, bioName, null, desc);
          ir40.run(stableId + '_rr', stableId, null, null, null, null, refText,
            null, null, null, null, 'Default');
        }
        for (const a of aliases) ia.run(a, id);
        return id;
      };

      const rubellaId = lookupOrSeedBio('rubella_igg', 'viral_studies', 'Rubella IgG',
        'Rubella (German measles) IgG antibody; protective level confirms immunity. Checked before pregnancy.',
        'Reactive (immune)', ['rubella igg', 'anti-rubella igg', 'rubella antibody igg']);

      const measlesIggId = lookupOrSeedBio('measles_igg', 'inflammation', 'Measles (Rubeola) IgG',
        'Measles IgG antibody; documents immunity from vaccination or past infection.',
        'Reactive (immune)', ['measles igg', 'measles ab, igg', 'measles, immune status']);

      const mumpsIggId = lookupOrSeedBio('mumps_igg', 'inflammation', 'Mumps Antibodies IgG',
        'Mumps IgG antibody; confirms immunity from vaccination or past infection.',
        'Reactive (immune)', ['mumps igg', 'mumps antibody, igg', 'mumps immune status']);

      const vzvIggId = lookupOrSeedBio('vzv_igg', 'inflammation', 'Varicella-Zoster Virus IgG',
        'VZV IgG antibody; marker of past VZV exposure or vaccine-induced immunity.',
        'Reactive (immune)', ['vzv igg', 'varicella igg antibodies', 'anti-vzv igg']);

      // New biomarker aliases
      ia.run('vzv igm', 'vzv_igm');            ia.run('anti-vzv igm', 'vzv_igm');
      ia.run('vzv iga', 'vzv_iga');            ia.run('anti-vzv iga', 'vzv_iga');
      ia.run('sars-cov-2 spike igg', 'covid_spike_igg'); ia.run('anti-s igg', 'covid_spike_igg');
      ia.run('sars-cov-2 nucleocapsid igg', 'covid_ncap_igg'); ia.run('anti-n igg', 'covid_ncap_igg');
      ia.run('tetanus igg', 'tetanus_igg');    ia.run('anti-tt igg', 'tetanus_igg');
      ia.run('diphtheria igg', 'diphtheria_igg'); ia.run('anti-dt igg', 'diphtheria_igg');
      ia.run('hpv dna', 'hpv_dna');           ia.run('hrhpv', 'hpv_dna');
      ia.run('pap smear', 'pap_smear');        ia.run('cervical cytology', 'pap_smear');
      ia.run('hepatitis b core antibody', 'hbcab'); ia.run('anti-hbc total', 'hbcab');

      // ── 8. Vaccine-biomarker links ─────────────────────────────────────────
      const findBio = db.prepare(
        "SELECT biomarker_id FROM biomarker_aliases WHERE alias = ?"
      );
      const bid = (alias: string): string | null =>
        (findBio.get(alias) as { biomarker_id: string } | undefined)?.biomarker_id ?? null;

      const il = db.prepare(`INSERT OR IGNORE INTO vaccine_biomarker_links
        (id,vaccine_id,biomarker_id,role,note) VALUES (?,?,?,?,?)`);

      // tdap
      il.run('vbl_tdap_tet',  'tdap','tetanus_igg',   'immunity','≥0.1 IU/mL confirms protective immunity; guides whether a booster is needed.');
      il.run('vbl_tdap_diph', 'tdap','diphtheria_igg','immunity','Confirms protective antibody against diphtheria toxin.');

      // covid
      il.run('vbl_covid_spike','covid','covid_spike_igg','immunity','Reflects vaccine- or infection-induced immunity. Quantitative titres track waning protection.');
      il.run('vbl_covid_ncap', 'covid','covid_ncap_igg', 'exposure','Positive only after natural infection — distinguishes prior infection from vaccination.');

      // hepb
      const hbsabId = bid('hbsab');
      if (hbsabId) il.run('vbl_hepb_hbsab','hepb',hbsabId,'immunity','HBsAb ≥10 mIU/mL confirms vaccine-induced immunity; checked after series in at-risk adults.');
      const hbsagId = bid('hbsag');
      if (hbsagId) il.run('vbl_hepb_hbsag','hepb',hbsagId,'active','Marks active or chronic HBV infection — a positive result means current infection, not immunity.');
      il.run('vbl_hepb_hbcab','hepb','hbcab','exposure','Indicates past or present natural HBV infection — absent after vaccination alone.');

      // hepa
      const havId = bid('hav igg');
      if (havId) il.run('vbl_hepa_hav','hepa',havId,'immunity','Confirms immunity from past infection or vaccination; persists for life.');

      // mmr — rubellaId/measlesIggId/mumpsIggId guaranteed non-null (seeded above if absent)
      il.run('vbl_mmr_rubella','mmr',rubellaId,   'immunity','Key before pregnancy — confirms protection against congenital rubella syndrome.');
      il.run('vbl_mmr_measles','mmr',measlesIggId,'immunity','Documents immunity; reflex testing when vaccination history is uncertain.');
      il.run('vbl_mmr_mumps',  'mmr',mumpsIggId,  'immunity','Confirms immunity to mumps from vaccination or past infection.');

      // var — vzvIggId guaranteed non-null (seeded above if absent)
      il.run('vbl_var_vzvigg','var',vzvIggId,'immunity','Marker of past exposure or immunity (natural or vaccine-induced).');
      il.run('vbl_var_vzvigm','var','vzv_igm','active',  'Indicates recent or active VZV infection.');
      il.run('vbl_var_vzviga','var','vzv_iga','active',  'Used alongside IgG to detect VZV reactivation quickly.');

      // hpv
      il.run('vbl_hpv_hpvdna','hpv','hpv_dna',  'active',   'Detects high-risk HPV types — the primary HPV cervical screening test.');
      il.run('vbl_hpv_pap',   'hpv','pap_smear','screening','Co-tested with HPV DNA to detect cervical cell changes.');

      // zoster (shares VZV biomarkers with var; different vaccine_id avoids unique conflict)
      il.run('vbl_zoster_vzvigg','zoster',vzvIggId,'immunity','Confirms prior VZV exposure — a prerequisite for shingles reactivation.');
      il.run('vbl_zoster_vzvigm','zoster','vzv_igm','active', 'Suggests recent or active herpes zoster reactivation.');
      il.run('vbl_zoster_vzviga','zoster','vzv_iga','active', 'Highly useful plasma indicator of acute herpes zoster reactivation.');

      db.pragma("user_version = 40");
    })();
  }

  if (v < 41) {
    db.transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO vaccines
        (id,name,abbr,type,diseases,about,formulation,side_effects,interactions,contraindications,flags_contraindicated,sort_order)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        'typhoid','Typhoid','TYP','inactivated',
        JSON.stringify(['Salmonella typhi (typhoid fever)']),
        'Recommended for travellers to endemic areas, especially South & Southeast Asia, sub-Saharan Africa, and Central America. The injectable Vi polysaccharide (ViPS) vaccine is widely used; an oral live attenuated (Ty21a) alternative is available.',
        'Vi polysaccharide (ViPS), IM — or oral Ty21a capsules',
        JSON.stringify(['Injection-site pain and redness','Low-grade fever','Headache or mild fatigue']),
        JSON.stringify(['Oral Ty21a: avoid antibiotics and antimalarials (proguanil, mefloquine) within 3 days','ViPS injectable can be co-administered with other travel vaccines']),
        JSON.stringify(['Anaphylaxis to a prior typhoid vaccine dose','Oral Ty21a: avoid in immunocompromised individuals']),
        JSON.stringify(['no-live']), 11);

      db.prepare(`INSERT OR IGNORE INTO vaccine_schedules
        (id,vaccine_id,guideline_id,doses,booster_months,age_min,age_max,note)
        VALUES (?,?,?,?,?,?,?,?)`).run('typhoid_sg','typhoid','sg',1,36,null,null,'For travel to endemic areas; booster every 3 years for ongoing risk.');
      db.prepare(`INSERT OR IGNORE INTO vaccine_schedules
        (id,vaccine_id,guideline_id,doses,booster_months,age_min,age_max,note)
        VALUES (?,?,?,?,?,?,?,?)`).run('typhoid_who','typhoid','who',1,36,null,null,'Single dose; booster every 3 years if continued exposure.');

      db.pragma("user_version = 41");
    })();
  }

  if (v < 42) {
    // Migration 42: Treatments + Health Chapters foundation (Epic S0a).
    // ADDITIVE ONLY — creates the generalized spine/catalog/graph tables.
    // No existing table is touched and no data is migrated here; the vaccine
    // data migration + life_events backfill land in a later migration once this
    // schema is verified. outcome_observations / observation_logs are deferred
    // to their own sprints (S6/S7).
    db.transaction(() => {
      db.exec(`
        -- ── Treatments: catalog (definitions) → records (instances) ──────────
        CREATE TABLE IF NOT EXISTS treatment_catalog (
          id                        TEXT PRIMARY KEY,
          type                      TEXT NOT NULL CHECK (type IN ('medication','injection','supplement','vaccine','procedure','physio')),
          name                      TEXT NOT NULL,
          abbr                      TEXT,
          class                     TEXT,
          rxnorm_cui                TEXT,
          about                     TEXT,
          formulation               TEXT,
          default_side_effects      TEXT NOT NULL DEFAULT '[]',
          default_interactions      TEXT NOT NULL DEFAULT '[]',
          default_contraindications TEXT NOT NULL DEFAULT '[]',
          flags                     TEXT NOT NULL DEFAULT '[]',
          enrichment_source         TEXT,
          enrichment_reviewed       INTEGER NOT NULL DEFAULT 0,
          sort_order                INTEGER DEFAULT 0,
          created_at                TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS treatment_groups (
          id         TEXT PRIMARY KEY,
          type       TEXT NOT NULL DEFAULT 'stack' CHECK (type IN ('ivf_cycle','regimen','protocol','course','stack')),
          label      TEXT NOT NULL,
          status     TEXT,
          start_date TEXT,
          end_date   TEXT,
          notes      TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS treatment_records (
          id                    TEXT PRIMARY KEY,
          catalog_id            TEXT REFERENCES treatment_catalog(id) ON DELETE SET NULL,
          group_id              TEXT REFERENCES treatment_groups(id) ON DELETE SET NULL,
          type                  TEXT NOT NULL CHECK (type IN ('medication','injection','supplement','vaccine','procedure','physio')),
          subtype               TEXT,
          label                 TEXT NOT NULL,
          status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','paused','planned','cancelled')),
          start_date            TEXT,
          end_date              TEXT,
          dose                  TEXT,
          schedule              TEXT,
          indication            TEXT,
          provider              TEXT,
          location              TEXT,
          reported_side_effects TEXT NOT NULL DEFAULT '[]',
          notes                 TEXT,
          attributes            TEXT NOT NULL DEFAULT '{}',
          source_file_path      TEXT,
          source_file_hash      TEXT,
          created_at            TEXT DEFAULT (datetime('now'))
        );

        -- thin per-type extension: vaccine-dose specifics on a record of type='vaccine'
        CREATE TABLE IF NOT EXISTS treatment_vaccine_ext (
          record_id  TEXT PRIMARY KEY REFERENCES treatment_records(id) ON DELETE CASCADE,
          dose_num   INTEGER,
          brand      TEXT,
          lot_number TEXT
        );

        -- ── Health Chapters: instance spine + allergy extension ─────────────
        CREATE TABLE IF NOT EXISTS health_chapters (
          id         TEXT PRIMARY KEY,
          domain     TEXT NOT NULL CHECK (domain IN ('condition','infection','msk','allergy','goal')),
          subtype    TEXT,
          parent_id  TEXT REFERENCES health_chapters(id) ON DELETE SET NULL,
          label      TEXT NOT NULL,
          status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','resolved','monitoring','in_remission')),
          start_date TEXT,
          end_date   TEXT,
          severity   TEXT,
          provider   TEXT,
          notes      TEXT,
          attributes TEXT NOT NULL DEFAULT '{}',
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS allergy_ext (
          health_chapter_id TEXT PRIMARY KEY REFERENCES health_chapters(id) ON DELETE CASCADE,
          allergen          TEXT,
          reaction_type     TEXT CHECK (reaction_type IN ('IgE','intolerance')),
          severity          TEXT,
          confirmed         INTEGER NOT NULL DEFAULT 0,
          avoid_flags       TEXT NOT NULL DEFAULT '[]',
          notes             TEXT
        );

        -- ── Cross-cutting polymorphic graph + rule engine ───────────────────
        CREATE TABLE IF NOT EXISTS entity_links (
          id          TEXT PRIMARY KEY,
          source_type TEXT NOT NULL CHECK (source_type IN ('treatment_record','treatment_catalog','treatment_group','health_chapter','biomarker')),
          source_id   TEXT NOT NULL,
          target_type TEXT NOT NULL CHECK (target_type IN ('treatment_record','treatment_catalog','treatment_group','health_chapter','biomarker')),
          target_id   TEXT NOT NULL,
          relation    TEXT NOT NULL CHECK (relation IN ('treats','monitors','targets','contraindicates','interacts_with','caused_by','related')),
          role        TEXT CHECK (role IN ('immunity','active','exposure','screening')),
          source      TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','llm','system')),
          confidence  REAL,
          note        TEXT,
          created_at  TEXT DEFAULT (datetime('now')),
          UNIQUE (source_type, source_id, target_type, target_id, relation)
        );

        CREATE TABLE IF NOT EXISTS interaction_rules (
          id              TEXT PRIMARY KEY,
          scope_type      TEXT NOT NULL CHECK (scope_type IN ('treatment_type','treatment_class','catalog_id','allergen','condition_pattern','flag')),
          scope_value     TEXT,
          trigger_pattern TEXT,
          severity        TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','caution','warning','contra','encourage')),
          flags           TEXT NOT NULL DEFAULT '[]',
          description     TEXT,
          source          TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('llm','user')),
          reviewed        INTEGER NOT NULL DEFAULT 0,
          created_at      TEXT DEFAULT (datetime('now'))
        );

        -- ── Indexes ─────────────────────────────────────────────────────────
        CREATE INDEX IF NOT EXISTS idx_entity_links_source     ON entity_links(source_type, source_id);
        CREATE INDEX IF NOT EXISTS idx_entity_links_target     ON entity_links(target_type, target_id);
        CREATE INDEX IF NOT EXISTS idx_treatment_records_catalog ON treatment_records(catalog_id);
        CREATE INDEX IF NOT EXISTS idx_treatment_records_group   ON treatment_records(group_id);
        CREATE INDEX IF NOT EXISTS idx_treatment_records_type    ON treatment_records(type, status);
        CREATE INDEX IF NOT EXISTS idx_health_chapters_domain    ON health_chapters(domain, status);
        CREATE INDEX IF NOT EXISTS idx_health_chapters_parent    ON health_chapters(parent_id);

        -- ── Polymorphic-link integrity ──────────────────────────────────────
        -- No FK can span (type,id); AFTER DELETE triggers purge dangling links
        -- (the cascade we cannot express via FK). group_id / catalog_id use real
        -- FK ON DELETE SET NULL, so members survive when a stack/catalog is removed.
        CREATE TRIGGER IF NOT EXISTS trg_el_del_treatment_record
          AFTER DELETE ON treatment_records BEGIN
            DELETE FROM entity_links WHERE (source_type='treatment_record' AND source_id=OLD.id)
                                        OR (target_type='treatment_record' AND target_id=OLD.id);
          END;
        CREATE TRIGGER IF NOT EXISTS trg_el_del_treatment_catalog
          AFTER DELETE ON treatment_catalog BEGIN
            DELETE FROM entity_links WHERE (source_type='treatment_catalog' AND source_id=OLD.id)
                                        OR (target_type='treatment_catalog' AND target_id=OLD.id);
          END;
        CREATE TRIGGER IF NOT EXISTS trg_el_del_treatment_group
          AFTER DELETE ON treatment_groups BEGIN
            DELETE FROM entity_links WHERE (source_type='treatment_group' AND source_id=OLD.id)
                                        OR (target_type='treatment_group' AND target_id=OLD.id);
          END;
        CREATE TRIGGER IF NOT EXISTS trg_el_del_health_chapter
          AFTER DELETE ON health_chapters BEGIN
            DELETE FROM entity_links WHERE (source_type='health_chapter' AND source_id=OLD.id)
                                        OR (target_type='health_chapter' AND target_id=OLD.id);
          END;
        CREATE TRIGGER IF NOT EXISTS trg_el_del_biomarker
          AFTER DELETE ON biomarkers BEGIN
            DELETE FROM entity_links WHERE (source_type='biomarker' AND source_id=OLD.id)
                                        OR (target_type='biomarker' AND target_id=OLD.id);
          END;
      `);

      db.pragma("user_version = 42");
    })();
  }

  if (v < 43) {
    // Migration 43 (S3): backfill condition/infection life_events → health_chapters.
    // ADDITIVE COPY, NOT a cutover — life_events is kept intact so existing consumers
    // (charts, clinical engines, insights pipeline, vaccine contraindication engine,
    // cycle-phase resolution) keep working unchanged. Deterministic ids (hc_le_<id>) +
    // INSERT OR IGNORE make it idempotent. The full source-of-truth cutover is deferred
    // to the Insights-Unification backlog + a chart-rework sprint.
    db.transaction(() => {
      const rows = db.prepare(
        "SELECT id, parent_id, label, start_date, end_date, kind, notes FROM life_events WHERE kind IN ('condition','infection')"
      ).all() as { id: string; parent_id: string | null; label: string; start_date: string | null; end_date: string | null; kind: string; notes: string | null }[];
      const migrated = new Set(rows.map(r => r.id));
      const ins = db.prepare(`INSERT OR IGNORE INTO health_chapters
        (id, domain, subtype, parent_id, label, status, start_date, end_date, notes, attributes)
        VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`);
      for (const r of rows) {
        ins.run(`hc_le_${r.id}`, r.kind, r.label, r.end_date ? "resolved" : "active",
          r.start_date ?? null, r.end_date ?? null, r.notes ?? null, JSON.stringify({ source_life_event: r.id }));
      }
      // Second pass: wire episode hierarchy (parent must exist first → no FK ordering issue).
      const upd = db.prepare("UPDATE health_chapters SET parent_id = ? WHERE id = ?");
      for (const r of rows) {
        if (r.parent_id && migrated.has(r.parent_id)) upd.run(`hc_le_${r.parent_id}`, `hc_le_${r.id}`);
      }
      db.pragma("user_version = 43");
    })();
  }

  if (v < 44) {
    // Migration 44 (S6): Fertility under Health Chapters.
    //  (a) widen health_chapters.domain CHECK to add 'reproductive' — a CHECK change
    //      needs a SQLite table rebuild;
    //  (b) add ivf_cycles.health_chapter_id (nullable FK; the cycle survives a chapter delete);
    //  (c) backfill one default Fertility chapter + link existing cycles to it.
    // FKs are toggled off around the rebuild (the pragma is a no-op inside a transaction)
    // and re-validated via foreign_key_check before the version bump. No UPDATE test_results.
    db.pragma("foreign_keys = OFF");
    try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE health_chapters_new (
          id         TEXT PRIMARY KEY,
          domain     TEXT NOT NULL CHECK (domain IN ('condition','infection','msk','allergy','goal','reproductive')),
          subtype    TEXT,
          parent_id  TEXT REFERENCES health_chapters(id) ON DELETE SET NULL,
          label      TEXT NOT NULL,
          status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','resolved','monitoring','in_remission')),
          start_date TEXT,
          end_date   TEXT,
          severity   TEXT,
          provider   TEXT,
          notes      TEXT,
          attributes TEXT NOT NULL DEFAULT '{}',
          created_at TEXT DEFAULT (datetime('now'))
        );
        INSERT INTO health_chapters_new SELECT * FROM health_chapters;
        DROP TABLE health_chapters;
        ALTER TABLE health_chapters_new RENAME TO health_chapters;
        CREATE INDEX IF NOT EXISTS idx_health_chapters_domain ON health_chapters(domain, status);
        CREATE INDEX IF NOT EXISTS idx_health_chapters_parent ON health_chapters(parent_id);
        CREATE TRIGGER IF NOT EXISTS trg_el_del_health_chapter
          AFTER DELETE ON health_chapters BEGIN
            DELETE FROM entity_links WHERE (source_type='health_chapter' AND source_id=OLD.id)
                                        OR (target_type='health_chapter' AND target_id=OLD.id);
          END;
      `);

      // (b)+(c) link column + backfill — only if ivf_cycles exists. The table is
      // created by an earlier migration, so real/fresh DBs always have it here;
      // hand-rolled partial test schemas (e.g. legacy v31) may not.
      const ivfExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ivf_cycles'").get();
      if (ivfExists) {
        const cols = db.prepare("PRAGMA table_info(ivf_cycles)").all() as { name: string }[];
        if (!cols.some(c => c.name === "health_chapter_id")) {
          db.exec("ALTER TABLE ivf_cycles ADD COLUMN health_chapter_id TEXT REFERENCES health_chapters(id) ON DELETE SET NULL");
        }
        const cycles = db.prepare("SELECT id, start_date FROM ivf_cycles").all() as { id: string; start_date: string | null }[];
        if (cycles.length > 0) {
          const earliest = cycles.map(c => c.start_date).filter(Boolean).sort()[0] ?? null;
          db.prepare(`INSERT OR IGNORE INTO health_chapters
            (id, domain, subtype, label, status, start_date, attributes)
            VALUES ('hc_fertility_default', 'reproductive', 'fertility', 'Fertility (IVF)', 'active', ?, ?)`)
            .run(earliest, JSON.stringify({ system: true }));
          db.prepare("UPDATE ivf_cycles SET health_chapter_id = 'hc_fertility_default' WHERE health_chapter_id IS NULL").run();
        }
      }

      // Scoped to the tables this migration rebuilt/altered — the live DB carries
      // unrelated pre-existing dangling FKs (e.g. reference_ranges, test_results)
      // that a whole-DB foreign_key_check would trip on.
      const violations = [
        ...db.prepare("PRAGMA foreign_key_check(health_chapters)").all(),
        ...db.prepare("PRAGMA foreign_key_check(allergy_ext)").all(),
        ...(ivfExists ? db.prepare("PRAGMA foreign_key_check(ivf_cycles)").all() : []),
      ];
      if (violations.length > 0) throw new Error(`Migration 44 FK violations: ${JSON.stringify(violations)}`);
      db.pragma("user_version = 44");
    })();
    } finally {
      db.pragma("foreign_keys = ON");
    }
  }

  if (v < 45) {
    // Migration 45 (S7): observation_logs — polymorphic, time-stamped symptom /
    // side-effect / note entries attached to a treatment_record or health_chapter.
    // Distinct from the global health_symptoms list that feeds the insights pipeline.
    // NOTE: a future health_chapters table-rebuild must recreate trg_ol_del_health_chapter.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS observation_logs (
          id           TEXT PRIMARY KEY,
          subject_type TEXT NOT NULL CHECK (subject_type IN ('treatment_record','health_chapter')),
          subject_id   TEXT NOT NULL,
          kind         TEXT NOT NULL CHECK (kind IN ('symptom','side_effect','note')),
          text         TEXT NOT NULL,
          severity     TEXT CHECK (severity IN ('mild','moderate','severe')),
          logged_at    TEXT NOT NULL,
          duration     TEXT,
          created_at   TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_observation_logs_subject ON observation_logs(subject_type, subject_id);
        CREATE TRIGGER IF NOT EXISTS trg_ol_del_treatment_record
          AFTER DELETE ON treatment_records BEGIN
            DELETE FROM observation_logs WHERE subject_type='treatment_record' AND subject_id=OLD.id;
          END;
        CREATE TRIGGER IF NOT EXISTS trg_ol_del_health_chapter
          AFTER DELETE ON health_chapters BEGIN
            DELETE FROM observation_logs WHERE subject_type='health_chapter' AND subject_id=OLD.id;
          END;
      `);
      db.pragma("user_version = 45");
    })();
  }

  if (v < 46) {
    // Migration 46 (S8): outcome_observations — immutable snapshots of a treatment's
    // effect on a monitored biomarker (baseline → current + % change), recorded by the
    // user. Append-only; never rewrites test_results. Delete trigger purges on treatment
    // removal. (Live outcomes are computed on read; this table pins milestones.)
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS outcome_observations (
          id                  TEXT PRIMARY KEY,
          treatment_record_id TEXT NOT NULL,
          biomarker_id        TEXT NOT NULL,
          baseline_value      REAL,
          baseline_date       TEXT,
          baseline_status     TEXT,
          current_value       REAL,
          current_date        TEXT,
          current_status      TEXT,
          pct_change          REAL,
          note                TEXT,
          recorded_at         TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_outcome_obs_treatment ON outcome_observations(treatment_record_id);
        CREATE TRIGGER IF NOT EXISTS trg_oo_del_treatment_record
          AFTER DELETE ON treatment_records BEGIN
            DELETE FROM outcome_observations WHERE treatment_record_id = OLD.id;
          END;
      `);
      db.pragma("user_version = 46");
    })();
  }

  if (v < 47) {
    // Migration 47 (S5 / Workstream A): generalize interaction_rules into the single
    // contraindication store. Add the 'pattern' scope_type (rules that fire on a
    // detected biomarker pattern) + advisory_subject + requires_active (anticipatory
    // rules that warn about a treatment the user is NOT taking). SQLite can't alter a
    // CHECK in place, so rebuild the (dormant) table preserving any rows. Then seed
    // the 4 legacy detectConflicts rules as DATA (reviewed=1, source='system') so the
    // contraindication logic is no longer hardcoded/over-fitted to one user.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE interaction_rules_new (
          id               TEXT PRIMARY KEY,
          scope_type       TEXT NOT NULL CHECK (scope_type IN ('treatment_type','treatment_class','catalog_id','allergen','condition_pattern','flag','pattern')),
          scope_value      TEXT,
          trigger_pattern  TEXT,
          severity         TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','caution','warning','contra','encourage')),
          flags            TEXT NOT NULL DEFAULT '[]',
          description      TEXT,
          advisory_subject TEXT,
          requires_active  INTEGER NOT NULL DEFAULT 1,
          source           TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('llm','user','system')),
          reviewed         INTEGER NOT NULL DEFAULT 0,
          created_at       TEXT DEFAULT (datetime('now'))
        );
        INSERT INTO interaction_rules_new (id, scope_type, scope_value, trigger_pattern, severity, flags, description, source, reviewed, created_at)
          SELECT id, scope_type, scope_value, trigger_pattern, severity, flags, description, source, reviewed, created_at FROM interaction_rules;
        DROP TABLE interaction_rules;
        ALTER TABLE interaction_rules_new RENAME TO interaction_rules;
        CREATE INDEX IF NOT EXISTS idx_interaction_rules_scope ON interaction_rules(scope_type, scope_value);
      `);

      const ins = db.prepare(`
        INSERT OR IGNORE INTO interaction_rules
          (id, scope_type, scope_value, trigger_pattern, severity, flags, description, advisory_subject, requires_active, source, reviewed)
        VALUES (@id, @scope_type, @scope_value, @trigger_pattern, @severity, @flags, @description, @advisory_subject, @requires_active, 'system', 1)
      `);
      const FERTILITY_TRIGGER = "ivf|egg.?freez|embryo|fertility|trying_to_conceive|pregnan";
      const MOBILITY_TRIGGER = "knee|acl|pcl|meniscus|hip replacement|back injury|spinal|fracture|mobility|lower limb";
      const BULKING_TRIGGER = "performance|bulk|muscle.?gain|hypertrophy|mass.?gain|strength.?training";
      const seeds: Array<Record<string, string | number | null>> = [];
      // 1 — statins contraindicated in pregnancy/fertility (anticipatory, both lipid patterns).
      for (const p of ["cardiometabolic_risk", "insulin_resistance"]) {
        seeds.push({
          id: `seed_statin_fertility_${p}`, scope_type: "pattern", scope_value: p,
          trigger_pattern: FERTILITY_TRIGGER, severity: "contra", requires_active: 0,
          advisory_subject: "statins (HMG-CoA reductase inhibitors)",
          description: "Statins are contraindicated in pregnancy or active fertility treatment — they are teratogenic and should be stopped before conception. Discuss with your doctor.",
        });
      }
      // 2 — clear high-intensity/weight-bearing exercise with physio (anticipatory).
      for (const p of ["cardiometabolic_risk", "insulin_resistance", "bone_mineral_axis"]) {
        seeds.push({
          id: `seed_exercise_mobility_${p}`, scope_type: "pattern", scope_value: p,
          trigger_pattern: MOBILITY_TRIGGER, severity: "warning", requires_active: 0,
          advisory_subject: "high-intensity or weight-bearing exercise",
          description: "An active mobility-limiting condition or recent orthopaedic surgery is logged — clear exercise type and intensity with a physiotherapist first.",
        });
      }
      // 3 — iron overload (active iron + a replete-ferritin pattern context). The
      // exclude_pattern flag encodes "ferritin not low" without a schema change: if
      // iron_depletion is detected the stores are low and the supplement is appropriate.
      seeds.push({
        id: "seed_iron_overload", scope_type: "treatment_class", scope_value: "iron",
        trigger_pattern: "bone_mineral_axis|functional_b_vitamin|thyroid_axis",
        severity: "caution", requires_active: 1, advisory_subject: null,
        flags: '["exclude_pattern:iron_depletion"]',
        description: "An active iron supplement is logged while iron-related markers are replete — continuing or adding iron risks overload. Check with your doctor before adjusting the dose.",
      });
      // 4 — caloric restriction vs muscle-gain goal (anticipatory).
      for (const p of ["insulin_resistance", "cardiometabolic_risk"]) {
        seeds.push({
          id: `seed_caloric_restriction_${p}`, scope_type: "pattern", scope_value: p,
          trigger_pattern: BULKING_TRIGGER, severity: "warning", requires_active: 0,
          advisory_subject: "caloric restriction or weight-loss diet",
          description: "Your goal is muscle gain / performance — blanket caloric restriction conflicts with hypertrophy. A sports dietitian can address metabolic markers without sacrificing muscle.",
        });
      }
      for (const s of seeds) ins.run({ flags: "[]", ...s });

      db.pragma("user_version = 47");
    })();
  }

  if (v < 48) {
    // Workstream C — the Stage-6 LLM judge. `insights_judge_log` is the analytics/
    // trend + CI copy of each report's rubric scores + per-insight confidence (the
    // per-insight chip value also rides on report_insights.content for rendering).
    // `app_settings.judge_prompt` is the CMS-editable rubric prompt (Data & AI tab).
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS insights_judge_log (
          id TEXT PRIMARY KEY,
          report_id TEXT NOT NULL,
          generation_id TEXT,
          prompt_version INTEGER,
          coverage INTEGER,
          clinical_correctness INTEGER,
          register_safety INTEGER,
          overfit INTEGER,
          graceful_sparsity INTEGER,
          overall INTEGER,
          notes TEXT,
          per_insight TEXT,
          model_used TEXT,
          provider_used TEXT,
          latency_ms INTEGER,
          generated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_insights_judge_log_report
          ON insights_judge_log (report_id, generated_at DESC);
      `);
      db.prepare("ALTER TABLE app_settings ADD COLUMN judge_prompt TEXT").run();
      db.pragma("user_version = 48");
    })();
  }

  if (v < 49) {
    // Workstream G — Tier-2 exploratory discovery. `exploratory_insights` is the
    // per-user hypothesis set (research → evaluator survivors), blended into the
    // unified cards at read time. UNIQUE(edge_key) makes re-runs idempotent; the
    // claim_key index backs the semantic (crux) dedup. Two CMS-editable discovery
    // prompts live on app_settings (Data & AI tab).
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS exploratory_insights (
          id TEXT PRIMARY KEY,
          edge_key TEXT NOT NULL UNIQUE,
          claim_key TEXT,
          a_type TEXT, a_id TEXT, a_label TEXT,
          b_type TEXT, b_id TEXT, b_label TEXT,
          relation TEXT, kind TEXT, hypothesis TEXT,
          evidence TEXT,
          assoc_strength TEXT, assoc_note TEXT,
          citation_source TEXT, citation_detail TEXT,
          theme_key TEXT,
          status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible','dismissed')),
          generation_id TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_exploratory_theme ON exploratory_insights (theme_key, status);
        CREATE INDEX IF NOT EXISTS idx_exploratory_claim ON exploratory_insights (claim_key);
      `);
      db.prepare("ALTER TABLE app_settings ADD COLUMN discovery_research_prompt TEXT").run();
      db.prepare("ALTER TABLE app_settings ADD COLUMN discovery_evaluator_prompt TEXT").run();
      db.pragma("user_version = 49");
    })();
  }

  if (v < 50) {
    // Workstream D — Stage-2 decomposition. The single cross-system call is split
    // into a reasoning call (Call A) and a mechanical-readouts call (Call B). Call B
    // gets its own CMS-editable prompt on app_settings (Data & AI tab).
    db.transaction(() => {
      db.prepare("ALTER TABLE app_settings ADD COLUMN cross_system_derived_prompt TEXT").run();
      db.pragma("user_version = 50");
    })();
  }

  if (v < 51) {
    // Migration 51 (C3): idempotent catch-up of the migration-43 backfill. Any condition/
    // infection life_event created AFTER migration 43 (via the Settings tab or the infection
    // review flow, before C3 fixed those birth paths) had no health_chapter. Re-run the copy so
    // health_chapters is the complete canonical home. INSERT OR IGNORE + deterministic
    // hc_le_<id> make it a no-op for rows already migrated. ADDITIVE — life_events kept intact
    // (physical drop is C5); no UPDATE test_results.
    db.transaction(() => {
      const rows = db.prepare(
        "SELECT id, parent_id, label, start_date, end_date, kind, notes FROM life_events WHERE kind IN ('condition','infection')"
      ).all() as { id: string; parent_id: string | null; label: string; start_date: string | null; end_date: string | null; kind: string; notes: string | null }[];
      const ins = db.prepare(`INSERT OR IGNORE INTO health_chapters
        (id, domain, subtype, parent_id, label, status, start_date, end_date, notes, attributes)
        VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`);
      for (const r of rows) {
        ins.run(`hc_le_${r.id}`, r.kind, r.label, r.end_date ? "resolved" : "active",
          r.start_date ?? null, r.end_date ?? null, r.notes ?? null, JSON.stringify({ source_life_event: r.id }));
      }
      // Wire episode hierarchy where the parent chapter exists (parent may have been migrated in 43).
      const upd = db.prepare("UPDATE health_chapters SET parent_id = ? WHERE id = ? AND parent_id IS NULL");
      for (const r of rows) {
        if (r.parent_id && db.prepare("SELECT 1 FROM health_chapters WHERE id = ?").get(`hc_le_${r.parent_id}`)) {
          upd.run(`hc_le_${r.parent_id}`, `hc_le_${r.id}`);
        }
      }
      db.pragma("user_version = 51");
    })();
  }

  if (v < 52) {
    // Migration 52 (C2): idempotent backfill of intervention life_events → treatment_records.
    // Real data has ZERO med/supp/surgery life_events (all interventions were created natively in
    // Treatments), so this migrates 0 rows in production; it exists for completeness + to move any
    // straggler into the canonical model so it surfaces in the Treatments UI. INSERT OR IGNORE +
    // deterministic tr_le_<id> make it a no-op on re-run. ADDITIVE — life_events kept intact (the
    // physical drop is C5); no UPDATE test_results.
    db.transaction(() => {
      const rows = db.prepare(
        "SELECT id, label, kind, dose, start_date, end_date, notes FROM life_events WHERE kind IN ('medication','supplement','surgery')"
      ).all() as { id: string; label: string; kind: string; dose: string | null; start_date: string | null; end_date: string | null; notes: string | null }[];
      const kindToType: Record<string, string> = { medication: "medication", supplement: "supplement", surgery: "procedure" };
      const findCat = db.prepare("SELECT id FROM treatment_catalog WHERE type = ? AND lower(name) = lower(?) LIMIT 1");
      const insCat = db.prepare("INSERT INTO treatment_catalog (id, type, name) VALUES (?, ?, ?)");
      const insRec = db.prepare(`INSERT OR IGNORE INTO treatment_records
        (id, catalog_id, type, label, status, start_date, end_date, dose, notes, attributes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const r of rows) {
        const type = kindToType[r.kind];
        const existing = findCat.get(type, r.label) as { id: string } | undefined;
        let catId = existing?.id;
        if (!catId) { catId = uuid(); insCat.run(catId, type, r.label); }
        insRec.run(`tr_le_${r.id}`, catId, type, r.label, r.end_date ? "completed" : "active",
          r.start_date ?? null, r.end_date ?? null, r.dose ?? null, r.notes ?? null,
          JSON.stringify({ source_life_event: r.id }));
      }
      db.pragma("user_version = 52");
    })();
  }

  if (v < 53) {
    // Migration 53 (C4/C1): idempotent catch-up — any straggler 'IVF stim' fertility life_event
    // not already 1:1-linked from ivf_cycles gets a cycle row, so ivf_cycles is the complete
    // canonical source for IVF windows (resolveRanges step-2, timeline, correlations). Real data:
    // 0 rows (both IVF-stim events are cycle-linked). INSERT OR IGNORE + deterministic
    // ivf_le_<id>; life_event_id doubles as the source_life_event dedup marker. ADDITIVE —
    // life_events kept intact (the physical drop is C5); no UPDATE test_results.
    // FKs toggled off (44/54 pattern): on a post-54 replay, ivf_cycles' rewritten FK
    // clause points at life_events_archive, which the straggler rows are not in yet.
    db.pragma("foreign_keys = OFF");
    try {
    db.transaction(() => {
      // Guards like migration 44: hand-rolled partial test schemas may lack ivf_cycles;
      // and a life_events recreated by the pre-54 gate on a re-run lacks cycle_phase
      // (migration 6 only adds it below v6) — either way no stim windows can exist.
      const ivfExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ivf_cycles'").get();
      const hasPhase = (db.prepare("PRAGMA table_info(life_events)").all() as { name: string }[])
        .some(c => c.name === "cycle_phase");
      const rows = (!ivfExists || !hasPhase) ? [] : db.prepare(`
        SELECT id, label, start_date, end_date FROM life_events
        WHERE kind = 'fertility' AND cycle_phase = 'IVF stim' AND parent_id IS NULL
          AND id NOT IN (SELECT life_event_id FROM ivf_cycles WHERE life_event_id IS NOT NULL)
      `).all() as { id: string; label: string; start_date: string; end_date: string | null }[];
      if (rows.length > 0) {
        // Only materialise the Fertility chapter when there is something to attach.
        const chapterId = ensureFertilityChapter(db);
        const today = new Date().toISOString().slice(0, 10);
        const ins = db.prepare(`INSERT OR IGNORE INTO ivf_cycles
          (id, life_event_id, health_chapter_id, name, start_date, retrieval_date, status)
          VALUES (?, ?, ?, ?, ?, ?, ?)`);
        for (const r of rows) {
          ins.run(`ivf_le_${r.id}`, r.id, chapterId, r.label, r.start_date, r.end_date ?? null,
            r.end_date && r.end_date < today ? "completed" : "active");
        }
      }
      db.pragma("user_version = 53");
    })();
    } finally {
      db.pragma("foreign_keys = ON");
    }
  }

  if (v < 54) {
    // Migration 54 (C5): retire life_events.
    //  (a) Final verify-and-catch-up — any row not yet in its canonical home is migrated by
    //      kind, re-running the migration-51/52/53 bodies (all INSERT OR IGNORE with
    //      deterministic hc_le_/tr_le_/ivf_le_ ids → no-op on re-run; 0 rows expected on real
    //      data). Rows with no canonical home are console.warn'd and PRESERVED in the archive —
    //      never dropped, never a startup failure.
    //  (b) microbiology_cultures FK repoint life_events → health_chapters (table rebuild,
    //      migration-44 pattern; the 1:1 hc_le_<life_event_id> chapter is the new owner).
    //  (c) RENAME life_events → life_events_archive (archive, not DROP — decision 2026-07-02).
    //      NB: SQLite ≥3.25 rewrites ivf_cycles' legacy `REFERENCES life_events(id)` clause to
    //      the archive name — intentional and inert (ON DELETE SET NULL, archive is immutable).
    // FKs toggled off around the rebuild (the pragma is a no-op inside a transaction) and
    // re-validated via scoped foreign_key_check before the version bump. No UPDATE test_results.
    db.pragma("foreign_keys = OFF");
    try {
      db.transaction(() => {
        const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
        const leExists = has("life_events");
        const ivfExists = has("ivf_cycles");

        if (leExists) {
          // (a1) condition/infection stragglers → health_chapters (migration-51 body).
          const condRows = db.prepare(
            "SELECT id, parent_id, label, start_date, end_date, kind, notes FROM life_events WHERE kind IN ('condition','infection')"
          ).all() as { id: string; parent_id: string | null; label: string; start_date: string | null; end_date: string | null; kind: string; notes: string | null }[];
          const insHc = db.prepare(`INSERT OR IGNORE INTO health_chapters
            (id, domain, subtype, parent_id, label, status, start_date, end_date, notes, attributes)
            VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`);
          for (const r of condRows) {
            insHc.run(`hc_le_${r.id}`, r.kind, r.label, r.end_date ? "resolved" : "active",
              r.start_date ?? null, r.end_date ?? null, r.notes ?? null, JSON.stringify({ source_life_event: r.id }));
          }
          const updHcParent = db.prepare("UPDATE health_chapters SET parent_id = ? WHERE id = ? AND parent_id IS NULL");
          for (const r of condRows) {
            if (r.parent_id && db.prepare("SELECT 1 FROM health_chapters WHERE id = ?").get(`hc_le_${r.parent_id}`)) {
              updHcParent.run(`hc_le_${r.parent_id}`, `hc_le_${r.id}`);
            }
          }

          // (a2) med/supp/surgery stragglers → treatment_records (migration-52 body).
          const medRows = db.prepare(
            "SELECT id, label, kind, dose, start_date, end_date, notes FROM life_events WHERE kind IN ('medication','supplement','surgery')"
          ).all() as { id: string; label: string; kind: string; dose: string | null; start_date: string | null; end_date: string | null; notes: string | null }[];
          const kindToType: Record<string, string> = { medication: "medication", supplement: "supplement", surgery: "procedure" };
          const findCat = db.prepare("SELECT id FROM treatment_catalog WHERE type = ? AND lower(name) = lower(?) LIMIT 1");
          const insCat = db.prepare("INSERT INTO treatment_catalog (id, type, name) VALUES (?, ?, ?)");
          const insRec = db.prepare(`INSERT OR IGNORE INTO treatment_records
            (id, catalog_id, type, label, status, start_date, end_date, dose, notes, attributes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
          for (const r of medRows) {
            const type = kindToType[r.kind];
            const existing = findCat.get(type, r.label) as { id: string } | undefined;
            let catId = existing?.id;
            if (!catId) { catId = uuid(); insCat.run(catId, type, r.label); }
            insRec.run(`tr_le_${r.id}`, catId, type, r.label, r.end_date ? "completed" : "active",
              r.start_date ?? null, r.end_date ?? null, r.dose ?? null, r.notes ?? null,
              JSON.stringify({ source_life_event: r.id }));
          }

          // (a3) 'IVF stim' fertility stragglers → ivf_cycles (migration-53 body).
          // Same cycle_phase guard as 53: a gate-recreated life_events lacks the column.
          const hasPhase = (db.prepare("PRAGMA table_info(life_events)").all() as { name: string }[])
            .some(c => c.name === "cycle_phase");
          const stimRows = (!ivfExists || !hasPhase) ? [] : db.prepare(`
            SELECT id, label, start_date, end_date FROM life_events
            WHERE kind = 'fertility' AND cycle_phase = 'IVF stim' AND parent_id IS NULL
              AND id NOT IN (SELECT life_event_id FROM ivf_cycles WHERE life_event_id IS NOT NULL)
          `).all() as { id: string; label: string; start_date: string; end_date: string | null }[];
          if (stimRows.length > 0) {
            const chapterId = ensureFertilityChapter(db);
            const today = new Date().toISOString().slice(0, 10);
            const insCycle = db.prepare(`INSERT OR IGNORE INTO ivf_cycles
              (id, life_event_id, health_chapter_id, name, start_date, retrieval_date, status)
              VALUES (?, ?, ?, ?, ?, ?, ?)`);
            for (const r of stimRows) {
              insCycle.run(`ivf_le_${r.id}`, r.id, chapterId, r.label, r.start_date, r.end_date ?? null,
                r.end_date && r.end_date < today ? "completed" : "active");
            }
          }

          // (a4) Verify — classify every row; homeless rows survive in the archive.
          const trSources = new Set<string>();
          for (const t of db.prepare("SELECT attributes FROM treatment_records WHERE attributes LIKE '%source_life_event%'").all() as { attributes: string }[]) {
            try { const src = JSON.parse(t.attributes)?.source_life_event; if (src) trSources.add(String(src)); } catch { /* ignore */ }
          }
          const hasHc = db.prepare("SELECT 1 FROM health_chapters WHERE id = ?");
          const hasTr = db.prepare("SELECT 1 FROM treatment_records WHERE id = ?");
          const hasCycle = ivfExists ? db.prepare("SELECT 1 FROM ivf_cycles WHERE life_event_id = ?") : null;
          const homeless = (db.prepare("SELECT id, kind, label, parent_id FROM life_events").all() as
            { id: string; kind: string; label: string; parent_id: string | null }[]).filter(r => {
            if (r.kind === "condition" || r.kind === "infection") return !hasHc.get(`hc_le_${r.id}`);
            if (r.kind === "medication" || r.kind === "supplement" || r.kind === "surgery")
              return !hasTr.get(`tr_le_${r.id}`) && !trSources.has(r.id);
            if (r.kind === "fertility") return !hasCycle?.get(r.id);
            return true;
          });
          if (homeless.length > 0) {
            console.warn(`[migration 54] ${homeless.length} life_events row(s) have no canonical home — ` +
              `preserved in life_events_archive: ${homeless.map(r => `${r.kind}:"${r.label}" (${r.id})`).join(", ")}`);
          }
        }

        // (b) microbiology_cultures → health_chapters FK repoint.
        const MC_COLUMNS = `
          id                TEXT PRIMARY KEY,
          health_chapter_id TEXT NOT NULL REFERENCES health_chapters(id) ON DELETE CASCADE,
          report_id         TEXT REFERENCES lab_reports(id) ON DELETE SET NULL,
          specimen_type     TEXT NOT NULL DEFAULT 'urine',
          organism_name     TEXT,
          viable_count      REAL,
          viable_count_unit TEXT NOT NULL DEFAULT 'CFU/mL',
          growth_result     TEXT NOT NULL DEFAULT 'No Growth',
          notes             TEXT,
          created_at        TEXT DEFAULT (datetime('now'))`;
        if (!has("microbiology_cultures")) {
          // Hand-rolled partial test schemas may lack the table — create it in the new shape.
          db.exec(`CREATE TABLE microbiology_cultures (${MC_COLUMNS});`);
        } else {
          const mcCols = db.prepare("PRAGMA table_info(microbiology_cultures)").all() as { name: string }[];
          if (!mcCols.some(c => c.name === "health_chapter_id")) {
            // Safety net: any culture whose hc_le_ chapter is still missing after (a1) gets one
            // created from its life_event row (cultures only attach to infections, but guard).
            if (leExists) {
              const orphans = db.prepare(`
                SELECT DISTINCT le.id, le.label, le.start_date, le.end_date, le.notes
                FROM microbiology_cultures mc JOIN life_events le ON le.id = mc.life_event_id
                WHERE NOT EXISTS (SELECT 1 FROM health_chapters h WHERE h.id = 'hc_le_' || le.id)
              `).all() as { id: string; label: string; start_date: string | null; end_date: string | null; notes: string | null }[];
              const insOrphanHc = db.prepare(`INSERT OR IGNORE INTO health_chapters
                (id, domain, subtype, parent_id, label, status, start_date, end_date, notes, attributes)
                VALUES (?, 'infection', NULL, NULL, ?, ?, ?, ?, ?, ?)`);
              for (const o of orphans) {
                insOrphanHc.run(`hc_le_${o.id}`, o.label, o.end_date ? "resolved" : "active",
                  o.start_date ?? null, o.end_date ?? null, o.notes ?? null, JSON.stringify({ source_life_event: o.id }));
              }
            }
            // Rebuild — sensitivity_results' FK names microbiology_cultures; the DROP+RENAME
            // under FKs OFF restores the name before re-validation (migration-44 pattern).
            db.exec(`
              CREATE TABLE microbiology_cultures_new (${MC_COLUMNS});
              INSERT INTO microbiology_cultures_new
                SELECT id, 'hc_le_' || life_event_id, report_id, specimen_type, organism_name,
                       viable_count, viable_count_unit, growth_result, notes, created_at
                FROM microbiology_cultures;
              DROP TABLE microbiology_cultures;
              ALTER TABLE microbiology_cultures_new RENAME TO microbiology_cultures;
            `);
          }
        }
        db.exec("CREATE INDEX IF NOT EXISTS idx_micro_cultures_chapter ON microbiology_cultures(health_chapter_id);");

        // (c) Archive rename (+ defensive re-run path if both tables somehow exist —
        //     column-safe fold: a gate-recreated life_events lacks cycle_phase).
        if (leExists && !has("life_events_archive")) {
          db.exec("ALTER TABLE life_events RENAME TO life_events_archive");
        } else if (leExists) {
          const cols = (db.prepare("PRAGMA table_info(life_events)").all() as { name: string }[])
            .map(c => c.name).join(", ");
          db.exec(`INSERT OR IGNORE INTO life_events_archive (${cols}) SELECT ${cols} FROM life_events; DROP TABLE life_events;`);
        }

        // (d) Scoped FK re-validation (whole-DB check would trip on unrelated legacy dangles).
        const fkCheck = (t: string) => has(t) ? db.prepare(`PRAGMA foreign_key_check(${t})`).all() : [];
        const violations = [
          ...fkCheck("microbiology_cultures"),
          ...fkCheck("sensitivity_results"),
          ...fkCheck("health_chapters"),
          ...fkCheck("ivf_cycles"),
        ];
        if (violations.length > 0) throw new Error(`Migration 54 FK violations: ${JSON.stringify(violations)}`);
        db.pragma("user_version = 54");
      })();
    } finally {
      db.pragma("foreign_keys = ON");
    }
  }

  if (v < 55) {
    // Migration 55: normalize legacy empty-string dates to NULL. Old date inputs saved ""
    // when cleared; activeness checks (isActivelyTaken, isActiveEvent) and open-window logic
    // (resolveRanges step-2, timeline "ongoing") all key on NULL, so "" made 10 real
    // treatments invisible to the interaction engine (zero flags rendered). Write paths now
    // normalize; this fixes the stored rows. Read-time semantics only — no UPDATE test_results.
    db.transaction(() => {
      for (const [table, cols] of [
        ["treatment_records", ["start_date", "end_date"]],
        ["treatment_groups", ["start_date", "end_date"]],
        ["health_chapters", ["start_date", "end_date"]],
        ["ivf_cycles", ["retrieval_date"]],
        ["allergy_ext", ["allergen"]],
      ] as [string, string[]][]) {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name));
        for (const col of cols) {
          if (have.has(col)) db.prepare(`UPDATE ${table} SET ${col} = NULL WHERE ${col} = ''`).run();
        }
      }
      db.pragma("user_version = 55");
    })();
  }

  if (v < 56) {
    // Migration 56: supplement_library table (compound-level nutrition CMS) + library_id FK on treatment_catalog.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS supplement_library (
          id                    TEXT PRIMARY KEY,
          compound              TEXT NOT NULL UNIQUE,
          rda_display           TEXT,
          ul_mg                 REAL,
          ul_display            TEXT,
          absorption_window_mg  REAL,
          forms                 TEXT NOT NULL DEFAULT '[]',
          form_recommendation   TEXT,
          use_cases             TEXT NOT NULL DEFAULT '[]',
          intake_guidance       TEXT NOT NULL DEFAULT '[]',
          synergies             TEXT NOT NULL DEFAULT '[]',
          antagonists           TEXT NOT NULL DEFAULT '[]',
          contraindications     TEXT NOT NULL DEFAULT '[]',
          brand_alerts          TEXT NOT NULL DEFAULT '[]',
          cms_notes             TEXT,
          enrichment_source     TEXT,
          enrichment_reviewed   INTEGER NOT NULL DEFAULT 0,
          created_at            TEXT DEFAULT (datetime('now')),
          updated_at            TEXT DEFAULT (datetime('now'))
        );
      `);
      const cols56 = new Set(
        (db.prepare("PRAGMA table_info(treatment_catalog)").all() as { name: string }[]).map(c => c.name)
      );
      if (!cols56.has("library_id")) {
        db.prepare("ALTER TABLE treatment_catalog ADD COLUMN library_id TEXT REFERENCES supplement_library(id) ON DELETE SET NULL").run();
      }
      db.pragma("user_version = 56");
    })();
  }

  if (v < 57) {
    db.transaction(() => {
      // Add 'supplement_library' to interaction_rules.source CHECK. SQLite doesn't
      // support ALTER TABLE … MODIFY COLUMN, so rebuild via rename-and-recreate.
      db.exec(`
        CREATE TABLE IF NOT EXISTS interaction_rules_v57 (
          id               TEXT PRIMARY KEY,
          scope_type       TEXT NOT NULL CHECK (scope_type IN ('treatment_type','treatment_class','catalog_id','allergen','condition_pattern','flag','pattern')),
          scope_value      TEXT,
          trigger_pattern  TEXT,
          severity         TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','caution','warning','contra','encourage')),
          flags            TEXT NOT NULL DEFAULT '[]',
          description      TEXT,
          advisory_subject TEXT,
          requires_active  INTEGER NOT NULL DEFAULT 1,
          source           TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('llm','user','system','supplement_library')),
          reviewed         INTEGER NOT NULL DEFAULT 0,
          created_at       TEXT DEFAULT (datetime('now'))
        );
        INSERT OR IGNORE INTO interaction_rules_v57
          SELECT id, scope_type, scope_value, trigger_pattern, severity, flags, description,
                 advisory_subject, requires_active, source, reviewed, created_at
          FROM interaction_rules;
        DROP TABLE interaction_rules;
        ALTER TABLE interaction_rules_v57 RENAME TO interaction_rules;
        CREATE INDEX IF NOT EXISTS idx_interaction_rules_scope ON interaction_rules(scope_type, scope_value);
      `);
      db.pragma("user_version = 57");
    })();
  }

  if (v < 58) {
    // Column guard keeps this re-run-safe (idempotency convention — the migration
    // test harness replays fully-migrated copies from earlier versions).
    db.transaction(() => {
      const cols58 = new Set(
        (db.prepare("PRAGMA table_info(supplement_library)").all() as { name: string }[]).map(c => c.name)
      );
      if (!cols58.has("rda_ranges")) {
        db.exec("ALTER TABLE supplement_library ADD COLUMN rda_ranges TEXT NOT NULL DEFAULT '[]'");
      }
      db.pragma("user_version = 58");
    })();
  }

  if (v < 59) {
    // Predicate-based dosing model. Add dosing_guidelines and forward-migrate the
    // legacy rda_ranges rows into the new DoseGuideline shape. rda_ranges is left in
    // place (dead) — code stops reading it. Column guard keeps this re-run-safe.
    db.transaction(() => {
      const cols59 = new Set(
        (db.prepare("PRAGMA table_info(supplement_library)").all() as { name: string }[]).map(c => c.name)
      );
      if (!cols59.has("dosing_guidelines")) {
        db.exec("ALTER TABLE supplement_library ADD COLUMN dosing_guidelines TEXT NOT NULL DEFAULT '[]'");
      }
      const rows = db.prepare("SELECT id, rda_ranges, dosing_guidelines FROM supplement_library").all() as { id: string; rda_ranges: string | null; dosing_guidelines: string | null }[];
      const upd = db.prepare("UPDATE supplement_library SET dosing_guidelines = ? WHERE id = ?");
      for (const row of rows) {
        // Don't clobber already-populated guidelines (idempotent replay safety).
        let existing: unknown = [];
        try { existing = JSON.parse(row.dosing_guidelines || "[]"); } catch { /* ignore */ }
        if (Array.isArray(existing) && existing.length > 0) continue;

        let ranges: Array<Record<string, unknown>> = [];
        try { const p = JSON.parse(row.rda_ranges || "[]"); if (Array.isArray(p)) ranges = p; } catch { /* skip */ }
        const guidelines = ranges
          .filter(r => r && typeof r === "object" && typeof r.rda_mg === "number")
          .map(r => {
            const conditions: Array<Record<string, unknown>> = [];
            if (r.gender === "male" || r.gender === "female") conditions.push({ factor: "sex", op: "eq", value: r.gender });
            if (r.phase === "pregnant" || r.phase === "lactating") conditions.push({ factor: "life_stage", op: "eq", value: r.phase });
            if (typeof r.age_min === "number" || typeof r.age_max === "number") {
              conditions.push({ factor: "age", op: "between", value: [typeof r.age_min === "number" ? r.age_min : 0, typeof r.age_max === "number" ? r.age_max : 120] });
            }
            return {
              label: null, kind: "rda", evidence: "strong", conditions,
              dose_min: r.rda_mg, dose_max: r.rda_mg, dose_per_kg: null,
              unit: "mg", ul: typeof r.ul_mg === "number" ? r.ul_mg : null,
              protocol_phase: null, protocol_note: null, rationale: null,
            };
          });
        if (guidelines.length > 0) upd.run(JSON.stringify(guidelines), row.id);
      }
      db.pragma("user_version = 59");
    })();
  }

  if (v < 60) {
    // Treatment Explorer — candidate treatments checked against the user's record
    // BEFORE being started. Explorations live in their own table (never
    // treatment_records — structural exclusion from all treatment/insight
    // queries) but share treatment_catalog via find-or-create so the existing
    // enrichment pipeline covers them. Two CMS prompt columns for the explorer's
    // research + evaluator stages. Column/table guards keep this re-run-safe.
    db.transaction(() => {
      const cols60 = new Set(
        (db.prepare("PRAGMA table_info(app_settings)").all() as { name: string }[]).map(c => c.name)
      );
      if (!cols60.has("treatment_explorer_research_prompt")) {
        db.exec("ALTER TABLE app_settings ADD COLUMN treatment_explorer_research_prompt TEXT");
      }
      if (!cols60.has("treatment_explorer_evaluator_prompt")) {
        db.exec("ALTER TABLE app_settings ADD COLUMN treatment_explorer_evaluator_prompt TEXT");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS treatment_explorations (
          id                  TEXT PRIMARY KEY,
          created_at          TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
          status              TEXT NOT NULL DEFAULT 'explored' CHECK (status IN ('explored','archived','converted')),
          run_status          TEXT NOT NULL DEFAULT 'running' CHECK (run_status IN ('running','complete','error')),
          proposed            TEXT NOT NULL,
          catalog_id          TEXT REFERENCES treatment_catalog(id) ON DELETE SET NULL,
          deterministic       TEXT,
          narrative           TEXT,
          narrative_error     TEXT,
          generation_id       TEXT,
          converted_record_id TEXT REFERENCES treatment_records(id) ON DELETE SET NULL
        )
      `);
      db.pragma("user_version = 60");
    })();
  }

  if (v < 61) {
    // Library CMS + enrichment for the non-supplement treatment types.
    //   drug_library      — shared by medication + injection (keyed by generic_name)
    //   procedure_library — shared by procedure + therapy/physio (keyed by name, category discriminator)
    // Both mirror supplement_library's spine (enrichment_source/reviewed gate, JSON-as-TEXT arrays).
    // Two new nullable catalog FK columns link a catalog entry to its library row per type
    // (supplement's library_id is left untouched). Two CMS-editable enrichment prompt columns
    // on app_settings (§8g). Column/table guards keep this re-run-safe.
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS drug_library (
          id                   TEXT PRIMARY KEY,
          generic_name         TEXT NOT NULL UNIQUE,
          brand_names          TEXT NOT NULL DEFAULT '[]',
          drug_class           TEXT,
          indications          TEXT NOT NULL DEFAULT '[]',
          dosing_guidelines    TEXT NOT NULL DEFAULT '[]',
          intake_guidance      TEXT NOT NULL DEFAULT '[]',
          forms_routes         TEXT NOT NULL DEFAULT '[]',
          interactions         TEXT NOT NULL DEFAULT '[]',
          contraindications    TEXT NOT NULL DEFAULT '[]',
          side_effects         TEXT NOT NULL DEFAULT '[]',
          monitoring           TEXT NOT NULL DEFAULT '[]',
          boxed_warning        TEXT,
          pregnancy_lactation  TEXT,
          alternatives         TEXT NOT NULL DEFAULT '[]',
          brand_alerts         TEXT NOT NULL DEFAULT '[]',
          cms_notes            TEXT,
          enrichment_source    TEXT,
          enrichment_reviewed  INTEGER NOT NULL DEFAULT 0,
          created_at           TEXT DEFAULT (datetime('now')),
          updated_at           TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS procedure_library (
          id                   TEXT PRIMARY KEY,
          name                 TEXT NOT NULL UNIQUE,
          category             TEXT NOT NULL DEFAULT 'procedure' CHECK (category IN ('therapy','procedure')),
          modality             TEXT,
          overview             TEXT,
          indications          TEXT NOT NULL DEFAULT '[]',
          preparation          TEXT NOT NULL DEFAULT '[]',
          what_happens         TEXT NOT NULL DEFAULT '[]',
          typical_course       TEXT,
          recovery_aftercare   TEXT NOT NULL DEFAULT '[]',
          risks_complications  TEXT NOT NULL DEFAULT '[]',
          contraindications    TEXT NOT NULL DEFAULT '[]',
          precautions          TEXT NOT NULL DEFAULT '[]',
          alternatives         TEXT NOT NULL DEFAULT '[]',
          cms_notes            TEXT,
          enrichment_source    TEXT,
          enrichment_reviewed  INTEGER NOT NULL DEFAULT 0,
          created_at           TEXT DEFAULT (datetime('now')),
          updated_at           TEXT DEFAULT (datetime('now'))
        );
      `);

      const cat61 = new Set(
        (db.prepare("PRAGMA table_info(treatment_catalog)").all() as { name: string }[]).map(c => c.name)
      );
      if (!cat61.has("drug_library_id")) {
        db.prepare("ALTER TABLE treatment_catalog ADD COLUMN drug_library_id TEXT REFERENCES drug_library(id) ON DELETE SET NULL").run();
      }
      if (!cat61.has("proc_library_id")) {
        db.prepare("ALTER TABLE treatment_catalog ADD COLUMN proc_library_id TEXT REFERENCES procedure_library(id) ON DELETE SET NULL").run();
      }

      const app61 = new Set(
        (db.prepare("PRAGMA table_info(app_settings)").all() as { name: string }[]).map(c => c.name)
      );
      if (!app61.has("drug_library_prompt")) {
        db.exec("ALTER TABLE app_settings ADD COLUMN drug_library_prompt TEXT");
      }
      if (!app61.has("procedure_library_prompt")) {
        db.exec("ALTER TABLE app_settings ADD COLUMN procedure_library_prompt TEXT");
      }

      db.pragma("user_version = 61");
    })();
  }

  if (v < 62) {
    // Per-user dismissal of interaction/contraindication flags that don't apply.
    // Flags are stateless (recomputed every request) with a stable id
    // (`${source}:${edgeKey}`), so a dismissal is stored by that flag_id and
    // applied as a presentation-only mark — the engine/discovery still see the
    // contraindication. Single-user app → no user_id needed. Reversible (DELETE).
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dismissed_flags (
          flag_id      TEXT PRIMARY KEY,
          rule_id      TEXT,
          reason       TEXT,
          dismissed_at TEXT DEFAULT (datetime('now'))
        );
      `);
      db.pragma("user_version = 62");
    })();
  }
}

// ── Monthly backup ────────────────────────────────────────────────────────────
// Creates data/backups/biomarkers-YYYY-MM.db once per month on startup.
// Keeps last 24 monthly backups (2 years). Fire-and-forget — never blocks startup.

const BACKUP_DIR = path.join(DATA_DIR, "backups");

function scheduleBackup(db: Database.Database) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const month = new Date().toISOString().slice(0, 7); // YYYY-MM
  const dest  = path.join(BACKUP_DIR, `biomarkers-${month}.db`);

  if (!fs.existsSync(dest)) {
    db.backup(dest)
      .then(() => {
        // Prune: keep last 24 monthly backups
        const files = fs.readdirSync(BACKUP_DIR)
          .filter(f => /^biomarkers-\d{4}-\d{2}\.db$/.test(f))
          .sort()
          .reverse();
        files.slice(24).forEach(f => {
          try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch { /* ignore */ }
        });
      })
      .catch(err => console.error("[db backup]", err));
  }
}

function seedData(db: Database.Database) {
  const insertCat = db.prepare(`INSERT OR IGNORE INTO categories (id, name, description) VALUES (?, ?, ?)`);
  const insertBio = db.prepare(`INSERT OR IGNORE INTO biomarkers (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertRange = db.prepare(`INSERT OR REPLACE INTO reference_ranges (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text, cycle_phase, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const categories = [
    ["biometrics",   "Biometrics",                     "Physical measurements and vital signs."],
    ["heart",        "Heart Health",                   "Lipids, lipoproteins, cardiovascular risk markers."],
    ["metabolic",    "Metabolic Health",               "Glucose handling, insulin sensitivity, and metabolic markers."],
    ["blood",        "Blood Health",                   "Red & white cell counts, oxygen-carrying capacity."],
    ["inflammation", "Inflammation & Immunity",        "Systemic inflammation and immune markers."],
    ["liver",        "Liver Health",                   "Liver enzymes and protein synthesis."],
    ["kidney",       "Kidney Health",                  "Filtration, electrolytes and waste clearance."],
    ["vitamins",     "Nutrients, Vitamins & Minerals", "Micronutrient and mineral status."],
    ["hormones",     "Hormonal Health",                "Thyroid and reproductive hormones (cycle-aware)."],
    ["cancer",       "Cancer Screening",               "Tumour markers and early cancer screening tests."],
    ["urine",        "Urine Analysis",                 "Urine dipstick and microscopy results."],
  ];
  for (const c of categories) insertCat.run(...c);

  // [id, cat, name, unit, description, phaseDependent, genderDependent, likelyChanges, refMin, refMax, optMin, optMax]
  // Names match Eurofins report output exactly so parser results link correctly on save.
  // Ranges sourced from Eurofins lab report where available, otherwise standard clinical references.
  const markers: [string, string, string, string, string, number, number, number, number, number, number, number][] = [
    // ── Biometrics ───────────────────────────────────────────────────────────
    ["bmi",      "biometrics", "BMI",                "kg/m²",   "Body mass index; ≥25 overweight, ≥30 obese.",                                                  0, 0, 1, 18.5,  24.9,  20.0,  23.0],
    ["sbp",      "biometrics", "Systolic BP",        "mmHg",    "Top blood pressure reading; ≥130 is elevated.",                                                0, 0, 1, 90.0,  130.0, 100.0, 120.0],
    ["dbp",      "biometrics", "Diastolic BP",       "mmHg",    "Bottom blood pressure reading; ≥85 is elevated.",                                              0, 0, 1, 60.0,  85.0,  65.0,  80.0],
    ["pulse",    "biometrics", "Resting Heart Rate", "bpm",     "Resting pulse; lower values indicate cardiovascular fitness.",                                  0, 0, 1, 50.0,  100.0, 55.0,  75.0],
    // ── Heart Health ─────────────────────────────────────────────────────────
    ["tc",    "heart",        "Total Cholesterol",       "mmol/L", "Total amount of cholesterol; high levels increase heart disease risk.",                      0, 0, 1, 3.0,  5.2,  3.5,  4.5],
    ["ldl",   "heart",        "LDL Cholesterol",         "mmol/L", "\"Bad\" cholesterol; elevated levels raise cardiovascular disease risk.",                    0, 0, 1, 0,    3.0,  0,    2.6],
    ["hdl",   "heart",        "HDL Cholesterol",         "mmol/L", "\"Good\" cholesterol; higher levels protect against heart disease.",                         0, 1, 1, 1.2,  2.5,  1.5,  2.5],
    ["trig",  "heart",        "Triglycerides",           "mmol/L", "Blood fats; elevated levels linked to metabolic syndrome and heart risk.",                  0, 0, 1, 0,    1.7,  0,    1.0],
    ["ratio", "heart",        "T.Chol/HDL Ratio",        "",       "Ratio of total to HDL cholesterol; higher ratio means greater heart disease risk.",          0, 0, 0, 0,    5.0,  0,    3.5],
    ["apob",  "heart",        "Apolipoprotein B",        "g/L",    "Protein on LDL particles; stronger heart disease predictor than LDL alone.",                0, 0, 1, 0.6,  1.26, 0.6,  0.9],
    ["lpa",   "heart",        "Lipoprotein (a)",         "mg/dL",  "Genetically-determined cardiovascular risk marker; largely stable over life.",              0, 0, 0, 0,    30,   0,    15],
    // ── Metabolic Health ─────────────────────────────────────────────────────
    ["glu",   "metabolic",    "Glucose",                 "mmol/L", "Blood sugar level; elevated indicates pre-diabetes or diabetes risk.",                       0, 0, 1, 3.9,  6.0,  4.4,  5.4],
    ["ins",   "metabolic",    "Insulin",                 "mU/L",   "Hormone controlling blood sugar; high levels suggest insulin resistance.",                   0, 0, 1, 2.6,  24.9, 3,    8],
    ["hba1c", "metabolic",    "HbA1c",                   "%",      "3-month average blood sugar; key diabetes screening and monitoring marker.",                 0, 0, 0, 4.0,  5.7,  4.5,  5.4],
    ["homa",  "metabolic",    "HOMA-IR",                 "",       "Insulin resistance score derived from fasting glucose and insulin levels.",                  0, 0, 1, 0,    2.5,  0,    1.5],
    ["ua",    "metabolic",    "Uric Acid",               "μmol/L", "Waste from purine breakdown; high levels cause gout and kidney stones.",                     0, 1, 1, 166,  357,  180,  330],
    ["eag",   "metabolic",    "Est. Average Glucose",    "mmol/L", "Estimated 3-month average blood glucose derived from HbA1c.",                               0, 0, 0, 3.9,  6.9,  4.4,  5.7],
    ["tghdl", "metabolic",    "TG:HDL-C Ratio",          "",       "Triglyceride to HDL ratio; >1.7 suggests insulin resistance.",                              0, 0, 1, 0.0,  1.7,  0.0,  1.1],
    // ── Blood Health ─────────────────────────────────────────────────────────
    ["hgb",      "blood",     "Haemoglobin",             "g/dL",       "Oxygen-carrying protein in red blood cells; low indicates anaemia.",                     0, 1, 0, 12.0, 16.0, 13.0, 15.0],
    ["hct",      "blood",     "Haematocrit",             "%",          "Proportion of blood volume occupied by red blood cells.",                                0, 1, 0, 36,   46,   38,   44],
    ["wbc",      "blood",     "Total White Cell Count",  "x 10^9/L",  "Immune cells; high may signal infection, low may indicate immune issues.",               0, 0, 1, 4.5,  11.0, 5.0,  8.0],
    ["plt",      "blood",     "Platelet Count",          "x 10^9/L",  "Clotting cells; outside range affects bleeding and clotting ability.",                   0, 0, 0, 150,  450,  200,  380],
    ["rbc",      "blood",     "Red Blood Cells",         "×10¹²/L",   "Cells carrying oxygen; low count linked to anaemia or nutritional deficiency.",          0, 1, 0, 3.9,  5.2,  4.2,  5.0],
    ["mcv",      "blood",     "MCV",                     "fL",         "Average red cell size; low in iron deficiency, high in B12/folate deficiency.",          0, 0, 0, 78,   100,  82,   96],
    ["mch",      "blood",     "MCH",                     "pg",         "Average haemoglobin per red cell; mirrors MCV as an anaemia indicator.",                 0, 0, 0, 27,   33,   28,   31],
    ["mchc",     "blood",     "MCHC",                    "g/dL",       "Mean corpuscular haemoglobin concentration; low in iron deficiency anaemia.",            0, 0, 0, 32.0, 36.0, 33.0, 35.0],
    ["rdw",      "blood",     "RDW",                     "%",          "Variation in red cell size; high values suggest nutritional deficiency or mixed anaemia.",0, 0, 1, 11.5, 14.5, 11.5, 13.5],
    ["mpv",      "blood",     "Mean Platelet Volume",    "fL",         "Average platelet size; elevated may indicate increased platelet activity.",               0, 0, 1, 7.5,  11.5, 7,    11],
    ["neut",     "blood",     "Neutrophils",             "x 10^9/L",  "Most common white blood cell; elevated in bacterial infections.",                        0, 0, 1, 1.8,  7.8,  2.0,  6.0],
    ["lymph",    "blood",     "Lymphocytes",             "x 10^9/L",  "Immune cells involved in viral defence; low may indicate immune suppression.",           0, 0, 1, 1.0,  4.8,  1.5,  3.5],
    ["mono",     "blood",     "Monocytes",               "x 10^9/L",  "White cells that fight infection and clear debris; elevated in chronic inflammation.",   0, 0, 1, 0.2,  0.8,  0.2,  0.6],
    ["eosi",     "blood",     "Eosinophils",             "x 10^9/L",  "White cells elevated in allergies, asthma, and parasitic infections.",                   0, 0, 1, 0.0,  0.45, 0,    0.3],
    ["baso",     "blood",     "Basophils",               "x 10^9/L",  "Rarest white blood cell; elevated in allergic reactions.",                               0, 0, 1, 0.0,  0.2,  0,    0.1],
    ["neut_pct", "blood",     "Neutrophils %",           "%",          "Neutrophil percentage of white cells; elevated in bacterial infection.",                 0, 0, 1, 45.0, 75.0, 50.0, 70.0],
    ["lymph_pct","blood",     "Lymphocytes %",           "%",          "Lymphocyte percentage; low in immunosuppression, high in viral infection.",              0, 0, 1, 20.0, 45.0, 25.0, 40.0],
    ["mono_pct", "blood",     "Monocytes %",             "%",          "Monocyte percentage; elevated in chronic inflammation.",                                 0, 0, 1, 2.0,  10.0, 3.0,  8.0],
    ["eosi_pct", "blood",     "Eosinophils %",           "%",          "Eosinophil percentage; elevated in allergy and parasitic infection.",                    0, 0, 1, 1.0,  6.0,  1.0,  4.0],
    ["baso_pct", "blood",     "Basophils %",             "%",          "Basophil percentage; rarely elevated; seen in allergic reactions.",                      0, 0, 1, 0.0,  1.0,  0.0,  0.5],
    // ── Inflammation & Immunity ──────────────────────────────────────────────
    ["crp",   "inflammation", "hsCRP",                   "mg/L",   "High-sensitivity marker for systemic inflammation and cardiovascular risk.",                0, 0, 1, 0,    3.0,  0,    1.0],
    ["esr",   "inflammation", "ESR",                     "mm/hr",  "Rate red cells settle; elevated in inflammation, infection, or autoimmunity.",              0, 1, 1, 0,    20,   0,    10],
    ["rf",    "inflammation", "Rheumatoid Factor",       "IU/mL",  "Antibody associated with rheumatoid arthritis; positive does not confirm diagnosis.",       0, 0, 0, 0,    14,   0,    14],
    // ── Liver Health ─────────────────────────────────────────────────────────
    ["tprot", "liver",        "Total Protein",           "g/L",    "Combined albumin and globulin; reflects liver synthesis and nutritional status.",            0, 0, 0, 63,   83,   68,   78],
    ["alb",   "liver",        "Albumin",                 "g/L",    "Key blood protein made by liver; low levels signal poor liver function.",                   0, 0, 0, 35,   50,   42,   50],
    ["glob",  "liver",        "Globulin",                "g/L",    "Group of immune proteins; high may indicate chronic infection or inflammation.",             0, 0, 0, 20,   39,   25,   32],
    ["agr",   "liver",        "A/G Ratio",               "",       "Albumin-to-globulin ratio; low may indicate liver disease or chronic inflammation.",         0, 0, 0, 1.1,  2.5,  1.3,  2.0],
    ["bili",  "liver",        "Bilirubin",               "μmol/L", "Waste product from red cell breakdown; high levels cause jaundice.",                        0, 0, 0, 5,    21,   5,    17],
    ["alp",   "liver",        "Alkaline Phosphatase",    "U/L",    "Enzyme found in liver and bone; elevated in liver or bone disorders.",                      0, 0, 1, 30,   110,  40,   90],
    ["ggt",   "liver",        "Gamma GT",                "U/L",    "Liver enzyme sensitive to alcohol, fatty liver, and bile duct issues.",                     0, 1, 1, 9,    36,   9,    25],
    ["alt",   "liver",        "ALT",                     "U/L",    "Liver enzyme; elevated levels indicate liver cell damage or stress.",                       0, 1, 1, 7,    35,   7,    25],
    ["ast",   "liver",        "AST",                     "U/L",    "Liver and muscle enzyme; raised in liver damage, strenuous exercise.",                      0, 0, 1, 8,    35,   8,    25],
    ["fib4",  "liver",        "FIB-4 Index",             "",       "Non-invasive liver fibrosis score derived from age, AST, ALT, and platelet count.",         0, 0, 0, 0.0,  1.3,  0.0,  1.0],
    // ── Kidney Health ────────────────────────────────────────────────────────
    ["na",    "kidney",       "Sodium",                  "mmol/L", "Electrolyte controlling fluid balance; outside range is clinically urgent.",                 0, 0, 0, 133,  146,  138,  142],
    ["k",     "kidney",       "Potassium",               "mmol/L", "Electrolyte vital for heart and muscle function; outside range needs monitoring.",          0, 0, 0, 3.5,  5.2,  4.0,  4.6],
    ["cl",    "kidney",       "Chloride",                "mmol/L", "Electrolyte that balances sodium and maintains blood pH.",                                   0, 0, 0, 96,   106,  100,  106],
    ["co2",   "kidney",       "CO2",                     "mmol/L", "Bicarbonate level reflecting acid-base balance; low suggests metabolic acidosis.",          0, 0, 0, 22,   28,   22,   26],
    ["urea",  "kidney",       "Urea",                    "mmol/L", "Protein waste filtered by kidneys; elevated in dehydration or kidney stress.",              0, 0, 1, 2.5,  7.8,  3.0,  6.0],
    ["creat", "kidney",       "Creatinine",              "μmol/L", "Muscle waste product filtered by kidneys; high level suggests kidney stress.",              0, 1, 0, 45,   90,   55,   80],
    ["egfr",  "kidney",       "eGFR",                    "mL/min/1.73m²", "Estimated kidney filtration rate; lower values indicate reduced function.",          0, 0, 0, 90,   200,  90,   200],
    ["egfrc", "kidney",       "eGFR (Cystatin C)",       "mL/min/1.73m²", "Cystatin C-based kidney filtration estimate; more sensitive than creatinine eGFR.", 0, 0, 0, 90,   200,  90,   200],
    ["cysc",  "kidney",       "Cystatin C",              "mg/L",   "Sensitive kidney filtration marker; elevated before creatinine rises.",                     0, 0, 0, 0.59, 1.08, 0.5,  0.85],
    ["ualb",  "kidney",       "Urine Microalbumin",      "mg/L",   "Early marker of kidney damage; elevated indicates diabetic or hypertensive nephropathy.",   0, 0, 1, 0,    30,   0,    10],
    ["ucr",   "kidney",       "Urine Creatinine Random", "mmol/L", "Used as denominator for urine albumin:creatinine ratio; reflects urine concentration.",     0, 0, 1, 2.0,  22.0, 5.0,  18.0],
    ["buncr", "kidney",       "BUN/Creatinine Ratio",    "",       "Elevated ratio suggests dehydration; normal ratio favours intrinsic kidney disease.",       0, 0, 1, 10.0, 20.0, 12.0, 18.0],
    ["osm",   "kidney",       "Serum Osmolality",        "mOsm/kg","Concentration of dissolved particles in blood; outside range signals fluid imbalance.",     0, 0, 0, 275,  295,  280,  292],
    // ── Nutrients, Vitamins & Minerals ──────────────────────────────────────
    ["homo",  "vitamins",     "Homocysteine",            "μmol/L", "Amino acid; elevated levels linked to heart disease and B-vitamin deficiency.",             0, 0, 1, 5.1,  15.0, 5,    9],
    ["ca",    "vitamins",     "Calcium",                 "mmol/L", "Mineral vital for bones, nerves, and muscle; outside range needs investigation.",           0, 0, 0, 2.1,  2.6,  2.2,  2.45],
    ["phos",  "vitamins",     "Phosphate",               "mmol/L", "Mineral linked to kidney function and bone health; rises in kidney disease.",               0, 0, 0, 0.74, 1.52, 0.9,  1.3],
    ["iron",  "vitamins",     "Iron",                    "μmol/L", "Circulating iron; fluctuates with diet and menstrual cycle.",                               0, 0, 1, 9.0,  30.4, 12,   26],
    ["fer",   "vitamins",     "Ferritin",                "ng/mL",  "Iron storage protein; low levels indicate iron deficiency before anaemia.",                 0, 1, 1, 13,   150,  40,   150],
    ["trf",   "vitamins",     "Transferrin",             "g/L",    "Iron transport protein; elevated in iron deficiency, low in inflammation.",                  0, 0, 1, 2.0,  3.82, 2.0,  3.2],
    ["isat",  "vitamins",     "Iron Saturation",         "%",      "Percentage of transferrin carrying iron; low in deficiency, high in overload.",             0, 0, 1, 15,   50,   20,   40],
    ["tibc",  "vitamins",     "TIBC",                    "μmol/L", "Total iron binding capacity; elevated in iron deficiency.",                                 0, 0, 1, 45.0, 80.0, 50.0, 70.0],
    ["cca",   "vitamins",     "Corrected Calcium",       "mmol/L", "Calcium adjusted for albumin; more accurate marker of calcium status.",                    0, 0, 0, 2.1,  2.6,  2.2,  2.45],
    ["mg",    "vitamins",     "Magnesium",               "mmol/L", "Mineral involved in 300+ reactions; low levels common with poor diet.",                     0, 0, 1, 0.66, 0.95, 0.80, 0.95],
    ["vb12",  "vitamins",     "Vitamin B12",             "pmol/L", "Essential for nerve function and red cell production; low causes anaemia.",                 0, 0, 1, 148,  652,  300,  600],
    ["fol",   "vitamins",     "Folic Acid",              "nmol/L", "B-vitamin critical for DNA synthesis; especially important in pregnancy.",                  0, 0, 1, 13.5, 46.4, 20,   40],
    ["vd",    "vitamins",     "Vitamin D Total",         "ng/mL",  "Fat-soluble vitamin; low levels affect bones, immunity, and mood.",                         0, 0, 1, 30,   100,  40,   80],
    // ── Hormonal Health ──────────────────────────────────────────────────────
    ["tsh",   "hormones",     "TSH",                     "mIU/L",  "Pituitary hormone regulating thyroid; outside range indicates thyroid disease.",            0, 0, 0, 0.35, 4.5,  1.0,  2.5],
    ["ft4",   "hormones",     "Free T4",                 "pmol/L", "Active thyroid hormone; low levels cause fatigue, weight gain, and cold intolerance.",      0, 0, 0, 9.0,  19.0, 12,   16],
    ["e2",    "hormones",     "Estradiol (E2)",           "pmol/L", "Primary oestrogen; levels vary by cycle phase, age, and fertility treatment.",              1, 1, 1, 0,    0,    0,    0],
    ["prog",  "hormones",     "Progesterone",            "nmol/L", "Hormone supporting luteal phase and pregnancy; peaks after ovulation.",                     1, 1, 1, 0,    0,    0,    0],
    ["lh",    "hormones",     "Luteinising Hormone (LH)",            "IU/L",   "Triggers ovulation; surges mid-cycle, altered during fertility treatment.",                 1, 1, 1, 0,    0,    0,    0],
    ["fsh",   "hormones",     "Follicular Stimulating Hormone (FSH)", "IU/L",   "Stimulates follicle development; elevated FSH can indicate reduced ovarian reserve.",       1, 1, 1, 0,    0,    0,    0],
    ["amh",   "hormones",     "AMH",                     "ng/mL",  "Ovarian reserve marker; declines steadily with age, unaffected by cycle phase.",           0, 1, 0, 1.0,  4.0,  2.0,  4.0],
    ["tpoab", "hormones",     "Thyroid Peroxidase Antibodies", "IU/mL", "Autoantibody against thyroid enzyme; elevated in Hashimoto's and autoimmune thyroid disease.", 0, 0, 0, 0, 34, 0, 34],
    ["tgab",  "hormones",     "Thyroglobulin Antibodies",      "IU/mL", "Autoantibody against thyroglobulin; elevated in autoimmune thyroid disease.",                    0, 0, 0, 0, 115, 0, 115],
    // ── Cancer Screening ─────────────────────────────────────────────────────
    ["ca125", "cancer",       "CA 125",                  "U/mL",   "Tumour marker used in ovarian cancer screening; elevated in various conditions.",           0, 1, 0, 0.0,  35.0, 0.0,  20.0],
    // ── Urine Analysis ───────────────────────────────────────────────────────
    ["uph",      "urine",     "Urine pH",              "",       "Acidity of urine; very low or high may indicate diet or kidney issues.",                       0, 0, 1, 4.5,  8.5,  5.5,  7.5],
    ["usg",      "urine",     "Urine Specific Gravity","",       "Concentration of urine; low indicates over-hydration or kidney issues.",                       0, 0, 1, 1.001,1.035, 1.010,1.025],
    ["uwbc_u",   "urine",     "Urine WBC",             "/HPF",   "White blood cells in urine; elevated suggests urinary tract infection.",                       0, 0, 1, 0.0,  5.0,  0.0,  2.0],
    ["urbc_u",   "urine",     "Urine RBC",             "/HPF",   "Red blood cells in urine; elevated suggests kidney or bladder irritation.",                    0, 0, 1, 0.0,  3.0,  0.0,  1.0],
    ["uprot",    "urine",     "Urine Protein",         "mg/dL",  "Protein in urine; persistently elevated indicates kidney damage.",                             0, 0, 1, 0.0,  14.0, 0.0,  8.0],
    ["uglu",     "urine",     "Urine Glucose",         "mmol/L", "Glucose in urine; present in diabetes or renal glycosuria.",                                  0, 0, 1, 0.0,  0.8,  0.0,  0.0],
    ["uubg",     "urine",     "Urobilinogen",          "μmol/L", "Bilirubin breakdown product in urine; elevated in liver disease or haemolysis.",              0, 0, 1, 0.0,  17.0, 0.0,  10.0],
    ["uerythro", "urine",     "Urine Erythrocytes",    "/μL",    "Erythrocytes in urine; elevated may indicate kidney stone or inflammation.",                   0, 0, 1, 0.0,  25.0, 0.0,  10.0],
    ["ucasts",   "urine",     "Urine Casts",           "/LPF",   "Cylindrical particles in urine; certain types indicate kidney disease.",                      0, 0, 1, 0.0,  2.0,  0.0,  0.0],
  ];

  for (const [id, cat, name, unit, desc, phaseD, genderD, changes, rMin, rMax, oMin, oMax] of markers) {
    insertBio.run(id, cat, name, unit, desc, phaseD, genderD, changes);
    if (!phaseD) {
      insertRange.run(`${id}_default`, id, rMin, rMax, oMin, oMax, null, null, "Default");
    }
  }

  // Qualitative / no-numeric-range markers
  const qualitative: [string, string, string, string, string, string | null][] = [
    // [id, cat, name, unit, desc, refText]
    ["height",   "biometrics", "Height",              "cm",  "Body height measurement.",                                                         null],
    ["weight",   "biometrics", "Weight",              "kg",  "Body weight measurement.",                                                         null],
    ["fobt",     "cancer",     "FOBT",                "",    "Faecal occult blood test; detects hidden blood that may indicate bowel cancer.",    "Negative"],
    ["ucolour",  "urine",      "Urine Colour",        "",    "Colour of urine; dark may indicate dehydration or liver issues.",                   "Yellow"],
    ["uclarity", "urine",      "Urine Clarity",       "",    "Clarity of urine; cloudy may indicate infection or crystals.",                      "Clear"],
    ["unitrite", "urine",      "Nitrite",             "",    "Nitrite in urine indicates bacterial infection (UTI).",                             "Negative"],
    ["uketo",    "urine",      "Urine Ketones",       "",    "Ketones in urine; elevated in fasting, low-carb diets, or diabetic ketoacidosis.",  "Negative"],
    ["ubili",    "urine",      "Urine Bilirubin",     "",    "Bilirubin in urine; positive indicates liver or bile duct disease.",                "Negative"],
    ["uleu",     "urine",      "Leucocyte Esterase",  "",    "Enzyme released by white cells; positive suggests urinary tract infection.",        "Negative"],
    ["ucryst",   "urine",      "Urine Crystals",      "",    "Crystals in urine; some types linked to kidney stones.",                            "None"],
    ["ubact",    "urine",      "Urine Bacteria",      "",    "Bacteria in urine; significant amounts indicate infection.",                        "None/Rare"],
    ["uyeast",   "urine",      "Urine Yeast",         "",    "Yeast in urine; may indicate vaginal contamination or fungal infection.",           "None"],
  ];
  for (const [id, cat, name, unit, desc, refText] of qualitative) {
    insertBio.run(id, cat, name, unit, desc, 0, 0, 0);
    if (refText) insertRange.run(`${id}_default`, id, null, null, null, null, refText, null, "Default");
  }

  // Phase-specific ranges for sex hormones — sourced from Eurofins lab reference sheet
  // Format: [ref_min, ref_max, optimal_min, optimal_max]
  const phaseRanges: Record<string, Record<string, [number, number, number, number]>> = {
    // Estradiol (E2) in pmol/L
    e2: {
      Follicular:  [0,    921.2,  100,  700],
      "Mid-cycle": [139.5,2381.8, 400, 1800],
      Luteal:      [0,   1145.0,  150,  900],
      "IVF stim":  [500, 3500,   1000, 3000],
    },
    // Progesterone in nmol/L
    prog: {
      Follicular:                 [0,    1.6,   0,    1.2],
      "Mid-cycle":                [0,    1.6,   0,    1.2],
      Luteal:                     [3.8, 50.6,  16,   40],
      "IVF stim":                 [0,   25,     0,   15],
      "Pregnancy - 1st Trimester":[8.9, 468.4, 15,  200],
      "Pregnancy - 2nd Trimester":[71.6,303.1, 80,  200],
      "Pregnancy - 3rd Trimester":[88.7,771.2,100,  500],
    },
    // LH in IU/L
    lh: {
      Follicular:  [1.8,  11.8,  2,   9],
      "Mid-cycle": [7.6,  89.1, 15,  70],
      Luteal:      [0.6,  14.0,  1,  10],
      "IVF stim":  [0,    30,    0,  20],
    },
    // FSH in IU/L
    fsh: {
      Follicular:  [3.0,   8.1,  3,   7],
      "Mid-cycle": [2.6,  16.7,  3,  12],
      Luteal:      [1.4,   5.5,  1.5, 5],
      "IVF stim":  [0,    25,    0,  18],
    },
  };
  for (const [markerId, phases] of Object.entries(phaseRanges)) {
    for (const [phase, [rMin, rMax, oMin, oMax]] of Object.entries(phases)) {
      insertRange.run(`${markerId}_${phase.replace(/\s+/g, "_")}`, markerId, rMin, rMax, oMin, oMax, null, phase, phase);
    }
  }
}

// ── Typed query helpers ───────────────────────────────────────────────────

export interface Category { id: string; name: string; description: string | null; sort_order: number | null }
export interface Biomarker {
  id: string; category_id: string; name: string; unit: string | null;
  description: string | null; phase_dependent: number; gender_dependent: number; likely_changes: number;
  qualitative_expected: string | null;
  retest_interval_days: number | null;
  volatility_class: string | null;
  sort_order: number | null;
}
export interface RefRange {
  id: string; biomarker_id: string;
  ref_min: number | null; ref_max: number | null;
  optimal_min: number | null; optimal_max: number | null;
  ref_text: string | null; gender: string | null;
  age_min: number | null; age_max: number | null;
  cycle_phase: string | null; label: string | null;
  ref_min_inclusive: number;   // 1 = inclusive (default), 0 = exclusive
  ref_max_inclusive: number;
  ethnicity: string | null;
}
export interface LabReport { id: string; report_date: string; lab_name: string | null; file_path: string | null; file_hash: string | null; created_at: string }
export interface TestResult {
  id: string; report_id: string; biomarker_id: string; value: number;
  status: string | null; cycle_phase: string | null; cycle_day: number | null; notes: string | null; created_at: string;
  lab_ref_text: string | null; lab_flag: string | null; lab_unit: string | null; value_operator: string | null;
  qualitative_result: string | null;
}

export interface UserProfile {
  id: string; sex: string | null; birth_year: number | null; ethnicity: string | null;
  country_code: string | null; latitude_band: string | null;
  // Female-context fields (Migration 22) — all nullable; NULL = not provided.
  life_stage: string | null; fertility_goal: string | null; contraception: string | null;
  cycle_regularity: string | null; cycle_length_days: number | null;
  period_heaviness: string | null; family_history: string | null;
}

export interface HealthSymptom {
  id: string; symptom: string; severity: string | null; onset: string | null;
  active: number; notes: string | null; updated_at: string;
}

export interface ReportInsight {
  id: string; report_id: string; generated_at: string; model: string;
  prompt_version: number; content: string; user_acknowledged: number;
}
export interface LifeEvent {
  id: string; parent_id: string | null; label: string;
  start_date: string; end_date: string | null; kind: string; dose: string | null; notes: string | null;
  cycle_phase: string | null;
}

export function getCategories(): Category[] {
  return getDb().prepare("SELECT * FROM categories ORDER BY rowid").all() as Category[];
}

export function getBiomarkers(): Biomarker[] {
  return getDb().prepare("SELECT * FROM biomarkers ORDER BY category_id, name").all() as Biomarker[];
}

export function getDisplayCategories(): Category[] {
  return getDb()
    .prepare("SELECT * FROM categories ORDER BY COALESCE(sort_order, rowid), rowid")
    .all() as Category[];
}

export function getDisplayBiomarkers(): Biomarker[] {
  return getDb()
    .prepare(`
      SELECT b.*
      FROM biomarkers b
      LEFT JOIN categories c ON c.id = b.category_id
      ORDER BY COALESCE(c.sort_order, c.rowid), COALESCE(b.sort_order, b.rowid), b.name
    `)
    .all() as Biomarker[];
}

export function getBiomarker(id: string): Biomarker | undefined {
  return getDb().prepare("SELECT * FROM biomarkers WHERE id = ?").get(id) as Biomarker | undefined;
}

export function getRefRanges(biomarkerId: string): RefRange[] {
  return getDb().prepare("SELECT * FROM reference_ranges WHERE biomarker_id = ?").all(biomarkerId) as RefRange[];
}

export function getUserProfile(): UserProfile | null {
  return getDb().prepare("SELECT * FROM user_profile WHERE id = 'default'").get() as UserProfile | null;
}

// ── Health symptoms (Migration 22: structured intake for the Pattern Map) ────────

/** All symptom rows (active and inactive), most-recently-updated first. */
export function getSymptoms(): HealthSymptom[] {
  return getDb()
    .prepare("SELECT * FROM health_symptoms ORDER BY updated_at DESC")
    .all() as HealthSymptom[];
}

/** Only currently-active symptoms — what the pattern detectors reason over. */
export function getActiveSymptoms(): HealthSymptom[] {
  return getDb()
    .prepare("SELECT * FROM health_symptoms WHERE active = 1 ORDER BY symptom")
    .all() as HealthSymptom[];
}

/** Upsert a symptom by its canonical key (one row per symptom). */
export function upsertSymptom(s: {
  symptom: string; severity?: string | null; onset?: string | null;
  active?: number; notes?: string | null;
}): void {
  getDb().prepare(`
    INSERT INTO health_symptoms (id, symptom, severity, onset, active, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(symptom) DO UPDATE SET
      severity   = excluded.severity,
      onset      = excluded.onset,
      active     = excluded.active,
      notes      = excluded.notes,
      updated_at = datetime('now')
  `).run(
    uuid(), s.symptom, s.severity ?? null, s.onset ?? null,
    s.active ?? 1, s.notes ?? null,
  );
}

export function deleteSymptom(symptom: string): void {
  getDb().prepare("DELETE FROM health_symptoms WHERE symptom = ?").run(symptom);
}

// ── App settings (Sprint L: AI Prompt Settings CMS) ─────────────────────────────

export interface AppSettings {
  insights_prompt: string | null;
  enrich_prompt: string | null;
  freshness_prompt_addition: string | null;
  temporal_compatibility_prompt_addition: string | null;
  per_pattern_prompt: string | null;
  cross_system_prompt: string | null;
  cross_system_derived_prompt: string | null;
  action_prompt: string | null;
  critic_prompt: string | null;
  judge_prompt: string | null;
  discovery_research_prompt: string | null;
  discovery_evaluator_prompt: string | null;
  treatment_explorer_research_prompt: string | null;
  treatment_explorer_evaluator_prompt: string | null;
  drug_library_prompt: string | null;
  procedure_library_prompt: string | null;
  trace_insights_enabled: number | null;
}

export interface AppSettingsUpdate {
  insights_prompt?: string | null;
  enrich_prompt?: string | null;
  retest_templates?: string | null;
  correlation_templates?: string | null;
  freshness_windows?: string | null;
  freshness_prompt_addition?: string | null;
  temporal_compatibility_prompt_addition?: string | null;
  per_pattern_prompt?: string | null;
  cross_system_prompt?: string | null;
  cross_system_derived_prompt?: string | null;
  action_prompt?: string | null;
  critic_prompt?: string | null;
  judge_prompt?: string | null;
  discovery_research_prompt?: string | null;
  discovery_evaluator_prompt?: string | null;
  treatment_explorer_research_prompt?: string | null;
  treatment_explorer_evaluator_prompt?: string | null;
  drug_library_prompt?: string | null;
  procedure_library_prompt?: string | null;
  trace_insights_enabled?: number | null;
}

export function getAppSettings(): AppSettings {
  const row = getDb()
    .prepare("SELECT insights_prompt, enrich_prompt, freshness_prompt_addition, temporal_compatibility_prompt_addition, per_pattern_prompt, cross_system_prompt, cross_system_derived_prompt, action_prompt, critic_prompt, judge_prompt, discovery_research_prompt, discovery_evaluator_prompt, treatment_explorer_research_prompt, treatment_explorer_evaluator_prompt, drug_library_prompt, procedure_library_prompt, trace_insights_enabled FROM app_settings WHERE id = 'default'")
    .get() as AppSettings | undefined;
  // Idempotent even if the singleton row was deleted (T-K-9).
  return row ?? {
    insights_prompt: null,
    enrich_prompt: null,
    freshness_prompt_addition: null,
    temporal_compatibility_prompt_addition: null,
    per_pattern_prompt: null,
    cross_system_prompt: null,
    cross_system_derived_prompt: null,
    action_prompt: null,
    critic_prompt: null,
    judge_prompt: null,
    discovery_research_prompt: null,
    discovery_evaluator_prompt: null,
    treatment_explorer_research_prompt: null,
    treatment_explorer_evaluator_prompt: null,
    drug_library_prompt: null,
    procedure_library_prompt: null,
    trace_insights_enabled: null,
  };
}

export function updateAppSettings(fields: AppSettingsUpdate): void {
  const db = getDb();
  db.prepare("INSERT OR IGNORE INTO app_settings (id) VALUES ('default')").run();

  // Empty/whitespace string is treated as a reset to NULL (built-in default).
  const normalize = (v: string | null | undefined) =>
    v != null && v.trim() === "" ? null : (v ?? null);

  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  if ("insights_prompt"       in fields) { sets.push("insights_prompt = ?");       vals.push(normalize(fields.insights_prompt)); }
  if ("enrich_prompt"         in fields) { sets.push("enrich_prompt = ?");         vals.push(normalize(fields.enrich_prompt)); }
  if ("retest_templates"      in fields) { sets.push("retest_templates = ?");      vals.push(normalize(fields.retest_templates)); }
  if ("correlation_templates" in fields) { sets.push("correlation_templates = ?"); vals.push(normalize(fields.correlation_templates)); }
  if ("freshness_windows"     in fields) { sets.push("freshness_windows = ?");     vals.push(normalize(fields.freshness_windows)); }
  if ("freshness_prompt_addition" in fields) { sets.push("freshness_prompt_addition = ?"); vals.push(normalize(fields.freshness_prompt_addition)); }
  if ("temporal_compatibility_prompt_addition" in fields) { sets.push("temporal_compatibility_prompt_addition = ?"); vals.push(normalize(fields.temporal_compatibility_prompt_addition)); }
  if ("per_pattern_prompt" in fields) { sets.push("per_pattern_prompt = ?"); vals.push(normalize(fields.per_pattern_prompt)); }
  if ("cross_system_prompt" in fields) { sets.push("cross_system_prompt = ?"); vals.push(normalize(fields.cross_system_prompt)); }
  if ("cross_system_derived_prompt" in fields) { sets.push("cross_system_derived_prompt = ?"); vals.push(normalize(fields.cross_system_derived_prompt)); }
  if ("action_prompt" in fields) { sets.push("action_prompt = ?"); vals.push(normalize(fields.action_prompt)); }
  if ("critic_prompt" in fields) { sets.push("critic_prompt = ?"); vals.push(normalize(fields.critic_prompt)); }
  if ("judge_prompt" in fields) { sets.push("judge_prompt = ?"); vals.push(normalize(fields.judge_prompt)); }
  if ("discovery_research_prompt" in fields) { sets.push("discovery_research_prompt = ?"); vals.push(normalize(fields.discovery_research_prompt)); }
  if ("discovery_evaluator_prompt" in fields) { sets.push("discovery_evaluator_prompt = ?"); vals.push(normalize(fields.discovery_evaluator_prompt)); }
  if ("treatment_explorer_research_prompt" in fields) { sets.push("treatment_explorer_research_prompt = ?"); vals.push(normalize(fields.treatment_explorer_research_prompt)); }
  if ("treatment_explorer_evaluator_prompt" in fields) { sets.push("treatment_explorer_evaluator_prompt = ?"); vals.push(normalize(fields.treatment_explorer_evaluator_prompt)); }
  if ("drug_library_prompt" in fields) { sets.push("drug_library_prompt = ?"); vals.push(normalize(fields.drug_library_prompt)); }
  if ("procedure_library_prompt" in fields) { sets.push("procedure_library_prompt = ?"); vals.push(normalize(fields.procedure_library_prompt)); }
  if ("trace_insights_enabled" in fields) { sets.push("trace_insights_enabled = ?"); vals.push(fields.trace_insights_enabled ?? 0); }
  if (sets.length === 0) return;

  sets.push("updated_at = datetime('now')");
  db.prepare(`UPDATE app_settings SET ${sets.join(", ")} WHERE id = 'default'`).run(...vals);
}

/**
 * Returns the CMS-edited freshness windows JSON (per-class day counts), or null
 * if unset. lib/freshness.ts falls back to its DEFAULT_FRESHNESS_WINDOWS map.
 */
export function getFreshnessWindowsOverride(): Record<string, { currentMaxDays: number; recentMaxDays: number }> | null {
  const row = getDb().prepare("SELECT freshness_windows AS w FROM app_settings WHERE id = 'default'").get() as { w: string | null } | undefined;
  if (!row?.w) return null;
  try {
    const parsed = JSON.parse(row.w);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch { return null; }
}

export function getFreshnessPromptOverride(): string | null {
  return getAppSettings().freshness_prompt_addition;
}

export function getTemporalCompatibilityPromptOverride(): string | null {
  return getAppSettings().temporal_compatibility_prompt_addition;
}

export function getPerPatternPromptOverride(): string | null {
  return getAppSettings().per_pattern_prompt;
}

export function getCrossSystemPromptOverride(): string | null {
  return getAppSettings().cross_system_prompt;
}

export function getCrossSystemDerivedPromptOverride(): string | null {
  return getAppSettings().cross_system_derived_prompt;
}

export function getActionPromptOverride(): string | null {
  return getAppSettings().action_prompt;
}

export function getCriticPromptOverride(): string | null {
  return getAppSettings().critic_prompt;
}

export function getJudgePromptOverride(): string | null {
  return getAppSettings().judge_prompt;
}

export function getDiscoveryResearchPromptOverride(): string | null {
  return getAppSettings().discovery_research_prompt;
}

export function getDiscoveryEvaluatorPromptOverride(): string | null {
  return getAppSettings().discovery_evaluator_prompt;
}

export function getTreatmentExplorerResearchPromptOverride(): string | null {
  return getAppSettings().treatment_explorer_research_prompt;
}

export function getTreatmentExplorerEvaluatorPromptOverride(): string | null {
  return getAppSettings().treatment_explorer_evaluator_prompt;
}

export function getDrugLibraryPromptOverride(): string | null {
  return getAppSettings().drug_library_prompt;
}

export function getProcedureLibraryPromptOverride(): string | null {
  return getAppSettings().procedure_library_prompt;
}

export function isInsightTracingEnabled(): boolean {
  const row = getDb().prepare("SELECT trace_insights_enabled AS v FROM app_settings WHERE id = 'default'").get() as { v: number | null } | undefined;
  return (row?.v ?? 0) === 1;
}

// ── LLM stage trace tables (Migration 37) ────────────────────────────────────

export interface TraceRow {
  id: string;
  generation_id: string;
  report_id: string | null;
  /** Numeric for insights stages 1–4; a string label for other LLM calls
   *  (e.g. "vaccine_extraction"). SQLite stores either in this INTEGER-affinity column. */
  stage: number | string;
  pattern_id: string | null;
  model_used: string | null;
  prompt_hash: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  latency_ms: number;
  success: number;
  error_message: string | null;
  response: string | null;
  created_at: string;
  // Migration 39 — richer traceability / eval fields.
  finish_reason: string | null;
  cache_write_tokens: number | null;
  total_tokens: number | null;
  reasoning_tokens: number | null;
  prompt_version: number | null;
  max_tokens: number | null;
  resolved_model: string | null;
  request_id: string | null;
  refusal_safety: string | null;
  fallback_from: string | null;
  fallback_reason: string | null;
}

export function insertTrace(row: Omit<TraceRow, "created_at">): void {
  getDb().prepare(`
    INSERT INTO llm_stage_traces
      (id, generation_id, report_id, stage, pattern_id, model_used, prompt_hash,
       input_tokens, output_tokens, cache_read_tokens, latency_ms, success, error_message, response,
       finish_reason, cache_write_tokens, total_tokens, reasoning_tokens, prompt_version, max_tokens,
       resolved_model, request_id, refusal_safety, fallback_from, fallback_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id, row.generation_id, row.report_id ?? null, row.stage, row.pattern_id ?? null,
    row.model_used ?? null, row.prompt_hash,
    row.input_tokens ?? null, row.output_tokens ?? null, row.cache_read_tokens ?? null,
    row.latency_ms, row.success, row.error_message ?? null, row.response ?? null,
    row.finish_reason ?? null, row.cache_write_tokens ?? null, row.total_tokens ?? null,
    row.reasoning_tokens ?? null, row.prompt_version ?? null, row.max_tokens ?? null,
    row.resolved_model ?? null, row.request_id ?? null, row.refusal_safety ?? null,
    row.fallback_from ?? null, row.fallback_reason ?? null,
  );
}

export function insertTraceInput(traceId: string, systemPrompt: string, userMessage: string): void {
  getDb().prepare(
    "INSERT OR IGNORE INTO llm_trace_inputs (trace_id, system_prompt, user_message) VALUES (?, ?, ?)"
  ).run(traceId, systemPrompt, userMessage);
}

export function getRecentTraces(limit = 200): TraceRow[] {
  return getDb().prepare(
    "SELECT * FROM llm_stage_traces ORDER BY created_at DESC LIMIT ?"
  ).all(limit) as TraceRow[];
}

export interface TraceInputRow { system_prompt: string | null; user_message: string | null; }

/** All calls for one generation run (oldest first) plus their stored prompt/response inputs. */
export function getTracesByGeneration(generationId: string): Array<TraceRow & TraceInputRow> {
  return getDb().prepare(`
    SELECT t.*, i.system_prompt, i.user_message
    FROM llm_stage_traces t
    LEFT JOIN llm_trace_inputs i ON i.trace_id = t.id
    WHERE t.generation_id = ?
    ORDER BY t.created_at ASC
  `).all(generationId) as Array<TraceRow & TraceInputRow>;
}

/**
 * Mark a successfully-returned call as failed when its output couldn't be parsed
 * (e.g. truncated/malformed JSON). Without this a silently-unparseable Stage 2
 * shows ✓ in the UI even though it aborted the pipeline.
 */
export function flagTraceParseFailure(traceId: string, reason: string): void {
  getDb().prepare(
    "UPDATE llm_stage_traces SET success = 0, error_message = ? WHERE id = ?"
  ).run(reason, traceId);
}

/** Parses a JSON template map column from app_settings; null when unset/invalid. */
function getTemplateColumn(col: "retest_templates" | "correlation_templates"): Record<string, string> | null {
  const row = getDb().prepare(`SELECT ${col} AS t FROM app_settings WHERE id = 'default'`).get() as { t: string | null } | undefined;
  if (!row?.t) return null;
  try {
    const parsed = JSON.parse(row.t);
    return parsed && typeof parsed === "object" ? parsed as Record<string, string> : null;
  } catch {
    return null;
  }
}

export function getActiveRetestTemplates(): Record<string, string> | null {
  return getTemplateColumn("retest_templates");
}

export function getActiveCorrelationTemplates(): Record<string, string> | null {
  return getTemplateColumn("correlation_templates");
}

// ── Retest treatment rules (Sprint N) ───────────────────────────────────────────

export interface RetestTreatmentRule {
  id: string; biomarker_id: string; event_kind: string;
  label_pattern: string; interval_days: number; reason_template: string;
}

export function getAllRetestRules(): RetestTreatmentRule[] {
  return getDb().prepare("SELECT * FROM retest_treatment_rules").all() as RetestTreatmentRule[];
}

export function getRetestRulesForBiomarker(biomarkerId: string): RetestTreatmentRule[] {
  return getDb().prepare("SELECT * FROM retest_treatment_rules WHERE biomarker_id = ?").all(biomarkerId) as RetestTreatmentRule[];
}

export function resolveRanges(
  biomarkerId: string,
  cyclePhase?: string | null,
  date?: string | null,
  sex?: string | null,
  age?: number | null
): RefRange | null {
  const db = getDb();

  // 1. Explicit phase match (phase + sex preferred, then phase only)
  if (cyclePhase) {
    if (sex) {
      const r = db.prepare("SELECT * FROM reference_ranges WHERE biomarker_id = ? AND cycle_phase = ? AND gender = ? LIMIT 1").get(biomarkerId, cyclePhase, sex) as RefRange | undefined;
      if (r) return r;
    }
    const r = db.prepare("SELECT * FROM reference_ranges WHERE biomarker_id = ? AND cycle_phase = ? LIMIT 1").get(biomarkerId, cyclePhase) as RefRange | undefined;
    if (r) return r;
  }

  // 2. Infer phase from the IVF-stim window when no cycle_phase was saved on the result (C1).
  //    ivf_cycles is the canonical window source: start_date ≤ D ≤ retrieval_date → 'IVF stim'
  //    (retrieval_date NULL = open window; start_date DESC = latest cycle wins on overlap).
  //    Menstrual/pregnancy phases live directly on test_results.cycle_phase (step 1) — no
  //    windowed source exists for them.
  if (!cyclePhase && date) {
    const ev = db.prepare(`
      SELECT 'IVF stim' AS cycle_phase FROM ivf_cycles
      WHERE start_date <= ? AND (retrieval_date IS NULL OR retrieval_date >= ?)
      ORDER BY start_date DESC LIMIT 1
    `).get(date, date) as { cycle_phase: string } | undefined;
    if (ev?.cycle_phase) {
      if (sex) {
        const r = db.prepare("SELECT * FROM reference_ranges WHERE biomarker_id = ? AND cycle_phase = ? AND gender = ? LIMIT 1").get(biomarkerId, ev.cycle_phase, sex) as RefRange | undefined;
        if (r) return r;
      }
      const r = db.prepare("SELECT * FROM reference_ranges WHERE biomarker_id = ? AND cycle_phase = ?").get(biomarkerId, ev.cycle_phase) as RefRange | undefined;
      if (r) return r;
    }
  }

  // 3. Sex + age-specific default (most precise non-phase row)
  if (sex && age != null) {
    const r = db.prepare(`
      SELECT * FROM reference_ranges
      WHERE biomarker_id = ? AND cycle_phase IS NULL AND gender = ?
        AND age_min IS NOT NULL AND age_min <= ? AND age_max >= ?
      ORDER BY age_min DESC LIMIT 1
    `).get(biomarkerId, sex, age, age) as RefRange | undefined;
    if (r) return r;
  }

  // 4. Sex-specific default (no age constraint)
  if (sex) {
    const r = db.prepare("SELECT * FROM reference_ranges WHERE biomarker_id = ? AND cycle_phase IS NULL AND gender = ? AND age_min IS NULL LIMIT 1").get(biomarkerId, sex) as RefRange | undefined;
    if (r) return r;
  }

  // 5. Population default (gender IS NULL, no phase, no age)
  return db.prepare("SELECT * FROM reference_ranges WHERE biomarker_id = ? AND cycle_phase IS NULL AND gender IS NULL LIMIT 1").get(biomarkerId) as RefRange | null;
}

export function getAllRangesForBiomarker(id: string): RefRange[] {
  return getDb().prepare(
    "SELECT * FROM reference_ranges WHERE biomarker_id = ? AND cycle_phase IS NOT NULL ORDER BY rowid"
  ).all(id) as RefRange[];
}

// Synonyms that all mean "nothing detected". A lab reporting "Nil" against an
// expected "Negative" is a match, not an abnormal result.
const NEGATIVE_EQUIV = new Set([
  "negative", "neg", "nil", "none", "not detected", "not seen", "absent", "no", "nad", "-", "--",
]);

/** True when a qualitative result is clinically equivalent to its expected value. */
export function qualitativeMatches(result: string, expected: string): boolean {
  const r = result.trim().toLowerCase();
  const e = expected.trim().toLowerCase();
  if (r === e) return true;
  return NEGATIVE_EQUIV.has(r) && NEGATIVE_EQUIV.has(e);
}

/** Direction of an out-of-range value, for High/Low labelling. null when in range. */
export function statusDirection(
  value: number,
  range: { ref_min: number | null; ref_max: number | null }
): "high" | "low" | null {
  if (range.ref_max != null && value > range.ref_max) return "high";
  if (range.ref_min != null && value < range.ref_min) return "low";
  return null;
}

export function computeStatus(
  value: number,
  range: RefRange & { qualitative_expected?: string | null },
  qualitativeResult?: string | null,
  valueOperator?: string | null
): "optimal" | "borderline" | "atrisk" {
  // Branch 1: Qualitative result — compare to expected via clinical equivalence.
  // "Negative" matches expected "Negative" → optimal; "Nil"/"None" also match; "Trace" does not → atrisk.
  if (qualitativeResult && range.qualitative_expected) {
    return qualitativeMatches(qualitativeResult, range.qualitative_expected) ? "optimal" : "atrisk";
  }

  // Branch 2: Detection-limit operator — value prefixed with "<" means "undetectable".
  // If the value is below (or at) the upper reference limit, it is definitionally in-range.
  // e.g. WBC <3 cells/µL with ref_max=5 → operator="<", value=3 ≤ ref_max → "optimal".
  if (valueOperator === "<" && range.ref_max != null && value <= range.ref_max) {
    return "optimal";
  }

  // Branch 3: Standard numeric comparison with inclusive/exclusive boundary flags.
  const rMin = range.ref_min ?? -Infinity;
  const rMax = range.ref_max ?? Infinity;
  const oMin = range.optimal_min ?? -Infinity;
  const oMax = range.optimal_max ?? Infinity;
  // ref_min_inclusive/ref_max_inclusive default to 1 (inclusive) when not set.
  // 0 = exclusive boundary: the boundary value itself is out-of-range.
  // e.g. hsCRP <3.0 → ref_max=3.0, ref_max_inclusive=0 → value=3.0 is "atrisk".
  const tooLow  = (range.ref_min_inclusive ?? 1) ? value < rMin  : value <= rMin;
  const tooHigh = (range.ref_max_inclusive ?? 1) ? value > rMax  : value >= rMax;
  if (tooLow || tooHigh) return "atrisk";
  // No optimal sub-zone defined → being within the reference range IS the optimal outcome.
  // Only classify as "borderline" when an explicit optimal range exists and the value falls outside it.
  const hasOptimal = range.optimal_min !== null || range.optimal_max !== null;
  if (!hasOptimal) return "optimal";
  if (value < oMin || value > oMax) return "borderline";
  return "optimal";
}

export function getReports(): (LabReport & { result_count: number })[] {
  const db = getDb();

  // Clean up orphaned reports (uploaded but never saved) older than 24 hours.
  // The 24-hour window protects reports that are currently being reviewed.
  const staleOrphans = db.prepare(`
    SELECT id, file_path FROM lab_reports
    WHERE id NOT IN (SELECT DISTINCT report_id FROM test_results)
    AND created_at < datetime('now', '-1 day')
  `).all() as { id: string; file_path: string | null }[];

  if (staleOrphans.length > 0) {
    const placeholders = staleOrphans.map(() => "?").join(",");
    db.prepare(`DELETE FROM lab_reports WHERE id IN (${placeholders})`)
      .run(...staleOrphans.map(o => o.id));
    for (const orphan of staleOrphans) {
      if (orphan.file_path) {
        try { fs.unlinkSync(orphan.file_path); } catch { /* already gone */ }
      }
    }
  }

  // Only return reports that have at least one saved result — excludes shells
  // created by abandoned uploads (0 test_results).
  return db.prepare(`
    SELECT r.*, COUNT(t.id) as result_count
    FROM lab_reports r
    LEFT JOIN test_results t ON t.report_id = r.id
    GROUP BY r.id
    HAVING COUNT(t.id) > 0
    ORDER BY r.report_date DESC
  `).all() as (LabReport & { result_count: number })[];
}

export function getReport(id: string): LabReport | undefined {
  return getDb().prepare("SELECT * FROM lab_reports WHERE id = ?").get(id) as LabReport | undefined;
}

export function getResultsForBiomarker(biomarkerId: string): (TestResult & { report_date: string; lab_name: string | null })[] {
  // Deduplicate by (biomarker_id, report_date): one row per date, IVF-stim entries win.
  return getDb().prepare(`
    SELECT t.*, r.report_date, r.lab_name
    FROM test_results t
    JOIN lab_reports r ON r.id = t.report_id
    WHERE t.biomarker_id = ?
      AND t.id = (
        SELECT t2.id
        FROM test_results t2
        JOIN lab_reports r2 ON r2.id = t2.report_id
        WHERE t2.biomarker_id = t.biomarker_id
          AND r2.report_date = r.report_date
        ORDER BY
          CASE WHEN r2.id LIKE 'ivf-stim-%' THEN 0 ELSE 1 END ASC,
          t2.rowid ASC
        LIMIT 1
      )
    ORDER BY r.report_date ASC
  `).all(biomarkerId) as (TestResult & { report_date: string; lab_name: string | null })[];
}

export function getResultsForReport(reportId: string): (TestResult & {
  biomarker_name: string; biomarker_unit: string | null; category_name: string;
  canonical_ref_min: number | null; canonical_ref_max: number | null;
})[] {
  return getDb().prepare(`
    SELECT tr.*, b.name as biomarker_name, b.unit as biomarker_unit, c.name as category_name,
           rr.ref_min as canonical_ref_min, rr.ref_max as canonical_ref_max
    FROM test_results tr
    JOIN biomarkers b ON b.id = tr.biomarker_id
    JOIN categories c ON c.id = b.category_id
    LEFT JOIN reference_ranges rr ON rr.biomarker_id = tr.biomarker_id
      AND rr.cycle_phase IS NULL
      AND rr.gender IS NULL
      AND rr.age_min IS NULL
    WHERE tr.report_id = ?
    ORDER BY c.name, b.name
  `).all(reportId) as (TestResult & {
    biomarker_name: string; biomarker_unit: string | null; category_name: string;
    canonical_ref_min: number | null; canonical_ref_max: number | null;
  })[];
}

export function getLatestResults(): (TestResult & { report_date: string; biomarker_name: string; unit: string | null; category_id: string; volatility_class: string | null })[] {
  const db = getDb();
  const profile = getUserProfile();
  const userSex = profile?.sex ?? null;
  const userAge = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;

  const rows = db.prepare(`
    SELECT t.*, r.report_date, b.name as biomarker_name, b.unit, b.category_id, b.volatility_class
    FROM test_results t
    JOIN lab_reports r ON r.id = t.report_id
    JOIN biomarkers b ON b.id = t.biomarker_id
    WHERE r.report_date = (
      SELECT MAX(r2.report_date) FROM lab_reports r2
      JOIN test_results t2 ON t2.report_id = r2.id WHERE t2.biomarker_id = t.biomarker_id
    )
    ORDER BY b.category_id, b.name
  `).all() as (TestResult & { report_date: string; biomarker_name: string; unit: string | null; category_id: string; volatility_class: string | null })[];

  // Recompute status from live canonical ranges so dashboard always reflects
  // current range definitions — overrides any stale stored status from old saves.
  return rows.map(row => {
    const range = resolveRanges(row.biomarker_id, row.cycle_phase, null, userSex, userAge);
    const bioFull = db.prepare("SELECT qualitative_expected FROM biomarkers WHERE id = ?")
      .get(row.biomarker_id) as { qualitative_expected: string | null } | undefined;
    const rangeWithQual = range
      ? { ...range, qualitative_expected: bioFull?.qualitative_expected ?? null }
      : null;
    const liveStatus = rangeWithQual
      ? computeStatus(row.value, rangeWithQual, row.qualitative_result ?? null, row.value_operator ?? null)
      : row.status;
    return { ...row, status: liveStatus };
  });
}

/**
 * Sprint U W1 — return the cached insight JSON for the report dated immediately
 * before `currentReportId`. Used by the Stage 2 grounding payload so the LLM can
 * mark whether a current finding is continuing or new. Returns null when there
 * is no earlier report.
 */
export function getPreviousReportInsightContent(currentReportId: string): string | null {
  const row = getDb().prepare(`
    SELECT ri.content
    FROM report_insights ri
    JOIN lab_reports lr ON lr.id = ri.report_id
    WHERE lr.report_date < (SELECT report_date FROM lab_reports WHERE id = ?)
    ORDER BY lr.report_date DESC, ri.generated_at DESC
    LIMIT 1
  `).get(currentReportId) as { content: string } | undefined;
  return row?.content ?? null;
}

// ── Canonical event read model (C4/C5) ────────────────────────────────────────
// life_events is retired (archived by migration 54). The event stream derives
// from the spine: ivfCycleEvents here + condition/infection chapters, unioned in
// lib/clinicalEvents.ts (getClinicalEvents / getTimelineEvents).

/** IVF cycles mapped to the LifeEvent shape (kind 'fertility', phase 'IVF stim'). */
export function ivfCycleEvents(): LifeEvent[] {
  return getIvfCycles().map(c => ({
    id: c.id, parent_id: null, label: c.name, start_date: c.start_date,
    end_date: c.retrieval_date, kind: "fertility", dose: null, notes: c.notes,
    cycle_phase: "IVF stim",
  }));
}

// ── CMS interfaces ────────────────────────────────────────────────────────────

export interface BiomarkerPanel {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
}

export interface BiomarkerCorrelation {
  id: string;
  biomarker_id: string;
  related_id: string;
  related_name: string;
  direction: "positive" | "negative";
  note: string | null;
}

// ── CMS: Categories CRUD ──────────────────────────────────────────────────────

export function getAllCategories(): Category[] {
  return getDisplayCategories();
}

export function updateCategory(id: string, fields: Partial<Pick<Category, "name" | "description">>): void {
  const db = getDb();
  if (fields.name !== undefined) db.prepare("UPDATE categories SET name = ? WHERE id = ?").run(fields.name, id);
  if (fields.description !== undefined) db.prepare("UPDATE categories SET description = ? WHERE id = ?").run(fields.description ?? null, id);
}

export function createCategory(fields: { name: string; description?: string | null }): Category {
  const db = getDb();
  const id = uuid();
  const nextOrder = ((db.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM categories").get() as { n: number }).n);
  db.prepare("INSERT INTO categories (id, name, description, sort_order) VALUES (?,?,?,?)")
    .run(id, fields.name, fields.description ?? null, nextOrder);
  return db.prepare("SELECT * FROM categories WHERE id = ?").get(id) as Category;
}

export function deleteCategory(id: string): void {
  const db = getDb();
  const count = (db.prepare("SELECT COUNT(*) as n FROM biomarkers WHERE category_id = ?").get(id) as { n: number }).n;
  if (count > 0) throw new Error(`Category is in use by ${count} biomarker(s)`);
  db.prepare("DELETE FROM categories WHERE id = ?").run(id);
}

export function reorderCategories(categoryIds: string[]): void {
  const db = getDb();
  const current = getDisplayCategories().map(c => c.id);
  validateExactOrder(categoryIds, current, "category");

  const update = db.prepare("UPDATE categories SET sort_order = ? WHERE id = ?");
  db.transaction(() => {
    categoryIds.forEach((id, index) => update.run(index + 1, id));
  })();
}

// ── CMS: Biomarkers CRUD ──────────────────────────────────────────────────────

export function getBiomarkersByCategory(categoryId: string): Biomarker[] {
  return getDb()
    .prepare("SELECT * FROM biomarkers WHERE category_id = ? ORDER BY COALESCE(sort_order, rowid), name")
    .all(categoryId) as Biomarker[];
}

export function updateBiomarker(id: string, fields: Partial<Pick<Biomarker,
  "name" | "unit" | "description" | "category_id" |
  "phase_dependent" | "gender_dependent" | "likely_changes" | "qualitative_expected" |
  "retest_interval_days" | "volatility_class"
>>): void {
  const db = getDb();
  const current = db.prepare("SELECT category_id FROM biomarkers WHERE id = ?").get(id) as { category_id: string | null } | undefined;
  const allowed: (keyof typeof fields)[] = [
    "name", "unit", "description", "category_id",
    "phase_dependent", "gender_dependent", "likely_changes", "qualitative_expected",
    "retest_interval_days", "volatility_class",
  ];
  db.transaction(() => {
    for (const key of allowed) {
      if (key in fields) {
        db.prepare(`UPDATE biomarkers SET ${key} = ? WHERE id = ?`).run(fields[key] ?? null, id);
      }
    }
    if (fields.category_id !== undefined && fields.category_id !== current?.category_id) {
      const nextOrder = (db
        .prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM biomarkers WHERE category_id = ?")
        .get(fields.category_id) as { n: number }).n;
      db.prepare("UPDATE biomarkers SET sort_order = ? WHERE id = ?").run(nextOrder, id);
    }
  })();
}

export function createBiomarker(fields: Omit<Biomarker, "id">): Biomarker {
  const db = getDb();
  const id = uuid();
  const nextOrder = (db
    .prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM biomarkers WHERE category_id = ?")
    .get(fields.category_id) as { n: number }).n;
  db.prepare(`INSERT INTO biomarkers (id, category_id, name, unit, description, phase_dependent, gender_dependent, likely_changes, qualitative_expected, sort_order)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, fields.category_id, fields.name, fields.unit ?? null, fields.description ?? null,
      fields.phase_dependent ?? 0, fields.gender_dependent ?? 0, fields.likely_changes ?? 0,
      fields.qualitative_expected ?? null, nextOrder);
  return db.prepare("SELECT * FROM biomarkers WHERE id = ?").get(id) as Biomarker;
}

export function reorderBiomarkers(categoryId: string, biomarkerIds: string[]): void {
  const db = getDb();
  const category = db.prepare("SELECT id FROM categories WHERE id = ?").get(categoryId) as { id: string } | undefined;
  if (!category) throw new Error("Unknown category");

  const current = getBiomarkersByCategory(categoryId).map(b => b.id);
  validateExactOrder(biomarkerIds, current, "biomarker");

  const update = db.prepare("UPDATE biomarkers SET sort_order = ? WHERE id = ? AND category_id = ?");
  db.transaction(() => {
    biomarkerIds.forEach((id, index) => update.run(index + 1, id, categoryId));
  })();
}

function validateExactOrder(nextIds: string[], currentIds: string[], label: string): void {
  if (!Array.isArray(nextIds)) throw new Error(`${label}Ids must be an array`);
  if (nextIds.length !== currentIds.length) throw new Error(`Expected ${currentIds.length} ${label} id(s), received ${nextIds.length}`);

  const seen = new Set<string>();
  for (const id of nextIds) {
    if (typeof id !== "string" || !id) throw new Error(`Invalid ${label} id`);
    if (seen.has(id)) throw new Error(`Duplicate ${label} id: ${id}`);
    seen.add(id);
  }

  const current = new Set(currentIds);
  const unknown = nextIds.find(id => !current.has(id));
  if (unknown) throw new Error(`Unknown ${label} id: ${unknown}`);

  const requested = new Set(nextIds);
  const missing = currentIds.find(id => !requested.has(id));
  if (missing) throw new Error(`Missing ${label} id: ${missing}`);
}

export function deleteBiomarker(id: string): void {
  const db = getDb();
  const count = (db.prepare("SELECT COUNT(*) as n FROM test_results WHERE biomarker_id = ?").get(id) as { n: number }).n;
  if (count > 0) throw new Error(`Biomarker has ${count} recorded result(s) and cannot be deleted`);
  db.prepare("DELETE FROM biomarkers WHERE id = ?").run(id);
}

// ── CMS: Reference Ranges CRUD ───────────────────────────────────────────────

export function upsertRange(range: Partial<RefRange> & { biomarker_id: string }): RefRange {
  const db = getDb();
  const id = range.id ?? uuid();
  db.prepare(`INSERT OR REPLACE INTO reference_ranges
    (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max, ref_text,
     gender, age_min, age_max, cycle_phase, label, ref_min_inclusive, ref_max_inclusive, ethnicity)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, range.biomarker_id,
      range.ref_min ?? null, range.ref_max ?? null,
      range.optimal_min ?? null, range.optimal_max ?? null,
      range.ref_text ?? null, range.gender ?? null,
      range.age_min ?? null, range.age_max ?? null,
      range.cycle_phase ?? null, range.label ?? null,
      range.ref_min_inclusive ?? 1, range.ref_max_inclusive ?? 1,
      range.ethnicity ?? null);
  return db.prepare("SELECT * FROM reference_ranges WHERE id = ?").get(id) as RefRange;
}

const RANGE_UPDATABLE = new Set([
  "ref_min", "ref_max", "optimal_min", "optimal_max", "ref_text",
  "gender", "age_min", "age_max", "cycle_phase", "label",
  "ref_min_inclusive", "ref_max_inclusive", "ethnicity",
]);

/**
 * Update individual fields on an existing reference_ranges row.
 * Uses per-field UPDATE (not INSERT OR REPLACE) so untouched columns are preserved.
 */
export function updateRangeFields(rangeId: string, fields: Partial<RefRange>): RefRange {
  const db = getDb();
  for (const [key, val] of Object.entries(fields)) {
    if (!RANGE_UPDATABLE.has(key)) continue;
    db.prepare(`UPDATE reference_ranges SET ${key} = ? WHERE id = ?`).run(val ?? null, rangeId);
  }
  return db.prepare("SELECT * FROM reference_ranges WHERE id = ?").get(rangeId) as RefRange;
}

export function deleteRange(id: string): void {
  getDb().prepare("DELETE FROM reference_ranges WHERE id = ?").run(id);
}

// ── CMS: Panels CRUD ─────────────────────────────────────────────────────────

export function getAllPanels(): BiomarkerPanel[] {
  return getDb().prepare("SELECT * FROM biomarker_panels ORDER BY name").all() as BiomarkerPanel[];
}

/** Biomarker IDs belonging to a panel. */
export function getPanelMembers(panelId: string): string[] {
  return (getDb().prepare("SELECT biomarker_id FROM biomarker_panel_members WHERE panel_id = ?").all(panelId) as { biomarker_id: string }[])
    .map(r => r.biomarker_id);
}

export function getPanelsForBiomarker(biomarkerId: string): BiomarkerPanel[] {
  return getDb().prepare(`
    SELECT p.* FROM biomarker_panels p
    JOIN biomarker_panel_members m ON p.id = m.panel_id
    WHERE m.biomarker_id = ?
    ORDER BY p.name
  `).all(biomarkerId) as BiomarkerPanel[];
}

export function addBiomarkerToPanel(biomarkerId: string, panelId: string): void {
  getDb().prepare("INSERT OR IGNORE INTO biomarker_panel_members (panel_id, biomarker_id) VALUES (?,?)").run(panelId, biomarkerId);
}

export function removeBiomarkerFromPanel(biomarkerId: string, panelId: string): void {
  getDb().prepare("DELETE FROM biomarker_panel_members WHERE panel_id = ? AND biomarker_id = ?").run(panelId, biomarkerId);
}

export function createPanel(name: string, description?: string | null): BiomarkerPanel {
  const db = getDb();
  const id = uuid();
  db.prepare("INSERT INTO biomarker_panels (id, name, description) VALUES (?,?,?)").run(id, name, description ?? null);
  return db.prepare("SELECT * FROM biomarker_panels WHERE id = ?").get(id) as BiomarkerPanel;
}

// ── CMS: Correlations CRUD ────────────────────────────────────────────────────

export function getCorrelationsForBiomarker(biomarkerId: string): BiomarkerCorrelation[] {
  return getDb().prepare(`
    SELECT bc.*, b.name AS related_name
    FROM biomarker_correlations bc
    JOIN biomarkers b ON b.id = bc.related_id
    WHERE bc.biomarker_id = ?
    ORDER BY b.name
  `).all(biomarkerId) as BiomarkerCorrelation[];
}

export function addCorrelation(
  biomarkerId: string, relatedId: string,
  direction: "positive" | "negative", note?: string | null
): void {
  const db = getDb();
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO biomarker_correlations (id,biomarker_id,related_id,direction,note) VALUES (?,?,?,?,?)"
  );
  db.transaction(() => {
    stmt.run(uuid(), biomarkerId, relatedId, direction, note ?? null);
    stmt.run(uuid(), relatedId, biomarkerId, direction, note ?? null);
  })();
}

export function removeCorrelation(biomarkerId: string, relatedId: string): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM biomarker_correlations WHERE biomarker_id = ? AND related_id = ?").run(biomarkerId, relatedId);
    db.prepare("DELETE FROM biomarker_correlations WHERE biomarker_id = ? AND related_id = ?").run(relatedId, biomarkerId);
  })();
}

export function updateCorrelationNote(biomarkerId: string, relatedId: string, note: string): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare("UPDATE biomarker_correlations SET note = ? WHERE biomarker_id = ? AND related_id = ?").run(note, biomarkerId, relatedId);
    db.prepare("UPDATE biomarker_correlations SET note = ? WHERE biomarker_id = ? AND related_id = ?").run(note, relatedId, biomarkerId);
  })();
}

// ── CMS: Aliases CRUD ────────────────────────────────────────────────────────

export function getAliasesForBiomarker(biomarkerId: string): string[] {
  return (getDb().prepare("SELECT alias FROM biomarker_aliases WHERE biomarker_id = ? ORDER BY alias").all(biomarkerId) as { alias: string }[])
    .map(r => r.alias);
}

export function addAlias(alias: string, biomarkerId: string): void {
  getDb().prepare("INSERT OR IGNORE INTO biomarker_aliases (alias, biomarker_id) VALUES (?,?)").run(alias.toLowerCase().trim(), biomarkerId);
}

export function removeAlias(alias: string): void {
  getDb().prepare("DELETE FROM biomarker_aliases WHERE alias = ?").run(alias.toLowerCase().trim());
}

// ── DB alias lookup (used in save pipeline) ───────────────────────────────────
// Queries biomarker_aliases table; returns null if not found.
// DB takes priority over static BIOMARKER_ALIASES so CMS edits take effect immediately.

export function lookupAlias(name: string): string | null {
  const row = getDb()
    .prepare("SELECT biomarker_id FROM biomarker_aliases WHERE alias = ?")
    .get(name.toLowerCase().trim()) as { biomarker_id: string } | undefined;
  return row?.biomarker_id ?? null;
}

// ── IVF types ─────────────────────────────────────────────────────────────────

export interface IvfCycle {
  id: string;
  life_event_id: string | null;
  health_chapter_id: string | null;
  name: string;
  start_date: string;
  retrieval_date: string | null;
  status: "planned" | "active" | "completed" | "cancelled";
  protocol: string | null;
  clinic_name: string | null;
  doctor_name: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface Medication {
  name: string;
  dose: number;
  unit: string;
  time?: string;
  notes?: string;
}

/**
 * A Medication with an explicit date range for bulk application across stim days.
 * fromDate and toDate are ISO YYYY-MM-DD strings (both inclusive).
 * When fromDate === toDate the range covers exactly one day.
 */
export interface MedicationRangeEntry extends Medication {
  fromDate: string;
  toDate: string;
}

export interface TriggerData {
  time: string | null;   // optional — user may record meds without a time
  meds: { name: string; dose: number; unit: string }[];
  isDual: boolean;
  retrievalDatetime: string | null;
  notes?: string;
}

export interface ClinicalNote {
  text: string;
  type: string;
  author: string;
  visibility: "private" | "shared";
  created_at: string;
}

export interface StimLabValues {
  e2?:   { value: number; unit: string };
  lh?:   { value: number; unit: string };
  prog?: { value: number; unit: string };
  fsh?:  { value: number; unit: string };
}

export interface StimDayRow {
  id: string | null;
  date: string;
  cycle_day: number;
  day_type: string | null;
  medications: Medication[];
  follicles: number[];
  endo_thickness: number | null;
  trigger_data: TriggerData | null;
  clinical_notes: ClinicalNote[];
  source: "manual" | "extracted" | "none";
  labs: StimLabValues;
}

// Input type for creating / upserting a stim day.
export interface StimDayInput {
  id?: string;
  cycle_id: string;
  date: string;
  cycle_day?: number | null;
  day_type?: string;
  medications?: Medication[];
  follicles?: number[];
  endo_thickness?: number | null;
  trigger_data?: TriggerData | null;
  clinical_notes?: ClinicalNote[];
  source?: "manual" | "extracted";
  labs?: StimLabValues;
}

// ── Retrieval outcome types ────────────────────────────────────────────────────

export interface BlastocystEntry {
  day: number;
  grade: string;
  count: number;
}

export interface RetrievalOutcome {
  id: string;
  cycle_id: string;
  retrieval_date: string | null;
  eggs_retrieved: number | null;
  eggs_mature: number | null;
  eggs_fertilized: number | null;
  blastocysts: BlastocystEntry[];
  pgt_a_done: number;
  euploid_count: number | null;
  outcome_notes: string | null;
  discussion_points: string[];
  status: "completed" | "cancelled";
  created_at: string;
  updated_at: string;
}

export interface RetrievalOutcomeInput {
  cycle_id: string;
  retrieval_date?: string | null;
  eggs_retrieved?: number | null;
  eggs_mature?: number | null;
  eggs_fertilized?: number | null;
  blastocysts?: BlastocystEntry[];
  pgt_a_done?: number;
  euploid_count?: number | null;
  outcome_notes?: string | null;
  discussion_points?: string[];
  status?: "completed" | "cancelled";
}

// ── IVF helpers — date utilities ──────────────────────────────────────────────

/** Returns YYYY-MM-DD string for today (local date). */
function todayIso(): string {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

/** Returns array of ISO date strings for every calendar day [start, end] inclusive. */
export function dateRange(start: string, end: string): string[] {
  const result: string[] = [];
  const cur = new Date(start + "T00:00:00Z");
  const last = new Date(end + "T00:00:00Z");
  while (cur <= last) {
    result.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return result;
}

/** Deterministic lab_report ID for IVF stim (allows safe upsert without re-cascading). */
function ivfLabReportId(cycleId: string, date: string): string {
  return `ivf-stim-${cycleId}-${date}`;
}

/** Deterministic test_result ID for IVF stim (allows safe INSERT OR REPLACE). */
function ivfResultId(cycleId: string, date: string, biomarkerId: string): string {
  return `ivf-stim-${cycleId}-${date}-${biomarkerId}`;
}

// ── IVF cycle CRUD ────────────────────────────────────────────────────────────

export function getIvfCycles(): IvfCycle[] {
  return getDb()
    .prepare("SELECT * FROM ivf_cycles ORDER BY start_date DESC")
    .all() as IvfCycle[];
}

export function getIvfCycleById(id: string): IvfCycle | null {
  return (getDb()
    .prepare("SELECT * FROM ivf_cycles WHERE id = ?")
    .get(id) as IvfCycle | undefined) ?? null;
}

/** Find-or-create the single system Fertility chapter that owns IVF cycles (S6). */
function ensureFertilityChapter(db: Database.Database): string {
  const existing = db.prepare("SELECT id FROM health_chapters WHERE domain = 'reproductive' ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
  if (existing) return existing.id;
  db.prepare(`INSERT OR IGNORE INTO health_chapters (id, domain, subtype, label, status, attributes)
              VALUES ('hc_fertility_default', 'reproductive', 'fertility', 'Fertility (IVF)', 'active', ?)`).run(JSON.stringify({ system: true }));
  return "hc_fertility_default";
}

export function createIvfCycle(data: {
  name: string;
  start_date: string;
  status?: string;
  retrieval_date?: string | null;
  protocol?: string | null;
  clinic_name?: string | null;
  doctor_name?: string | null;
  notes?: string | null;
}): IvfCycle {
  const db = getDb();
  const cycleId = uuid();

  // C4: no life_events shadow copy — the cycle itself is the timeline source
  // (getTimelineEvents / ivfCycleEvents read ivf_cycles directly).
  const chapterId = ensureFertilityChapter(db);
  db.prepare(`
    INSERT INTO ivf_cycles
      (id, life_event_id, health_chapter_id, name, start_date, retrieval_date, status, protocol, clinic_name, doctor_name, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    cycleId, null, chapterId, data.name, data.start_date,
    data.retrieval_date || null,
    data.status ?? "planned",
    data.protocol ?? null,
    data.clinic_name ?? null,
    data.doctor_name ?? null,
    data.notes ?? null,
  );

  return getIvfCycleById(cycleId)!;
}

export function updateIvfCycle(id: string, data: Partial<Omit<IvfCycle, "id" | "created_at" | "life_event_id">>): IvfCycle {
  const db = getDb();
  const current = getIvfCycleById(id);
  if (!current) throw new Error(`IVF cycle not found: ${id}`);

  const fields: string[] = [];
  const values: unknown[] = [];
  const allowed: (keyof typeof data)[] = ["name", "start_date", "retrieval_date", "status", "protocol", "clinic_name", "doctor_name", "notes"];
  for (const key of allowed) {
    const v = (data as Record<string, unknown>)[key];
    // Skip absent AND undefined keys — the PATCH route builds its object with
    // every field, so a partial body (e.g. rename-only) arrives as undefined.
    if (key in data && v !== undefined) {
      fields.push(`${key} = ?`);
      // Cleared date inputs submit "" — store NULL (resolveRanges' open-window
      // and timeline ongoing checks key on NULL retrieval_date).
      values.push(key === "retrieval_date" || key === "start_date" ? (v || null) : (v ?? null));
    }
  }
  if (fields.length > 0) {
    fields.push("updated_at = datetime('now')");
    values.push(id);
    db.prepare(`UPDATE ivf_cycles SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  }

  return getIvfCycleById(id)!;
}

export function deleteIvfCycle(id: string): void {
  // ON DELETE CASCADE removes stim_cycle_days. The cycle IS the timeline entry —
  // deleting it removes the period (C4). Any legacy life_event_id points into the
  // immutable life_events_archive (C5) and needs no cleanup.
  getDb().prepare("DELETE FROM ivf_cycles WHERE id = ?").run(id);
}

// ── Stim day helpers ──────────────────────────────────────────────────────────

/**
 * Returns one StimDayRow per calendar day in the cycle's date window.
 * Days with no stim_cycle_days record → synthetic empty rows (source='none', id=null).
 * Labs are joined from test_results (cycle_phase='IVF stim') by date.
 */
export function getStimDays(cycleId: string): StimDayRow[] {
  const db = getDb();
  const cycle = getIvfCycleById(cycleId);
  if (!cycle) return [];

  const endDate = cycle.retrieval_date ?? todayIso();
  const dates = dateRange(cycle.start_date, endDate);

  // Fetch all real stim day records for this cycle.
  const realDays = db.prepare(
    "SELECT * FROM stim_cycle_days WHERE cycle_id = ? ORDER BY date ASC"
  ).all(cycleId) as {
    id: string; cycle_id: string; date: string; cycle_day: number | null;
    day_type: string | null; medications: string; follicles: string;
    endo_thickness: number | null; trigger_data: string | null;
    clinical_notes: string; source: string; created_at: string; updated_at: string;
  }[];
  const dayByDate = new Map(realDays.map(d => [d.date, d]));

  type LabRow = { biomarker_id: string; value: number; unit: string | null; date: string };
  const IVF_LAB_IDS = ["e2", "lh", "prog", "fsh"];

  // Query 1: IVF-stim entries explicitly entered via the IVF modal (deterministic IDs).
  const ivfLabRows = db.prepare(`
    SELECT tr.biomarker_id, tr.value, b.unit, lr.report_date as date
    FROM test_results tr
    JOIN lab_reports lr ON tr.report_id = lr.id
    JOIN biomarkers b ON tr.biomarker_id = b.id
    WHERE tr.cycle_phase = 'IVF stim'
      AND lr.report_date >= ?
      AND lr.report_date <= ?
      AND lr.id LIKE 'ivf-stim-' || ? || '-%'
  `).all(cycle.start_date, endDate, cycleId) as LabRow[];

  // Query 2: Regular lab report entries (PDF uploads / manual review) for IVF-relevant
  // biomarkers within the cycle's date window.  Excluded: any row already covered by the
  // ivf-stim deterministic IDs (prevents double-counting if data overlaps).
  const regularLabRows = db.prepare(`
    SELECT tr.biomarker_id, tr.value,
           COALESCE(tr.lab_unit, b.unit) as unit,
           lr.report_date as date
    FROM test_results tr
    JOIN lab_reports lr ON tr.report_id = lr.id
    JOIN biomarkers b ON tr.biomarker_id = b.id
    WHERE tr.biomarker_id IN ('e2', 'lh', 'prog', 'fsh')
      AND lr.report_date >= ?
      AND lr.report_date <= ?
      AND lr.id NOT LIKE 'ivf-stim-%'
      AND tr.value IS NOT NULL
    ORDER BY lr.report_date ASC, lr.id ASC
  `).all(cycle.start_date, endDate) as LabRow[];

  // Merge: regular lab rows as baseline, IVF-entered rows override (last writer wins).
  const labsByDate = new Map<string, StimLabValues>();
  for (const row of [...regularLabRows, ...ivfLabRows]) {
    if (!labsByDate.has(row.date)) labsByDate.set(row.date, {});
    const entry = labsByDate.get(row.date)!;
    const labId = row.biomarker_id as keyof StimLabValues;
    if (IVF_LAB_IDS.includes(labId)) {
      (entry as Record<string, { value: number; unit: string }>)[labId] = {
        value: row.value,
        unit: row.unit ?? "",
      };
    }
  }

  // Build result array — one row per calendar day.
  return dates.map((date, idx) => {
    const cycleDay = idx + 1;
    const real = dayByDate.get(date);
    const labs = labsByDate.get(date) ?? {};

    if (!real) {
      return {
        id: null,
        date,
        cycle_day: cycleDay,
        day_type: null,
        medications: [],
        follicles: [],
        endo_thickness: null,
        trigger_data: null,
        clinical_notes: [],
        source: "none" as const,
        labs,
      };
    }

    return {
      id: real.id,
      date: real.date,
      cycle_day: real.cycle_day ?? cycleDay,
      day_type: real.day_type,
      medications: JSON.parse(real.medications) as Medication[],
      follicles: JSON.parse(real.follicles) as number[],
      endo_thickness: real.endo_thickness,
      trigger_data: real.trigger_data ? JSON.parse(real.trigger_data) as TriggerData : null,
      clinical_notes: JSON.parse(real.clinical_notes) as ClinicalNote[],
      source: real.source as "manual" | "extracted",
      labs,
    };
  });
}

/**
 * Creates or updates a stim_cycle_days record.
 * When labs (e2/lh/prog/fsh) are provided, atomically syncs them to test_results
 * via a deterministic lab_report ID (`ivf-stim-{cycleId}-{date}`).
 */
export function upsertStimDay(data: StimDayInput): StimDayRow {
  const db = getDb();
  const cycle = getIvfCycleById(data.cycle_id);
  if (!cycle) throw new Error(`IVF cycle not found: ${data.cycle_id}`);

  const dayId = data.id ?? uuid();
  const cycleDay = data.cycle_day ?? (
    Math.floor(
      (new Date(data.date + "T00:00:00Z").getTime() -
       new Date(cycle.start_date + "T00:00:00Z").getTime()) /
      86400000
    ) + 1
  );

  db.prepare(`
    INSERT INTO stim_cycle_days
      (id, cycle_id, date, cycle_day, day_type, medications, follicles,
       endo_thickness, trigger_data, clinical_notes, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(cycle_id, date) DO UPDATE SET
      cycle_day       = excluded.cycle_day,
      day_type        = excluded.day_type,
      medications     = excluded.medications,
      follicles       = excluded.follicles,
      endo_thickness  = excluded.endo_thickness,
      trigger_data    = excluded.trigger_data,
      clinical_notes  = excluded.clinical_notes,
      source          = excluded.source,
      updated_at      = datetime('now')
  `).run(
    dayId,
    data.cycle_id,
    data.date,
    cycleDay,
    data.day_type ?? "monitoring",
    JSON.stringify(data.medications ?? []),
    JSON.stringify(data.follicles ?? []),
    data.endo_thickness ?? null,
    data.trigger_data ? JSON.stringify(data.trigger_data) : null,
    JSON.stringify(data.clinical_notes ?? []),
    data.source ?? "manual",
  );

  // Sync labs to test_results atomically.
  if (data.labs) {
    const labReportId = ivfLabReportId(data.cycle_id, data.date);
    // Ensure the lab_report row exists (INSERT OR IGNORE — safe to call repeatedly).
    db.prepare(`
      INSERT OR IGNORE INTO lab_reports (id, report_date, lab_name)
      VALUES (?, ?, 'IVF Stim')
    `).run(labReportId, data.date);

    const labMap: Record<string, { value: number; unit: string } | undefined> = {
      e2:   data.labs.e2,
      lh:   data.labs.lh,
      prog: data.labs.prog,
      fsh:  data.labs.fsh,
    };

    for (const [biomarkerId, lab] of Object.entries(labMap)) {
      const resultId = ivfResultId(data.cycle_id, data.date, biomarkerId);
      if (lab && lab.value != null) {
        db.prepare(`
          INSERT OR REPLACE INTO test_results
            (id, report_id, biomarker_id, value, cycle_phase, cycle_day)
          VALUES (?, ?, ?, ?, 'IVF stim', ?)
        `).run(resultId, labReportId, biomarkerId, lab.value, cycleDay);
      } else {
        // Lab value removed — delete the test_result row.
        db.prepare("DELETE FROM test_results WHERE id = ?").run(resultId);
      }
    }
  }

  // Return the full enriched row.
  const rows = getStimDays(data.cycle_id);
  return rows.find(r => r.date === data.date) ?? rows[0];
}

/**
 * Deletes a stim day record and its associated IVF-stim test_results.
 * The lab_report is also deleted (cascade removes test_results).
 */
export function deleteStimDay(id: string): void {
  const db = getDb();
  const row = db.prepare("SELECT cycle_id, date FROM stim_cycle_days WHERE id = ?").get(id) as
    { cycle_id: string; date: string } | undefined;
  if (!row) return;

  // Delete the deterministic lab_report → cascade deletes test_results.
  db.prepare("DELETE FROM lab_reports WHERE id = ?")
    .run(ivfLabReportId(row.cycle_id, row.date));

  // Delete the stim day itself.
  db.prepare("DELETE FROM stim_cycle_days WHERE id = ?").run(id);
}

// ── Retrieval outcome helpers ──────────────────────────────────────────────────

/** Raw DB row for ivf_retrieval_outcomes (JSON fields as strings). */
interface RawRetrievalOutcome {
  id: string;
  cycle_id: string;
  retrieval_date: string | null;
  eggs_retrieved: number | null;
  eggs_mature: number | null;
  eggs_fertilized: number | null;
  blastocysts: string;
  pgt_a_done: number;
  euploid_count: number | null;
  outcome_notes: string | null;
  discussion_points: string;
  status: string;
  created_at: string;
  updated_at: string;
}

function parseRetrievalOutcome(raw: RawRetrievalOutcome): RetrievalOutcome {
  return {
    ...raw,
    blastocysts: JSON.parse(raw.blastocysts) as BlastocystEntry[],
    discussion_points: JSON.parse(raw.discussion_points) as string[],
    status: raw.status as "completed" | "cancelled",
  };
}

/**
 * Returns the retrieval outcome for a cycle, or null if none recorded.
 */
export function getRetrievalOutcome(cycleId: string): RetrievalOutcome | null {
  const db = getDb();
  const raw = db.prepare(
    "SELECT * FROM ivf_retrieval_outcomes WHERE cycle_id = ? LIMIT 1"
  ).get(cycleId) as RawRetrievalOutcome | undefined;
  return raw ? parseRetrievalOutcome(raw) : null;
}

/**
 * Creates or updates the retrieval outcome for a cycle.
 * Uses the cycle_id as the natural unique key (one outcome per cycle).
 */
export function upsertRetrievalOutcome(data: RetrievalOutcomeInput): RetrievalOutcome {
  const db = getDb();
  const cycle = getIvfCycleById(data.cycle_id);
  if (!cycle) throw new Error(`IVF cycle not found: ${data.cycle_id}`);

  const existing = getRetrievalOutcome(data.cycle_id);
  const id = existing?.id ?? uuid();

  db.prepare(`
    INSERT INTO ivf_retrieval_outcomes
      (id, cycle_id, retrieval_date, eggs_retrieved, eggs_mature, eggs_fertilized,
       blastocysts, pgt_a_done, euploid_count, outcome_notes, discussion_points, status,
       created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      retrieval_date    = excluded.retrieval_date,
      eggs_retrieved    = excluded.eggs_retrieved,
      eggs_mature       = excluded.eggs_mature,
      eggs_fertilized   = excluded.eggs_fertilized,
      blastocysts       = excluded.blastocysts,
      pgt_a_done        = excluded.pgt_a_done,
      euploid_count     = excluded.euploid_count,
      outcome_notes     = excluded.outcome_notes,
      discussion_points = excluded.discussion_points,
      status            = excluded.status,
      updated_at        = datetime('now')
  `).run(
    id,
    data.cycle_id,
    data.retrieval_date ?? null,
    data.eggs_retrieved ?? null,
    data.eggs_mature ?? null,
    data.eggs_fertilized ?? null,
    JSON.stringify(data.blastocysts ?? []),
    data.pgt_a_done ?? 0,
    data.euploid_count ?? null,
    data.outcome_notes ?? null,
    JSON.stringify(data.discussion_points ?? []),
    data.status ?? "completed",
  );

  return getRetrievalOutcome(data.cycle_id)!;
}

// ── Medication range helpers ───────────────────────────────────────────────────

/**
 * Applies a list of medication range entries to all stim cycle days within each entry's
 * [fromDate, toDate] window.
 *
 * Merge semantics (never replaces entire day):
 *   - Existing row → reads medications JSON, finds entry by name, updates dose/unit/time/notes
 *     if found, pushes as new medication if not. Only the medications column is written.
 *     Follicles, endo_thickness, trigger_data, clinical_notes, labs, day_type, cycle_day
 *     on existing rows are NEVER modified.
 *   - No row → inserts a minimal new row (source='manual', empty follicles/clinical_notes).
 *
 * Date ranges are clamped to [cycle.start_date, cycle.retrieval_date ?? todayIso()].
 * All writes are wrapped in a single transaction for atomicity.
 */
export function applyMedicationRanges(
  cycleId: string,
  entries: MedicationRangeEntry[]
): void {
  if (entries.length === 0) return;

  const db = getDb();
  const cycle = getIvfCycleById(cycleId);
  if (!cycle) throw new Error(`IVF cycle not found: ${cycleId}`);

  const cycleStart = cycle.start_date;
  const cycleEnd   = cycle.retrieval_date ?? todayIso();

  // Precompile statements — reused across the transaction
  const stmtGet = db.prepare<[string, string]>(
    "SELECT id, medications FROM stim_cycle_days WHERE cycle_id = ? AND date = ?"
  );
  const stmtUpdateMeds = db.prepare<[string, string, string]>(
    "UPDATE stim_cycle_days SET medications = ?, updated_at = datetime('now') WHERE cycle_id = ? AND date = ?"
  );
  const stmtInsert = db.prepare(`
    INSERT OR IGNORE INTO stim_cycle_days
      (id, cycle_id, date, cycle_day, medications, follicles, clinical_notes, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, '[]', '[]', 'manual', datetime('now'), datetime('now'))
  `);

  db.transaction(() => {
    for (const entry of entries) {
      const { fromDate, toDate, ...med } = entry;

      // Clamp to cycle window
      const effectiveStart = fromDate < cycleStart ? cycleStart : fromDate;
      const effectiveEnd   = toDate   > cycleEnd   ? cycleEnd   : toDate;
      if (effectiveStart > effectiveEnd) continue;

      for (const date of dateRange(effectiveStart, effectiveEnd)) {
        const existing = stmtGet.get(cycleId, date) as
          { id: string; medications: string } | undefined;

        if (existing) {
          // Merge: update by name or push
          const meds: Medication[] = JSON.parse(existing.medications);
          const idx = meds.findIndex(m => m.name === med.name);
          const merged: Medication = {
            name:  med.name,
            dose:  med.dose,
            unit:  med.unit,
            ...(med.time  != null && { time:  med.time  }),
            ...(med.notes != null && { notes: med.notes }),
          };
          if (idx >= 0) meds[idx] = merged;
          else meds.push(merged);
          stmtUpdateMeds.run(JSON.stringify(meds), cycleId, date);
        } else {
          // Insert minimal new row
          const cycleDay = Math.floor(
            (new Date(date + "T00:00:00Z").getTime() -
             new Date(cycleStart + "T00:00:00Z").getTime()) / 86400000
          ) + 1;
          const medsJson = JSON.stringify([{
            name: med.name,
            dose: med.dose,
            unit: med.unit,
            ...(med.time  != null && { time:  med.time  }),
            ...(med.notes != null && { notes: med.notes }),
          }]);
          stmtInsert.run(uuid(), cycleId, date, cycleDay, medsJson);
        }
      }
    }
  })();
}

// ── Scan findings (per-lesion metadata) ───────────────────────────────────────

export interface ScanFinding {
  id: string;
  report_id: string | null;
  scan_date: string;
  finding_type: string;
  finding_num: number;
  dim_x: number | null;
  dim_y: number | null;
  dim_z: number | null;
  mean_mm: number | null;
  volume_cm3: number | null;
  location: string | null;
  subtype: string | null;
  figo_class: string | null;
  cavity_impact: string | null;
  notes: string | null;
  // v38: structured body-imaging fields
  organ: string | null;
  finding_category: string | null;
  side: string | null;
  grading_system: string | null;
  grade: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScanFindingInput {
  report_id?: string | null;
  scan_date: string;
  finding_type?: string;
  finding_num?: number;
  dim_x?: number | null;
  dim_y?: number | null;
  dim_z?: number | null;
  mean_mm?: number | null;
  volume_cm3?: number | null;
  location?: string | null;
  subtype?: string | null;
  figo_class?: string | null;
  cavity_impact?: string | null;
  notes?: string | null;
  // v38: structured body-imaging fields
  organ?: string | null;
  finding_category?: string | null;
  side?: string | null;
  grading_system?: string | null;
  grade?: string | null;
}

export function getScanFindings(filter: { reportId?: string; findingType?: string } = {}): ScanFinding[] {
  const db = getDb();
  if (filter.reportId) {
    return db.prepare("SELECT * FROM scan_findings WHERE report_id = ? ORDER BY scan_date DESC, finding_num ASC")
      .all(filter.reportId) as ScanFinding[];
  }
  if (filter.findingType) {
    return db.prepare("SELECT * FROM scan_findings WHERE finding_type = ? ORDER BY scan_date DESC, finding_num ASC")
      .all(filter.findingType) as ScanFinding[];
  }
  return db.prepare("SELECT * FROM scan_findings ORDER BY scan_date DESC, finding_num ASC")
    .all() as ScanFinding[];
}

export function createScanFinding(data: ScanFindingInput): ScanFinding {
  const db = getDb();
  const id = uuid();
  const organVal = data.organ ?? null;
  const findingCat = data.finding_category ?? null;
  // Derive finding_type from organ+category when not explicitly supplied.
  const findingType = data.finding_type
    ?? (organVal && findingCat ? `${organVal}_${findingCat}` : organVal ?? "fibroid");
  db.prepare(`
    INSERT INTO scan_findings
      (id, report_id, scan_date, finding_type, finding_num,
       dim_x, dim_y, dim_z, mean_mm, volume_cm3,
       location, subtype, figo_class, cavity_impact, notes,
       organ, finding_category, side, grading_system, grade)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    id,
    data.report_id ?? null,
    data.scan_date,
    findingType,
    data.finding_num ?? 1,
    data.dim_x ?? null,
    data.dim_y ?? null,
    data.dim_z ?? null,
    data.mean_mm ?? null,
    data.volume_cm3 ?? null,
    data.location ?? null,
    data.subtype ?? null,
    data.figo_class ?? null,
    data.cavity_impact ?? null,
    data.notes ?? null,
    organVal,
    findingCat,
    data.side ?? null,
    data.grading_system ?? null,
    data.grade ?? null,
  );
  return db.prepare("SELECT * FROM scan_findings WHERE id = ?").get(id) as ScanFinding;
}

export function updateScanFinding(id: string, data: Partial<ScanFindingInput>): ScanFinding | null {
  const db = getDb();
  const fields: string[] = [];
  const values: unknown[] = [];
  const allowed = [
    "report_id", "scan_date", "finding_type", "finding_num",
    "dim_x", "dim_y", "dim_z", "mean_mm", "volume_cm3",
    "location", "subtype", "figo_class", "cavity_impact", "notes",
    "organ", "finding_category", "side", "grading_system", "grade",
  ] as const;
  for (const key of allowed) {
    if (key in data) {
      fields.push(`${key} = ?`);
      values.push((data as Record<string, unknown>)[key] ?? null);
    }
  }
  if (fields.length === 0) return db.prepare("SELECT * FROM scan_findings WHERE id = ?").get(id) as ScanFinding | null;
  fields.push("updated_at = datetime('now')");
  values.push(id);
  db.prepare(`UPDATE scan_findings SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  return db.prepare("SELECT * FROM scan_findings WHERE id = ?").get(id) as ScanFinding | null;
}

export function deleteScanFinding(id: string): void {
  getDb().prepare("DELETE FROM scan_findings WHERE id = ?").run(id);
}

// ── IVF Financials ────────────────────────────────────────────────────────────

export type ExpenseCategory =
  | "medication" | "monitoring" | "retrieval" | "embryology"
  | "pgt_a" | "storage" | "other";

export type CoverageType = "medisave" | "insurance" | "grant" | "other";

export interface IvfExpenseItem {
  id: string;
  cycle_id: string;
  category: ExpenseCategory;
  name: string;
  quantity: number | null;
  unit: string | null;
  cost_per_unit: number | null;
  total_amount: number;
  currency: string;
  notes: string | null;
  created_at: string;
}

export interface IvfExpenseItemInput {
  category: ExpenseCategory;
  name: string;
  quantity?: number | null;
  unit?: string | null;
  cost_per_unit?: number | null;
  total_amount: number;
  currency?: string;
  notes?: string | null;
}

export interface IvfCoverageEntry {
  id: string;
  cycle_id: string;
  coverage_type: CoverageType;
  provider_name: string | null;
  amount: number;
  currency: string;
  notes: string | null;
  created_at: string;
}

export interface IvfCoverageEntryInput {
  coverage_type: CoverageType;
  provider_name?: string | null;
  amount: number;
  currency?: string;
  notes?: string | null;
}

export function getExpenseItems(cycleId: string): IvfExpenseItem[] {
  return getDb()
    .prepare("SELECT * FROM ivf_expense_items WHERE cycle_id = ? ORDER BY created_at ASC")
    .all(cycleId) as IvfExpenseItem[];
}

export function createExpenseItem(cycleId: string, data: IvfExpenseItemInput): IvfExpenseItem {
  const db = getDb();
  const id = uuid();
  db.prepare(`
    INSERT INTO ivf_expense_items
      (id, cycle_id, category, name, quantity, unit, cost_per_unit, total_amount, currency, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run(
    id, cycleId,
    data.category, data.name,
    data.quantity ?? null, data.unit ?? null, data.cost_per_unit ?? null,
    data.total_amount,
    data.currency ?? "SGD",
    data.notes ?? null,
  );
  return db.prepare("SELECT * FROM ivf_expense_items WHERE id = ?").get(id) as IvfExpenseItem;
}

export function updateExpenseItem(id: string, data: Partial<IvfExpenseItemInput>): IvfExpenseItem | null {
  const db = getDb();
  const allowed = ["category", "name", "quantity", "unit", "cost_per_unit", "total_amount", "currency", "notes"] as const;
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const key of allowed) {
    if (key in data) {
      fields.push(`${key} = ?`);
      values.push((data as Record<string, unknown>)[key] ?? null);
    }
  }
  if (fields.length === 0) return db.prepare("SELECT * FROM ivf_expense_items WHERE id = ?").get(id) as IvfExpenseItem | null;
  values.push(id);
  db.prepare(`UPDATE ivf_expense_items SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  return db.prepare("SELECT * FROM ivf_expense_items WHERE id = ?").get(id) as IvfExpenseItem | null;
}

export function deleteExpenseItem(id: string): void {
  getDb().prepare("DELETE FROM ivf_expense_items WHERE id = ?").run(id);
}

export function getCoverageEntries(cycleId: string): IvfCoverageEntry[] {
  return getDb()
    .prepare("SELECT * FROM ivf_coverage WHERE cycle_id = ? ORDER BY created_at ASC")
    .all(cycleId) as IvfCoverageEntry[];
}

export function createCoverageEntry(cycleId: string, data: IvfCoverageEntryInput): IvfCoverageEntry {
  const db = getDb();
  const id = uuid();
  db.prepare(`
    INSERT INTO ivf_coverage
      (id, cycle_id, coverage_type, provider_name, amount, currency, notes)
    VALUES (?,?,?,?,?,?,?)
  `).run(
    id, cycleId,
    data.coverage_type, data.provider_name ?? null,
    data.amount,
    data.currency ?? "SGD",
    data.notes ?? null,
  );
  return db.prepare("SELECT * FROM ivf_coverage WHERE id = ?").get(id) as IvfCoverageEntry;
}

export function updateCoverageEntry(id: string, data: Partial<IvfCoverageEntryInput>): IvfCoverageEntry | null {
  const db = getDb();
  const allowed = ["coverage_type", "provider_name", "amount", "currency", "notes"] as const;
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const key of allowed) {
    if (key in data) {
      fields.push(`${key} = ?`);
      values.push((data as Record<string, unknown>)[key] ?? null);
    }
  }
  if (fields.length === 0) return db.prepare("SELECT * FROM ivf_coverage WHERE id = ?").get(id) as IvfCoverageEntry | null;
  values.push(id);
  db.prepare(`UPDATE ivf_coverage SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  return db.prepare("SELECT * FROM ivf_coverage WHERE id = ?").get(id) as IvfCoverageEntry | null;
}

export function deleteCoverageEntry(id: string): void {
  getDb().prepare("DELETE FROM ivf_coverage WHERE id = ?").run(id);
}

// ── Microbiology / infection episodes ─────────────────────────────────────────
// Episodes live natively on health_chapters (domain='infection') since C5 —
// migration 54 repointed microbiology_cultures to the chapter. The API shape
// keeps `event` in the LifeEvent read-model shape (episode id == chapter id),
// so /api/infections and the upload-review flow are unchanged.

export interface MicrobiologyCulture {
  id: string;
  health_chapter_id: string;
  report_id: string | null;
  specimen_type: string;
  organism_name: string | null;
  viable_count: number | null;
  viable_count_unit: string;
  growth_result: string;
  notes: string | null;
  created_at: string;
}

export interface SensitivityResult {
  id: string;
  culture_id: string;
  antibiotic: string;
  sensitivity_class: "S" | "I" | "R";
  mic_value: number | null;
  mic_unit: string | null;
  created_at: string;
}

export interface InfectionEpisode {
  event: LifeEvent;
  culture: MicrobiologyCulture | null;
  sensitivities: SensitivityResult[];
}

interface InfectionChapterRow {
  id: string; parent_id: string | null; label: string;
  start_date: string | null; end_date: string | null; notes: string | null;
}

function infectionChapterToEvent(c: InfectionChapterRow): LifeEvent {
  return {
    id: c.id, parent_id: c.parent_id, label: c.label, start_date: c.start_date ?? "",
    end_date: c.end_date, kind: "infection", dose: null, notes: c.notes, cycle_phase: null,
  };
}

function episodeFromChapter(db: Database.Database, c: InfectionChapterRow): InfectionEpisode {
  const culture = db
    .prepare("SELECT * FROM microbiology_cultures WHERE health_chapter_id = ?")
    .get(c.id) as MicrobiologyCulture | null;
  const sensitivities = culture
    ? (db
        .prepare("SELECT * FROM sensitivity_results WHERE culture_id = ? ORDER BY rowid")
        .all(culture.id) as SensitivityResult[])
    : [];
  return { event: infectionChapterToEvent(c), culture, sensitivities };
}

export function getInfectionEpisodes(): InfectionEpisode[] {
  const db = getDb();
  const chapters = db
    .prepare("SELECT id, parent_id, label, start_date, end_date, notes FROM health_chapters WHERE domain = 'infection' ORDER BY (start_date IS NULL), start_date DESC")
    .all() as InfectionChapterRow[];
  return chapters.map(c => episodeFromChapter(db, c));
}

export function getInfectionEpisode(episodeId: string): InfectionEpisode | null {
  const db = getDb();
  const chapter = db
    .prepare("SELECT id, parent_id, label, start_date, end_date, notes FROM health_chapters WHERE id = ? AND domain = 'infection'")
    .get(episodeId) as InfectionChapterRow | undefined;
  if (!chapter) return null;
  return episodeFromChapter(db, chapter);
}

export interface CreateInfectionEpisodeInput {
  label: string;
  start_date: string;
  end_date?: string | null;
  notes?: string | null;
  parent_id?: string | null;
  culture: {
    report_id?: string | null;
    specimen_type?: string;
    organism_name?: string | null;
    viable_count?: number | null;
    viable_count_unit?: string;
    growth_result?: string;
    notes?: string | null;
  };
  sensitivities: Array<{
    antibiotic: string;
    sensitivity_class: "S" | "I" | "R";
    mic_value?: number | null;
    mic_unit?: string | null;
  }>;
}

export function createInfectionEpisode(input: CreateInfectionEpisodeInput): InfectionEpisode {
  const db = getDb();
  const chapterId = uuid();
  const cultureId = uuid();

  db.transaction(() => {
    // C5: the chapter IS the episode — single write, no life_events shadow copy.
    // parent_id is a chapter id (e.g. a "Recurrent UTI" parent); wired only if it exists.
    const chapterParent = input.parent_id
      && db.prepare("SELECT 1 FROM health_chapters WHERE id = ?").get(input.parent_id)
      ? input.parent_id : null;
    db.prepare(
      `INSERT INTO health_chapters
         (id, domain, subtype, parent_id, label, status, start_date, end_date, notes, attributes)
       VALUES (?, 'infection', NULL, ?, ?, ?, ?, ?, ?, '{}')`
    ).run(
      chapterId,
      chapterParent,
      input.label,
      input.end_date ? "resolved" : "active",
      input.start_date,
      input.end_date ?? null,
      input.notes ?? null,
    );

    db.prepare(
      `INSERT INTO microbiology_cultures
         (id, health_chapter_id, report_id, specimen_type, organism_name, viable_count, viable_count_unit, growth_result, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      cultureId,
      chapterId,
      input.culture.report_id ?? null,
      input.culture.specimen_type ?? "urine",
      input.culture.organism_name ?? null,
      input.culture.viable_count ?? null,
      input.culture.viable_count_unit ?? "CFU/mL",
      input.culture.growth_result ?? "No Growth",
      input.culture.notes ?? null
    );

    const insSens = db.prepare(
      `INSERT INTO sensitivity_results (id, culture_id, antibiotic, sensitivity_class, mic_value, mic_unit)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const s of input.sensitivities) {
      insSens.run(uuid(), cultureId, s.antibiotic, s.sensitivity_class, s.mic_value ?? null, s.mic_unit ?? null);
    }
  })();

  return getInfectionEpisode(chapterId)!;
}

export function updateInfectionEpisode(
  episodeId: string,
  patch: Partial<Pick<LifeEvent, "label" | "start_date" | "end_date" | "notes" | "parent_id">>
): InfectionEpisode | null {
  const db = getDb();
  const allowed = ["label", "start_date", "end_date", "notes", "parent_id"] as const;
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const key of allowed) {
    if (key in patch) {
      fields.push(`${key} = ?`);
      const v = (patch as Record<string, unknown>)[key];
      values.push(key === "start_date" || key === "end_date" ? (v || null) : (v ?? null));
    }
  }
  // Keep status in step with the end_date so the infections API and the
  // Health Chapters drawer never disagree about whether an episode is over.
  if ("end_date" in patch) {
    fields.push("status = ?");
    values.push(patch.end_date ? "resolved" : "active");
  }
  if (fields.length > 0) {
    values.push(episodeId);
    db.prepare(`UPDATE health_chapters SET ${fields.join(", ")} WHERE id = ? AND domain = 'infection'`).run(...values);
  }
  return getInfectionEpisode(episodeId);
}

export function deleteInfectionEpisode(episodeId: string): void {
  // The chapter IS the episode: microbiology_cultures cascade via the chapter FK,
  // sensitivity_results via the culture FK, entity_links via the chapter trigger.
  // (Pre-C5 this deleted only the life_event and orphaned the mirror chapter.)
  getDb().prepare("DELETE FROM health_chapters WHERE id = ? AND domain = 'infection'").run(episodeId);
}
