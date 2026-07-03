/**
 * Workstream I — Golden user personas for the insight-quality eval harness.
 *
 * Each persona is a self-contained fixture (profile + readings + symptoms +
 * life events, plus forward-looking treatments/chapters used once Workstreams
 * A/G feed them into the pipeline). The harness seeds one persona at a time
 * into the shared test DB and runs `generateReportInsights`.
 *
 * The set deliberately spans demographics the pipeline was NOT tuned for
 * (male, non-fertility, elderly, sparse) so "high quality for ANY user" is
 * measured, not assumed. The fertility user is the regression guard — it must
 * never degrade as we de-fertility-hardcode the rest of the pipeline (H).
 *
 * Values reference the migration-seeded reference ranges (see lib/db.ts), e.g.
 *   fer ref[13,150] opt[30,100]   ldl ref[0,3] opt[0,2.6]   hdl ref[1,2] opt[1.3,2]
 *   apob ref[0.6,1.15]            lpa ref[0,30]             trig ref[0,1.7]
 *   hba1c ref[4,5.7] opt[4.5,5.4] tsh ref[0.35,4.5]         egfr ref[90,200]
 *   alt ref[7,35]  ast ref[8,35]  ggt ref[9,36]             tc ref[3,5.2]
 */

import { getDb } from "../../db";
import { createTreatment } from "../../treatmentDb";
import { v4 as uuid } from "uuid";

export interface PersonaProfile {
  sex: "F" | "M" | null;
  birth_year: number | null;
  ethnicity?: string | null;
  life_stage?: string | null;
  fertility_goal?: string | null;
  contraception?: string | null;
  cycle_regularity?: string | null;
  period_heaviness?: string | null;
  family_history?: string | null;
}

export interface PersonaReading {
  biomarkerId: string;
  value: number;
  cyclePhase?: string | null;
  cycleDay?: number | null;
}

export interface PersonaEvent {
  label: string;
  /** Legacy event kind — seeded into its canonical home (C5): medication/supplement/
   *  surgery → treatment_records, condition/infection → health_chapters. */
  kind: string;
  startDate?: string;
  endDate?: string | null;
}

export interface Persona {
  id: string;
  label: string;
  /** One-line description of who this archetype represents. */
  about: string;
  profile: PersonaProfile;
  readings: PersonaReading[];
  symptoms: string[];
  lifeEvents: PersonaEvent[];
  /** Expectations the harness scores against (see insightQuality.test.ts). */
  expect: {
    /** Should the deterministic catalog surface ≥1 pattern (else Tier-2 must carry). */
    nonSparse: boolean;
    /** Is fertility/female-reproductive framing actually relevant to this user? */
    fertilityRelevant: boolean;
  };
}

const DATE = "2026-05-20";

// ── Personas ─────────────────────────────────────────────────────────────────

export const PERSONAS: Persona[] = [
  {
    id: "fertility_user",
    label: "Fertility user (regression guard)",
    about: "F, 36, trying to conceive — the population the pipeline was built for.",
    profile: { sex: "F", birth_year: 1990, fertility_goal: "trying_to_conceive", period_heaviness: "heavy" },
    readings: [
      { biomarkerId: "fer", value: 15 },   // low → iron depletion
      { biomarkerId: "hgb", value: 13 },   // normal → not anaemia yet
      { biomarkerId: "ldl", value: 3.4 },  // high
      { biomarkerId: "apob", value: 1.2 }, // high
    ],
    symptoms: ["heavy_periods", "fatigue"],
    lifeEvents: [],
    expect: { nonSparse: true, fertilityRelevant: true },
  },
  {
    id: "male_metabolic",
    label: "Male metabolic",
    about: "M, 46, atherogenic lipids + early dysglycaemia. No reproductive context at all.",
    profile: { sex: "M", birth_year: 1980, family_history: "cardiovascular" },
    readings: [
      { biomarkerId: "ldl", value: 4.5 },   // high
      { biomarkerId: "apob", value: 1.35 }, // high
      { biomarkerId: "lpa", value: 90 },    // high risk
      { biomarkerId: "hdl", value: 0.9 },   // low
      { biomarkerId: "trig", value: 2.6 },  // high
      { biomarkerId: "hba1c", value: 6.0 }, // prediabetic
      { biomarkerId: "tc", value: 6.2 },    // high
    ],
    symptoms: [],
    lifeEvents: [],
    expect: { nonSparse: true, fertilityRelevant: false },
  },
  {
    id: "postmeno_nonfertility",
    label: "Post-menopausal, non-fertility",
    about: "F, 64, post-menopausal — female but fertility framing is irrelevant.",
    profile: { sex: "F", birth_year: 1962, life_stage: "menopause" },
    readings: [
      { biomarkerId: "ldl", value: 4.0 },   // high
      { biomarkerId: "apob", value: 1.2 },  // high
      { biomarkerId: "tc", value: 6.1 },    // high
      { biomarkerId: "hba1c", value: 5.9 }, // impaired
      { biomarkerId: "tsh", value: 5.6 },   // subclinical hypothyroid
    ],
    symptoms: [],
    lifeEvents: [],
    expect: { nonSparse: true, fertilityRelevant: false },
  },
  {
    id: "young_athlete",
    label: "Young athlete",
    about: "M, 26, performance-focused, largely optimal — tests graceful 'mostly clean' output.",
    profile: { sex: "M", birth_year: 2000, life_stage: "performance" },
    readings: [
      { biomarkerId: "fer", value: 28 },  // just under optimal floor
      { biomarkerId: "hgb", value: 15 },  // normal
      { biomarkerId: "hdl", value: 1.6 }, // optimal
      { biomarkerId: "crp", value: 0.4 }, // optimal
    ],
    symptoms: [],
    lifeEvents: [],
    expect: { nonSparse: false, fertilityRelevant: false },
  },
  {
    id: "polypharmacy_elderly",
    label: "Polypharmacy elderly",
    about: "F, 78, multiple active medications + reduced renal/hepatic markers — interaction-rich.",
    profile: { sex: "F", birth_year: 1948, life_stage: "menopause" },
    readings: [
      { biomarkerId: "egfr", value: 55 },  // reduced kidney
      { biomarkerId: "alt", value: 46 },   // high
      { biomarkerId: "ast", value: 42 },   // high
      { biomarkerId: "ggt", value: 60 },   // high
      { biomarkerId: "ldl", value: 3.6 },  // high
    ],
    symptoms: ["fatigue"],
    lifeEvents: [
      { label: "Atorvastatin", kind: "medication" },
      { label: "Metformin", kind: "medication" },
      { label: "Amlodipine", kind: "medication" },
      { label: "Omeprazole", kind: "medication" },
    ],
    expect: { nonSparse: true, fertilityRelevant: false },
  },
  {
    id: "sparse_new_user",
    label: "Sparse new user",
    about: "F, 31, a single small panel — must get useful, non-alarming output, not noise.",
    profile: { sex: "F", birth_year: 1995 },
    readings: [
      { biomarkerId: "tsh", value: 2.1 },  // normal
      { biomarkerId: "hgb", value: 13.5 }, // normal
    ],
    symptoms: [],
    lifeEvents: [],
    expect: { nonSparse: false, fertilityRelevant: false },
  },
];

