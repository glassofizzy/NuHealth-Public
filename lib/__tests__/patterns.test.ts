/**
 * Clinical Pattern Map — detector library. Wipes input tables before each test
 * and builds explicit fixtures. Relies on the migration-seeded reference ranges.
 * C5: events seed into their canonical homes (treatment_records / health_chapters).
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { createTreatment } from "../treatmentDb";
import { buildClinicalContext, detectPatterns, detectGuardrails } from "../patterns";

const DATE = "2026-05-20";

function addReading(bioId: string, value: number, opts: { cyclePhase?: string; cycleDay?: number; date?: string } = {}) {
  const reportId = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(reportId, opts.date ?? DATE);
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value, cycle_phase, cycle_day) VALUES (?, ?, ?, ?, ?, ?)")
    .run(uuid(), reportId, bioId, value, opts.cyclePhase ?? null, opts.cycleDay ?? null);
}
function addSymptom(key: string) {
  getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, ?, 1)").run(uuid(), key);
}
function addEvent(label: string, kind: string, startDate: string, endDate: string | null = null) {
  // C5: seeds the canonical home — med/supp/surgery → treatment_records (flows via
  // ctx.treatments), other kinds → health_chapters (flows via getClinicalEvents).
  if (kind === "medication" || kind === "supplement" || kind === "surgery") {
    createTreatment({
      type: kind === "surgery" ? "procedure" : kind, name: label,
      status: endDate ? "completed" : "active", start_date: startDate, end_date: endDate,
    });
  } else {
    getDb().prepare("INSERT INTO health_chapters (id, domain, label, status, start_date, end_date, attributes) VALUES (?, ?, ?, ?, ?, ?, '{}')")
      .run(uuid(), kind, label, endDate ? "resolved" : "active", startDate, endDate);
  }
}
function setProfile(p: Partial<{ sex: string; birth_year: number; contraception: string; cycle_regularity: string; period_heaviness: string; life_stage: string; family_history: string }>) {
  getDb().prepare(`
    INSERT INTO user_profile (id, sex, birth_year, contraception, cycle_regularity, period_heaviness, life_stage, family_history)
    VALUES ('default', ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sex=excluded.sex, birth_year=excluded.birth_year, contraception=excluded.contraception,
      cycle_regularity=excluded.cycle_regularity, period_heaviness=excluded.period_heaviness,
      life_stage=excluded.life_stage, family_history=excluded.family_history
  `).run(p.sex ?? null, p.birth_year ?? null, p.contraception ?? null, p.cycle_regularity ?? null,
        p.period_heaviness ?? null, p.life_stage ?? null, p.family_history ?? null);
}

beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM test_results").run();
  db.prepare("DELETE FROM lab_reports").run();
  db.prepare("DELETE FROM stim_cycle_days").run();
  db.prepare("DELETE FROM ivf_cycles").run();
  db.prepare("DELETE FROM health_chapters").run();
  db.prepare("DELETE FROM treatment_records").run();
  db.prepare("DELETE FROM user_profile").run();
  db.prepare("DELETE FROM health_symptoms").run();
});

const find = (cands: ReturnType<typeof detectPatterns>, id: string) => cands.find(c => c.id === id);
const joined = (xs: string[]) => xs.join(" ").toLowerCase();

describe("patterns — iron depletion", () => {
  it("fires on low ferritin + heavy periods + normal haemoglobin, flags 'not anaemia yet'", () => {
    setProfile({ sex: "F", birth_year: 1990 });
    addReading("fer", 15);   // F range 13–150, but <30 → depletion signal
    addReading("hgb", 13);   // F range 12–16 → still in range
    addSymptom("heavy_periods");
    addSymptom("fatigue");

    const cands = detectPatterns(buildClinicalContext());
    const iron = find(cands, "iron_depletion");
    expect(iron).toBeDefined();
    expect(iron!.baseStrength).toBe("strong");
    expect(joined(iron!.cautions)).toContain("anaemia");
    expect(iron!.biomarkerIds).toContain("fer");
  });
});

describe("patterns — insulin resistance", () => {
  it("fires on ≥2 metabolic signals and notes glucose can look normal", () => {
    addReading("trig", 2.5);  // ref 0–1.7 → high
    addReading("hdl", 1.0);   // ref 1.2–2.5 → low
    addReading("glu", 5.0);   // ref 3.9–6.0 → in range

    const cands = detectPatterns(buildClinicalContext());
    const ir = find(cands, "insulin_resistance");
    expect(ir).toBeDefined();
    expect(ir!.biomarkerIds).toEqual(expect.arrayContaining(["trig", "hdl"]));
  });
});

describe("patterns — ovarian reserve (timing gate)", () => {
  it("strong on a clean day 2–5 draw with low AMH + high FSH", () => {
    setProfile({ sex: "F", birth_year: 1992 }); // age ~34 → AMH bracket 31–35 (1.0–5.0)
    addReading("amh", 0.5);                                   // low for age
    addReading("fsh", 15, { cyclePhase: "Follicular", cycleDay: 3 }); // ref 3.0–8.1 → high

    const cands = detectPatterns(buildClinicalContext());
    const ovr = find(cands, "ovarian_reserve");
    expect(ovr).toBeDefined();
    expect(ovr!.baseStrength).toBe("strong");
  });

  it("downgrades + cautions when FSH is drawn off day 2–5", () => {
    setProfile({ sex: "F", birth_year: 1992 });
    addReading("fsh", 15, { cyclePhase: "Follicular" }); // no cycleDay → off-timing

    const ctx = buildClinicalContext();
    const ovr = find(detectPatterns(ctx), "ovarian_reserve");
    expect(ovr).toBeDefined();
    expect(ovr!.baseStrength).toBe("weak");
    expect(joined(ovr!.cautions)).toContain("day 2");

    const guards = detectGuardrails(ctx);
    expect(guards.some(g => g.biomarkerId === "fsh")).toBe(true);
  });
});

describe("patterns — atherogenic lipid burden", () => {
  it("fires strong on high ApoB + high Lp(a), lists both as biomarkers", () => {
    addReading("apob", 1.5);  // ref 0.6–1.15 → high
    addReading("lpa", 90);    // ref 0–30 → high
    addReading("ldl", 4.2);   // ref 0–3.37 → high

    const cands = detectPatterns(buildClinicalContext());
    const p = find(cands, "atherogenic_lipid_burden");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(p!.biomarkerIds).toContain("apob");
    expect(p!.biomarkerIds).toContain("lpa");
    expect(joined(p!.cautions)).toContain("apob");
  });

  it("does not fire without any elevated lipid marker", () => {
    addReading("ldl", 2.5);   // in range
    addReading("hdl", 1.8);   // in range
    const cands = detectPatterns(buildClinicalContext());
    expect(find(cands, "atherogenic_lipid_burden")).toBeUndefined();
  });
});

describe("patterns — inherited lipid risk", () => {
  it("fires on high Lp(a) alone (moderate)", () => {
    addReading("lpa", 120);   // ref 0–30 → clearly high
    const p = find(detectPatterns(buildClinicalContext()), "inherited_lipid_risk");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(joined(p!.cautions)).toContain("genetically set");
  });

  it("fires strong on high Lp(a) + family history", () => {
    addReading("lpa", 90);
    setProfile({ family_history: "Father had premature cardiovascular disease at 45" });
    const p = find(detectPatterns(buildClinicalContext()), "inherited_lipid_risk");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });
});

describe("patterns — triglyceride metabolic pattern", () => {
  it("fires on high TG + low HDL (moderate)", () => {
    addReading("trig", 2.5);  // ref 0–1.7 → high
    addReading("hdl", 1.0);   // ref 1.2–2.5 → low
    const p = find(detectPatterns(buildClinicalContext()), "triglyceride_metabolic_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
  });

  it("does not fire without elevated TG", () => {
    addReading("trig", 1.2);
    addReading("hdl", 1.0);
    expect(find(detectPatterns(buildClinicalContext()), "triglyceride_metabolic_pattern")).toBeUndefined();
  });
});

describe("patterns — blood pressure vascular load", () => {
  it("fires on elevated SBP (moderate without organ signals)", () => {
    addReading("sbp", 145);   // ≥130 → elevated
    const p = find(detectPatterns(buildClinicalContext()), "blood_pressure_vascular_load");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(p!.biomarkerIds).toContain("sbp");
  });

  it("upgrades to strong when eGFR is also low", () => {
    addReading("sbp", 145);
    addReading("egfr", 52);   // ref 60–120 → low
    const p = find(detectPatterns(buildClinicalContext()), "blood_pressure_vascular_load");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });
});

describe("patterns — prediabetes glycemic drift", () => {
  it("fires on borderline HbA1c + borderline glucose (moderate)", () => {
    addReading("hba1c", 5.9); // ≥5.7 → borderline
    addReading("glu", 5.8);   // ≥5.6 → borderline; two signals → moderate
    const p = find(detectPatterns(buildClinicalContext()), "prediabetes_glycemic_drift");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(p!.biomarkerIds).toContain("hba1c");
  });
});

describe("patterns — hyperinsulinemia pattern", () => {
  it("fires on high insulin with normal HbA1c (moderate)", () => {
    addReading("ins", 22);    // elevated
    addReading("hba1c", 5.4); // normal — key clinical insight
    const p = find(detectPatterns(buildClinicalContext()), "hyperinsulinemia_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(joined(p!.cautions)).toContain("hba1c");
  });
});

describe("patterns — metabolic syndrome cluster", () => {
  it("fires (moderate) on 3 of 5 criteria", () => {
    addReading("bmi", 28);    // ≥25 → adiposity
    addReading("trig", 2.0);  // high
    addReading("hdl", 1.0);   // low
    // bp and glu not present → only 3 criteria
    const p = find(detectPatterns(buildClinicalContext()), "metabolic_syndrome_cluster");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
  });

  it("fires (strong) on 4 of 5 criteria", () => {
    addReading("bmi", 28);
    addReading("trig", 2.0);
    addReading("hdl", 1.0);
    addReading("sbp", 140);
    const p = find(detectPatterns(buildClinicalContext()), "metabolic_syndrome_cluster");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });

  it("does not fire on fewer than 3 criteria", () => {
    addReading("bmi", 28);
    addReading("trig", 2.0);
    expect(find(detectPatterns(buildClinicalContext()), "metabolic_syndrome_cluster")).toBeUndefined();
  });
});

describe("patterns — fatty liver risk pattern", () => {
  it("fires on high ALT + TG (moderate)", () => {
    addReading("alt", 75);    // elevated
    addReading("trig", 2.5);  // high
    const p = find(detectPatterns(buildClinicalContext()), "fatty_liver_risk_pattern");
    expect(p).toBeDefined();
    expect(p!.biomarkerIds).toContain("alt");
    expect(p!.missingEvidence.some(m => /ultrasound/i.test(m))).toBe(true);
  });
});

describe("patterns — liver injury pattern", () => {
  it("fires on elevated ALT + AST (strong)", () => {
    addReading("alt", 90);
    addReading("ast", 70);
    const p = find(detectPatterns(buildClinicalContext()), "liver_injury_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(p!.biomarkerIds).toContain("alt");
    expect(p!.biomarkerIds).toContain("ast");
  });

  it("includes GGT and bilirubin as active signals when elevated", () => {
    addReading("alt", 90);
    addReading("ggt", 85);
    addReading("bili", 35);
    const p = find(detectPatterns(buildClinicalContext()), "liver_injury_pattern");
    expect(p).toBeDefined();
    expect(p!.biomarkerIds).toContain("ggt");
    expect(p!.biomarkerIds).toContain("bili");
  });
});

describe("patterns — cholestatic biliary pattern", () => {
  it("fires on high ALP + GGT + bilirubin (strong)", () => {
    addReading("alp", 220);   // elevated
    addReading("ggt", 90);
    addReading("bili", 40);
    const p = find(detectPatterns(buildClinicalContext()), "cholestatic_biliary_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(p!.biomarkerIds).toContain("alp");
    expect(p!.biomarkerIds).toContain("ggt");
    expect(p!.biomarkerIds).toContain("bili");
  });

  it("does not fire on ALP alone without GGT or bilirubin elevated", () => {
    addReading("alp", 220);   // elevated, but no biliary co-signal
    addReading("ggt", 30);    // in range
    expect(find(detectPatterns(buildClinicalContext()), "cholestatic_biliary_pattern")).toBeUndefined();
  });
});

describe("patterns — liver medication safety", () => {
  it("fires on elevated ALT + active statin", () => {
    addReading("alt", 85);
    addEvent("Atorvastatin 20mg", "medication", "2026-01-01");
    const p = find(detectPatterns(buildClinicalContext()), "liver_medication_safety");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(joined(p!.matchedSignals)).toContain("atorvastatin");
  });

  it("does not fire when liver enzymes are normal even with statin", () => {
    addReading("alt", 28);    // normal
    addEvent("Atorvastatin 20mg", "medication", "2026-01-01");
    expect(find(detectPatterns(buildClinicalContext()), "liver_medication_safety")).toBeUndefined();
  });
});

describe("patterns — kidney filtration pattern", () => {
  it("fires strong on low eGFR", () => {
    addReading("egfr", 48);   // below 60 → low
    const p = find(detectPatterns(buildClinicalContext()), "kidney_filtration_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(p!.biomarkerIds).toContain("egfr");
    expect(p!.missingEvidence.some(m => /cystatin/i.test(m))).toBe(true);
  });
});

describe("patterns — kidney leakage pattern", () => {
  it("fires on elevated urine albumin (moderate)", () => {
    addReading("ualb", 45);   // elevated
    const p = find(detectPatterns(buildClinicalContext()), "kidney_leakage_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(joined(p!.cautions)).toContain("two separate occasions");
  });
});

describe("patterns — cardio renal risk", () => {
  it("fires when kidney + BP signals cluster", () => {
    addReading("egfr", 52);
    addReading("sbp", 148);
    const p = find(detectPatterns(buildClinicalContext()), "cardio_renal_risk");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
  });

  it("does not fire on kidney signal alone (no cardiometabolic co-signal)", () => {
    addReading("egfr", 52);
    expect(find(detectPatterns(buildClinicalContext()), "cardio_renal_risk")).toBeUndefined();
  });
});

describe("patterns — anaemia pattern", () => {
  it("fires strong on low Hb + low Hct", () => {
    setProfile({ sex: "F", birth_year: 1990 });
    addReading("hgb", 9.5);   // ref 12–16 → low
    addReading("hct", 0.28);  // ref 0.36–0.46 → low
    const p = find(detectPatterns(buildClinicalContext()), "anemia_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(p!.missingEvidence.some(m => /MCV/i.test(m))).toBe(true);
  });
});

describe("patterns — microcytic anaemia pattern", () => {
  it("fires strong on low MCV + low ferritin + low Hb", () => {
    setProfile({ sex: "F", birth_year: 1990 });
    addReading("mcv", 68);    // ref 80–100 → low
    addReading("fer", 8);     // low
    addReading("hgb", 10.5);
    const p = find(detectPatterns(buildClinicalContext()), "microcytic_anemia_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(joined(p!.cautions)).toContain("thalassaemia");
    expect(p!.missingEvidence.some(m => /haemoglobin electrophoresis/i.test(m))).toBe(true);
  });
});

describe("patterns — macrocytic anaemia pattern", () => {
  it("fires on high MCV + low B12 (moderate)", () => {
    addReading("mcv", 112);   // ref 80–100 → high
    addReading("vb12", 140);  // ref 180–900 → low
    const p = find(detectPatterns(buildClinicalContext()), "macrocytic_anemia_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(p!.biomarkerIds).toContain("vb12");
  });

  it("fires weak on high MCV alone", () => {
    addReading("mcv", 112);
    const p = find(detectPatterns(buildClinicalContext()), "macrocytic_anemia_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("weak");
  });
});

describe("patterns — white cell immune pattern", () => {
  it("fires strong on high WBC + neutrophilia", () => {
    addReading("wbc", 14.5);  // ref 4.5–11 → high
    addReading("neut", 10.5); // elevated neutrophils
    const p = find(detectPatterns(buildClinicalContext()), "white_cell_immune_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(p!.biomarkerIds).toContain("neut");
  });
});

describe("patterns — platelet inflammation signal", () => {
  it("fires strong on high platelets + high CRP", () => {
    addReading("plt", 520);   // ref 150–400 → high
    addReading("crp", 28);    // elevated
    const p = find(detectPatterns(buildClinicalContext()), "platelet_clotting_inflammation_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });
});

describe("patterns — acute inflammation vs chronic", () => {
  it("fires acute pattern on high CRP + neutrophilia", () => {
    addReading("crp", 45);
    addReading("wbc", 14);
    addReading("neut", 11);
    const cands = detectPatterns(buildClinicalContext());
    expect(find(cands, "acute_inflammation_or_infection")).toBeDefined();
  });

  it("fires chronic pattern strong on high CRP + 2 metabolic co-signals", () => {
    addReading("crp", 18);
    addReading("trig", 2.5);
    addReading("bmi", 29);    // trig + adiposity = 2 metabolic co-signals → strong
    const p = find(detectPatterns(buildClinicalContext()), "chronic_low_grade_inflammation");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });

  it("neither old inflammation_burden fires", () => {
    addReading("crp", 18);
    const cands = detectPatterns(buildClinicalContext());
    expect(find(cands, "inflammation_burden")).toBeUndefined();
  });
});

describe("patterns — allergy eosinophil pattern", () => {
  it("fires moderate on high eosinophils + allergy symptom", () => {
    addReading("eosi", 0.8);  // ref 0.05–0.5 → high
    addSymptom("allergy");
    const p = find(detectPatterns(buildClinicalContext()), "allergy_eosinophil_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
  });
});

describe("patterns — protein nutrition pattern", () => {
  it("fires strong on low albumin + high CRP (inflammation cause identified)", () => {
    addReading("alb", 28);    // ref 35–52 → low
    addReading("crp", 35);    // elevated → causal co-signal
    const p = find(detectPatterns(buildClinicalContext()), "protein_nutrition_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(joined(p!.cautions)).toContain("crp");
  });
});

describe("patterns — electrolyte hydration pattern", () => {
  it("fires strong on two abnormal electrolytes", () => {
    addReading("na", 152);    // ref 136–145 → high
    addReading("k", 2.9);     // ref 3.5–5.0 → low
    const p = find(detectPatterns(buildClinicalContext()), "electrolyte_hydration_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });
});

describe("patterns — uric acid metabolic pattern", () => {
  it("fires strong on high UA + metabolic cluster", () => {
    addReading("ua", 520);    // elevated (ref ~155–420 F / ~200–430 M)
    addReading("trig", 2.5);
    addReading("sbp", 140);
    const p = find(detectPatterns(buildClinicalContext()), "uric_acid_metabolic_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });
});

describe("patterns — magnesium mineral pattern", () => {
  it("fires weak on low serum Mg", () => {
    addReading("mg", 0.55);   // ref 0.7–1.0 → low
    const p = find(detectPatterns(buildClinicalContext()), "magnesium_mineral_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("weak");
    expect(joined(p!.cautions)).toContain("poor proxy");
  });
});

describe("patterns — subclinical hypothyroid pattern", () => {
  it("fires moderate on high TSH with normal FT4", () => {
    addReading("tsh", 6.2);   // ref 0.5–4.5 → high
    addReading("ft4", 15);    // ref 12–22 → in range
    const p = find(detectPatterns(buildClinicalContext()), "subclinical_hypothyroid_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("moderate");
    expect(joined(p!.cautions)).toContain("spontaneously resolves");
  });

  it("does not fire when FT4 is clearly low (thyroid_axis covers overt hypothyroidism)", () => {
    addReading("tsh", 8.0);
    addReading("ft4", 6.0);   // clearly below reference range → direction = "low"
    expect(find(detectPatterns(buildClinicalContext()), "subclinical_hypothyroid_pattern")).toBeUndefined();
  });
});

describe("patterns — hyperthyroid pattern", () => {
  it("fires strong on suppressed TSH + high FT4 + high FT3", () => {
    addReading("tsh", 0.05);  // ref 0.5–4.5 → low
    addReading("ft4", 30);    // ref 12–22 → high
    addReading("ft3", 9);     // ref 3.1–6.8 → high
    const p = find(detectPatterns(buildClinicalContext()), "hyperthyroid_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
    expect(joined(p!.cautions)).toContain("atrial fibrillation");
  });
});

describe("patterns — androgen excess pattern", () => {
  it("fires on high testosterone + low SHBG (strong)", () => {
    setProfile({ sex: "F", birth_year: 1992 });
    addReading("testo", 3.5); // elevated for female
    addReading("shbg", 15);   // ref 35–155 (F) → low
    const p = find(detectPatterns(buildClinicalContext()), "androgen_excess_pattern");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("strong");
  });
});

describe("patterns — tumour marker context guardrail", () => {
  it("fires on CA-125 presence with strong cautions", () => {
    addReading("ca125", 80);  // ref 0–35 → high (but detector fires regardless of direction)
    const p = find(detectPatterns(buildClinicalContext()), "tumor_marker_context_guardrail");
    expect(p).toBeDefined();
    expect(p!.baseStrength).toBe("weak");
    expect(p!.cautions.length).toBeGreaterThan(0);
    expect(joined(p!.cautions)).toContain("not a standalone cancer screen");
    expect(p!.biomarkerIds).toContain("ca125");
  });
});

describe("patterns — guardrails", () => {
  it("flags progesterone drawn outside the luteal phase", () => {
    addReading("prog", 1.0, { cyclePhase: "Follicular" });
    const guards = detectGuardrails(buildClinicalContext());
    expect(guards.some(g => g.biomarkerId === "prog" && /ovulation/i.test(g.note))).toBe(true);
  });

  it("flags high B12 while supplementing as expected", () => {
    addReading("vb12", 1500); // clearly high
    addEvent("Vitamin B12 1000mcg", "supplement", "2026-01-01");
    const guards = detectGuardrails(buildClinicalContext());
    expect(guards.some(g => g.biomarkerId === "vb12")).toBe(true);
  });
});

describe("patterns — empty", () => {
  it("returns no candidates when there is no data", () => {
    expect(detectPatterns(buildClinicalContext())).toEqual([]);
  });
});