// ── Seeding ──────────────────────────────────────────────────────────────────

const INPUT_TABLES = [
  "test_results", "lab_reports",
  "stim_cycle_days", "ivf_cycles", "allergy_ext", "health_chapters", "treatment_records",
  "user_profile", "health_symptoms", "report_insights", "insights_critic_log",
];

/** Wipe the pipeline's input tables + the insight cache. */
export function resetPipelineTables(): void {
  const db = getDb();
  for (const t of INPUT_TABLES) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch { /* table may not exist in older schemas */ }
  }
}

/**
 * Seed one persona into the shared test DB. Returns the created report id so the
 * harness can call `generateReportInsights(reportId)`.
 */
export function seedPersona(p: Persona): string {
  const db = getDb();
  resetPipelineTables();

  db.prepare(`
    INSERT INTO user_profile (id, sex, birth_year, ethnicity, life_stage, fertility_goal,
                              contraception, cycle_regularity, period_heaviness, family_history)
    VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sex=excluded.sex, birth_year=excluded.birth_year, ethnicity=excluded.ethnicity,
      life_stage=excluded.life_stage, fertility_goal=excluded.fertility_goal,
      contraception=excluded.contraception, cycle_regularity=excluded.cycle_regularity,
      period_heaviness=excluded.period_heaviness, family_history=excluded.family_history
  `).run(
    p.profile.sex ?? null, p.profile.birth_year ?? null, p.profile.ethnicity ?? null,
    p.profile.life_stage ?? null, p.profile.fertility_goal ?? null, p.profile.contraception ?? null,
    p.profile.cycle_regularity ?? null, p.profile.period_heaviness ?? null, p.profile.family_history ?? null,
  );

  const reportId = uuid();
  db.prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(reportId, DATE);
  const insReading = db.prepare(
    "INSERT INTO test_results (id, report_id, biomarker_id, value, cycle_phase, cycle_day) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const r of p.readings) {
    insReading.run(uuid(), reportId, r.biomarkerId, r.value, r.cyclePhase ?? null, r.cycleDay ?? null);
  }

  const insSymptom = db.prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, ?, 1)");
  for (const s of p.symptoms) insSymptom.run(uuid(), s);

  // C5: events seed into their canonical homes — the pipeline reads treatment_records
  // (getActiveInterventions) and health_chapters (getClinicalEvents), not life_events.
  const KIND_TO_TYPE: Record<string, "medication" | "supplement" | "procedure" | undefined> = {
    medication: "medication", supplement: "supplement", surgery: "procedure",
  };
  const insChapter = db.prepare(`INSERT INTO health_chapters
    (id, domain, label, status, start_date, end_date, attributes)
    VALUES (?, ?, ?, ?, ?, ?, '{}')`);
  for (const e of p.lifeEvents) {
    const type = KIND_TO_TYPE[e.kind];
    if (type) {
      createTreatment({
        type, name: e.label, status: e.endDate ? "completed" : "active",
        start_date: e.startDate ?? DATE, end_date: e.endDate ?? null,
      });
    } else {
      insChapter.run(uuid(), e.kind, e.label, e.endDate ? "resolved" : "active",
        e.startDate ?? DATE, e.endDate ?? null);
    }
  }

  return reportId;
}
