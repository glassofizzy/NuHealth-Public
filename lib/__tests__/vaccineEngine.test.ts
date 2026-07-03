import { describe, it, expect } from "vitest";
import {
  vaxStatus,
  vaxContraindications,
  vaxGuidance,
  deriveActiveConditions,
  monthsBetween,
  dosesFor,
  type Vaccine,
  type VaccineSchedule,
  type VaccineDose,
  type ConditionRule,
  type ActiveCondition,
  type LifeEventConditionInput,
  type ChapterConditionInput,
} from "../vaccineEngine";

// ── Fixtures ────────────────────────────────────────────────────────────────

const TODAY = new Date("2026-06-23");

function mkVaccine(overrides: Partial<Vaccine>): Vaccine {
  return {
    id: "test_vax",
    name: "Test Vaccine",
    abbr: "TV",
    type: "inactivated",
    diseases: JSON.stringify(["Test disease"]),
    about: null,
    formulation: null,
    side_effects: null,
    interactions: null,
    contraindications: null,
    flags_contraindicated: null,
    sort_order: 0,
    created_at: "2026-01-01",
    ...overrides,
  };
}

function mkSchedule(overrides: Partial<VaccineSchedule>): VaccineSchedule {
  return {
    id: "sched_test",
    vaccine_id: "test_vax",
    guideline_id: "sg",
    doses: null,
    booster_months: null,
    age_min: null,
    age_max: null,
    note: "Test note",
    ...overrides,
  };
}

function mkDose(overrides: Partial<VaccineDose>): VaccineDose {
  return {
    id: "dose_1",
    vaccine_id: "test_vax",
    dose_num: 1,
    date: "2026-01-01",
    brand: null,
    location: null,
    provider: null,
    lot_number: null,
    file_path: null,
    file_hash: null,
    effects: null,
    flagged: null,
    created_at: "2026-01-01",
    ...overrides,
  };
}

function mkConditionRule(overrides: Partial<ConditionRule>): ConditionRule {
  return {
    id: "rule_1",
    life_event_kind: null,
    label_pattern: "%test%",
    flags: JSON.stringify(["test-flag"]),
    description: "Test rule",
    ...overrides,
  };
}

function mkCondition(overrides: Partial<ActiveCondition>): ActiveCondition {
  return {
    id: "cond_1",
    kind: "condition",
    label: "Test condition",
    start_date: "2026-01-01",
    end_date: null,
    ...overrides,
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// monthsBetween
// ══════════════════════════════════════════════════════════════════════════════

describe("monthsBetween", () => {
  it("T-VE-01: same date → 0", () => {
    expect(monthsBetween("2026-06-23", new Date("2026-06-23"))).toBeCloseTo(0, 1);
  });

  it("T-VE-02: 12 months apart → approx 12", () => {
    const result = monthsBetween("2025-06-23", new Date("2026-06-23"));
    expect(result).toBeGreaterThan(11.5);
    expect(result).toBeLessThan(12.5);
  });

  it("T-VE-03: 1 month apart → approx 1", () => {
    expect(monthsBetween("2026-05-23", new Date("2026-06-23"))).toBeCloseTo(1, 0);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// dosesFor
// ══════════════════════════════════════════════════════════════════════════════

describe("dosesFor", () => {
  const allDoses: VaccineDose[] = [
    mkDose({ id: "d1", vaccine_id: "flu",  date: "2024-11-01" }),
    mkDose({ id: "d2", vaccine_id: "hepb", date: "2022-01-01" }),
    mkDose({ id: "d3", vaccine_id: "flu",  date: "2025-11-01" }),
  ];

  it("T-VE-04: returns only doses for requested vaccineId", () => {
    const result = dosesFor("flu", allDoses);
    expect(result).toHaveLength(2);
    expect(result.every(d => d.vaccine_id === "flu")).toBe(true);
  });

  it("T-VE-05: returned doses are sorted oldest-first", () => {
    const result = dosesFor("flu", allDoses);
    expect(result[0].date).toBe("2024-11-01");
    expect(result[1].date).toBe("2025-11-01");
  });

  it("T-VE-06: returns empty array for unknown vaccineId", () => {
    expect(dosesFor("unk", allDoses)).toHaveLength(0);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// vaxStatus — annual booster
// ══════════════════════════════════════════════════════════════════════════════

describe("vaxStatus — recurring booster (annual)", () => {
  const flu = mkVaccine({ id: "flu", name: "Influenza", type: "inactivated" });
  const sched = mkSchedule({ booster_months: 12 });

  it("T-VE-10: no doses → overdue", () => {
    const result = vaxStatus(flu, sched, [], TODAY, 34);
    expect(result.state).toBe("overdue");
    expect(result.given).toBe(0);
  });

  it("T-VE-11: dose 7 months ago → complete (up to date)", () => {
    const doses = [mkDose({ date: "2025-11-01" })];
    const result = vaxStatus(flu, sched, doses, TODAY, 34);
    expect(result.state).toBe("complete");
  });

  it("T-VE-12: dose 11 months ago (>85% of 12mo window) → due soon", () => {
    // 11/12 = 91.7% > 85%
    const date = new Date(TODAY);
    date.setMonth(date.getMonth() - 11);
    const doses = [mkDose({ date: date.toISOString().slice(0, 10) })];
    const result = vaxStatus(flu, sched, doses, TODAY, 34);
    expect(result.state).toBe("due");
    expect(result.label).toMatch(/soon/i);
  });

  it("T-VE-13: dose 14 months ago → overdue with months detail", () => {
    const doses = [mkDose({ date: "2025-04-01" })];
    const result = vaxStatus(flu, sched, doses, TODAY, 34);
    expect(result.state).toBe("overdue");
    expect(result.detail).toMatch(/mo ago/);
  });

  it("T-VE-14: nextDue populated when dose present", () => {
    const doses = [mkDose({ date: "2025-11-01" })];
    const result = vaxStatus(flu, sched, doses, TODAY, 34);
    expect(result.nextDue).toBeTruthy();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// vaxStatus — finite series (Hep B, 3 doses)
// ══════════════════════════════════════════════════════════════════════════════

describe("vaxStatus — finite series", () => {
  const hepb = mkVaccine({ id: "hepb", name: "Hepatitis B", type: "subunit" });
  const sched = mkSchedule({ doses: 3, booster_months: null });

  it("T-VE-20: 0 doses → due, not started", () => {
    const result = vaxStatus(hepb, sched, [], TODAY, 34);
    expect(result.state).toBe("due");
    expect(result.given).toBe(0);
    expect(result.required).toBe(3);
  });

  it("T-VE-21: 2 of 3 doses → due, series incomplete", () => {
    const doses = [
      mkDose({ dose_num: 1, date: "2024-01-01" }),
      mkDose({ dose_num: 2, date: "2024-02-01" }),
    ];
    const result = vaxStatus(hepb, sched, doses, TODAY, 34);
    expect(result.state).toBe("due");
    expect(result.given).toBe(2);
    expect(result.label).toMatch(/incomplete/i);
  });

  it("T-VE-22: 3 of 3 doses → complete", () => {
    const doses = [
      mkDose({ dose_num: 1, date: "2008-03-01" }),
      mkDose({ dose_num: 2, date: "2008-04-01" }),
      mkDose({ dose_num: 3, date: "2008-09-01" }),
    ];
    const result = vaxStatus(hepb, sched, doses, TODAY, 34);
    expect(result.state).toBe("complete");
    expect(result.given).toBe(3);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// vaxStatus — age gating
// ══════════════════════════════════════════════════════════════════════════════

describe("vaxStatus — age gating", () => {
  const pcv = mkVaccine({ id: "pcv", name: "Pneumococcal", type: "subunit" });
  const schedAge65 = mkSchedule({ doses: 1, age_min: 65, booster_months: null });

  it("T-VE-30: user age 34 with ageMin 65 → na", () => {
    const result = vaxStatus(pcv, schedAge65, [], TODAY, 34);
    expect(result.state).toBe("na");
    expect(result.label).toMatch(/65/);
  });

  it("T-VE-31: user age 66 with ageMin 65 → due (eligible)", () => {
    const result = vaxStatus(pcv, schedAge65, [], TODAY, 66);
    expect(result.state).toBe("due");
  });

  it("T-VE-32: user age 66 with ageMin 65 and 1 dose → complete", () => {
    const doses = [mkDose({ date: "2023-01-01" })];
    const result = vaxStatus(pcv, schedAge65, doses, TODAY, 66);
    expect(result.state).toBe("complete");
  });

  it("T-VE-33: ageMax exceeded with 0 doses → na", () => {
    const hpv = mkVaccine({ id: "hpv", name: "HPV", type: "subunit" });
    const schedAgeMax = mkSchedule({ doses: 3, age_max: 45, booster_months: null });
    const result = vaxStatus(hpv, schedAgeMax, [], TODAY, 50);
    expect(result.state).toBe("na");
  });

  it("T-VE-34: ageMax exceeded BUT doses present → show complete (not na)", () => {
    const hpv = mkVaccine({ id: "hpv", name: "HPV", type: "subunit" });
    const schedAgeMax = mkSchedule({ doses: 3, age_max: 45, booster_months: null });
    const doses = [
      mkDose({ dose_num: 1, date: "2012-02-14" }),
      mkDose({ dose_num: 2, date: "2012-04-18" }),
      mkDose({ dose_num: 3, date: "2012-08-22" }),
    ];
    const result = vaxStatus(hpv, schedAgeMax, doses, TODAY, 50);
    expect(result.state).toBe("complete");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// vaxStatus — biomarker titer override (User Story 6)
// ══════════════════════════════════════════════════════════════════════════════

describe("vaxStatus — biomarker serology override", () => {
  const hepb = mkVaccine({ id: "hepb", name: "Hepatitis B", type: "subunit" });
  const sched = mkSchedule({ doses: 3, booster_months: null });
  const completeDoses = [
    mkDose({ vaccine_id: "hepb", dose_num: 1, date: "2008-03-01" }),
    mkDose({ vaccine_id: "hepb", dose_num: 2, date: "2008-04-01" }),
    mkDose({ vaccine_id: "hepb", dose_num: 3, date: "2008-09-01" }), // lastDate
  ];
  const POST = "2020-01-01"; // after last dose → current evidence
  const PRE = "2007-01-01";  // before last dose → stale

  // Build a status-based evidence item (matches BiomarkerEvidenceItem).
  type Ev = import("../vaccineEngine").BiomarkerEvidenceItem;
  const ev = (p: Partial<Ev> & Pick<Ev, "status">): Ev => ({
    value: null, qualitativeResult: null, resultDate: POST,
    biomarkerName: "Hepatitis B Surface Antibody", unit: "mIU/mL", ...p,
  });

  it("T-VE-40: optimal anti-HBs (post-dose) → antibodyDetected, complete, Immune", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, { hbsab: ev({ status: "optimal", value: 50 }) });
    expect(result.state).toBe("complete");
    expect(result.label).toBe("Immune");
    expect(result.antibodyDetected).toBe(true);
    expect(result.titerLow).toBeFalsy();
  });

  it("T-VE-41: atrisk anti-HBs (post-dose) → titerLow, due, Consider booster", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, { hbsab: ev({ status: "atrisk", value: 5 }) });
    expect(result.state).toBe("due");
    expect(result.label).toBe("Consider booster");
    expect(result.titerLow).toBe(true);
    expect(result.antibodyDetected).toBeFalsy();
  });

  it("T-VE-42: no biomarkerEvidence → standard dose logic applies", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34);
    expect(result.state).toBe("complete");
    expect(result.titerLow).toBeUndefined();
  });

  it("T-VE-43: borderline/equivocal (post-dose) → Consider booster, names marker, NOT immune", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, {
      rubella: ev({ status: "borderline", value: 8.9, biomarkerName: "Rubella IgG", unit: "IU/mL" }),
    });
    expect(result.state).toBe("due");
    expect(result.label).toBe("Consider booster");
    expect(result.titerLow).toBe(true);
    expect(result.antibodyDetected).toBeFalsy();
    expect(result.serologyMarker).toBe("Rubella IgG");
    expect(result.detail).toContain("Rubella IgG");
    expect(result.detail).toContain("equivocal");
    expect(result.detail).toContain("8.9");
  });

  it("T-VE-44: qualitative Reactive → antibodyDetected, Immune", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, {
      vzv_igg: ev({ status: null, qualitativeResult: "Reactive" }),
    });
    expect(result.antibodyDetected).toBe(true);
    expect(result.label).toBe("Immune");
  });

  it("T-VE-45: qualitative Non Reactive → titerLow, Consider booster", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, {
      vzv_igg: ev({ status: null, qualitativeResult: "Non Reactive" }),
    });
    expect(result.titerLow).toBe(true);
    expect(result.antibodyDetected).toBeFalsy();
  });

  it("T-VE-46: equivocal result dated BEFORE last dose → stale, ignored, falls back to Complete", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, {
      rubella: ev({ status: "borderline", value: 8.9, resultDate: PRE, biomarkerName: "Rubella IgG" }),
    });
    expect(result.state).toBe("complete");
    expect(result.label).toBe("Complete");
    expect(result.titerLow).toBeFalsy();
  });

  it("T-VE-47: multi-marker — one immune + one equivocal (both post-dose) → attention wins", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, {
      measles: ev({ status: "optimal", value: 30, biomarkerName: "Measles IgG" }),
      rubella: ev({ status: "borderline", value: 8.9, biomarkerName: "Rubella IgG", unit: "IU/mL" }),
    });
    expect(result.label).toBe("Consider booster");
    expect(result.titerLow).toBe(true);
    expect(result.antibodyDetected).toBeFalsy();
    expect(result.serologyMarker).toBe("Rubella IgG");
  });

  it("T-VE-48: multi-marker — low outranks equivocal in the surfaced detail", () => {
    const result = vaxStatus(hepb, sched, completeDoses, TODAY, 34, {
      rubella: ev({ status: "borderline", value: 8.9, biomarkerName: "Rubella IgG" }),
      mumps: ev({ status: "atrisk", value: 2, biomarkerName: "Mumps IgG" }),
    });
    expect(result.label).toBe("Consider booster");
    expect(result.serologyMarker).toBe("Mumps IgG");
    expect(result.detail).toContain("below protective level");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// vaxContraindications — data-driven engine
// ══════════════════════════════════════════════════════════════════════════════

describe("vaxContraindications — data-driven engine", () => {
  const fluVax = mkVaccine({ id: "flu", name: "Influenza", type: "inactivated", flags_contraindicated: null });
  const mmrVax = mkVaccine({ id: "mmr", name: "MMR", type: "live", flags_contraindicated: JSON.stringify(["no-live"]) });
  const varVax = mkVaccine({ id: "var", name: "Varicella", type: "live", flags_contraindicated: JSON.stringify(["no-live"]) });

  const pregRule = mkConditionRule({
    id: "preg_rule",
    life_event_kind: "fertility",
    label_pattern: "%preg%",
    flags: JSON.stringify(["no-live"]),
    description: "Pregnancy: live vaccines contraindicated",
  });

  const pregCondition = mkCondition({
    id: "preg_1",
    kind: "fertility",
    label: "Pregnancy (2nd trimester)",
  });

  const fluSchedule = mkSchedule({ vaccine_id: "flu", booster_months: 12 });
  const mmrSchedule = mkSchedule({ vaccine_id: "mmr", doses: 2, booster_months: null });

  it("T-VE-50: no active conditions → no contraindications", () => {
    const result = vaxContraindications(
      [fluVax, mmrVax], [fluSchedule, mmrSchedule], [], [], [pregRule], TODAY, 34
    );
    expect(result).toHaveLength(0);
  });

  it("T-VE-51: pregnancy rule matches pregnancy condition → MMR gets block flag", () => {
    const result = vaxContraindications(
      [mmrVax], [mmrSchedule], [],
      [pregCondition], [pregRule], TODAY, 34
    );
    expect(result.length).toBeGreaterThan(0);
    const mmrFlag = result.find(f => f.vaccine.id === "mmr");
    expect(mmrFlag).toBeDefined();
    expect(mmrFlag?.severity).toBe("block");
  });

  it("T-VE-52: inactivated vaccine (flu) does NOT get blocked by no-live rule", () => {
    const result = vaxContraindications(
      [fluVax], [fluSchedule], [],
      [pregCondition], [pregRule], TODAY, 34
    );
    const fluFlag = result.find(f => f.vaccine.id === "flu");
    expect(fluFlag).toBeUndefined();
  });

  it("T-VE-53: condition with mismatched kind is ignored even if label matches pattern", () => {
    // Label 'pregnancy' matches '%preg%' but the rule requires kind='fertility'; condition has kind='condition'
    const mismatchedCondition = mkCondition({
      id: "mismatch_1",
      kind: "condition",
      label: "Current pregnancy",
    });
    const result = vaxContraindications(
      [mmrVax], [mmrSchedule], [],
      [mismatchedCondition], [pregRule], TODAY, 34
    );
    expect(result.find(f => f.vaccine.id === "mmr")).toBeUndefined();
  });

  it("T-VE-54: egg-allergy rule applies only to egg-sensitive vaccines", () => {
    const eggRule = mkConditionRule({
      id: "egg_rule",
      life_event_kind: "condition",
      label_pattern: "%egg allergy%",
      flags: JSON.stringify(["egg"]),
      description: "Egg allergy: avoid egg-derived vaccines",
    });
    const eggCondition = mkCondition({ id: "egg_1", kind: "condition", label: "Severe egg allergy" });
    const eggSensitiveVax = mkVaccine({
      id: "flu_egg",
      name: "Influenza (egg-derived)",
      type: "inactivated",
      flags_contraindicated: JSON.stringify(["egg"]),
    });
    const eggSafeVax = mkVaccine({ id: "flu_safe", name: "Influenza (egg-free)", type: "inactivated", flags_contraindicated: null });

    const result = vaxContraindications(
      [eggSensitiveVax, eggSafeVax],
      [mkSchedule({ vaccine_id: "flu_egg", booster_months: 12 }), mkSchedule({ vaccine_id: "flu_safe", booster_months: 12 })],
      [],
      [eggCondition], [eggRule], TODAY, 34
    );
    expect(result.find(f => f.vaccine.id === "flu_egg")).toBeDefined();
    expect(result.find(f => f.vaccine.id === "flu_safe")).toBeUndefined();
  });

  it("T-VE-55: duplicate vaccine+condition+severity combos are deduplicated", () => {
    // Two identical rules → still only one contraindication entry per vaccine+condition+severity
    const rule2 = { ...pregRule, id: "preg_rule_2" };
    const result = vaxContraindications(
      [mmrVax, varVax], [mmrSchedule, mkSchedule({ vaccine_id: "var", doses: 2 })],
      [],
      [pregCondition], [pregRule, rule2], TODAY, 34
    );
    const mmrFlags = result.filter(f => f.vaccine.id === "mmr" && f.condition.id === "preg_1" && f.severity === "block");
    expect(mmrFlags).toHaveLength(1);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// deriveActiveConditions — life_events ∪ health_chapters → ActiveCondition[]
// ══════════════════════════════════════════════════════════════════════════════

function mkEvent(overrides: Partial<LifeEventConditionInput>): LifeEventConditionInput {
  return { id: "ev_1", kind: "condition", label: "Test event", start_date: "2026-01-01", end_date: null, ...overrides };
}
function mkChapter(overrides: Partial<ChapterConditionInput>): ChapterConditionInput {
  return { id: "ch_1", domain: "condition", label: "Test chapter", status: "active", start_date: "2026-01-01", end_date: null, allergen: null, ...overrides };
}

describe("deriveActiveConditions", () => {
  it("T-VE-80: active life event (open-ended) is included with kind + label", () => {
    const out = deriveActiveConditions([mkEvent({ id: "preg", kind: "fertility", label: "Pregnancy" })], [], TODAY);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "preg", kind: "fertility", label: "Pregnancy" });
  });

  it("T-VE-81: life event that has already ended is excluded", () => {
    const out = deriveActiveConditions([mkEvent({ start_date: "2025-01-01", end_date: "2025-06-01" })], [], TODAY);
    expect(out).toHaveLength(0);
  });

  it("T-VE-82: life event that has not started yet is excluded", () => {
    const out = deriveActiveConditions([mkEvent({ start_date: "2030-01-01" })], [], TODAY);
    expect(out).toHaveLength(0);
  });

  it("T-VE-83: active health-chapter condition maps to kind 'condition'", () => {
    const out = deriveActiveConditions([], [mkChapter({ id: "immuno", label: "Immunosuppression" })], TODAY);
    expect(out).toEqual([expect.objectContaining({ id: "immuno", kind: "condition", label: "Immunosuppression" })]);
  });

  it("T-VE-84: reproductive chapter maps to kind 'fertility'", () => {
    const out = deriveActiveConditions([], [mkChapter({ id: "rep", domain: "reproductive", label: "Pregnancy" })], TODAY);
    expect(out[0]).toMatchObject({ kind: "fertility", label: "Pregnancy" });
  });

  it("T-VE-85: allergy chapter uses synthesized '{allergen} allergy' label", () => {
    const out = deriveActiveConditions([], [mkChapter({ id: "eg", domain: "allergy", label: "Egg", allergen: "egg" })], TODAY);
    expect(out[0]).toMatchObject({ kind: "condition", label: "egg allergy" });
  });

  it("T-VE-86: resolved chapter is excluded", () => {
    const out = deriveActiveConditions([], [mkChapter({ status: "resolved" })], TODAY);
    expect(out).toHaveLength(0);
  });

  it("T-VE-87: goal chapter carries no contraindication and is dropped", () => {
    const out = deriveActiveConditions([], [mkChapter({ domain: "goal", label: "Lose weight" })], TODAY);
    expect(out).toHaveLength(0);
  });

  it("T-VE-88: monitoring / in_remission chapters are still active (not resolved)", () => {
    const out = deriveActiveConditions([], [
      mkChapter({ id: "m", status: "monitoring", label: "Monitored" }),
      mkChapter({ id: "r", status: "in_remission", label: "Remission" }),
    ], TODAY);
    expect(out.map(c => c.id).sort()).toEqual(["m", "r"]);
  });

  // End-to-end: the whole point of the fix — a specific user's condition drives a
  // personalized callout through derive → vaxContraindications.
  it("T-VE-89: pregnancy life event → MMR (live) shows a block contraindication", () => {
    const mmr = mkVaccine({ id: "mmr", name: "MMR", type: "live", flags_contraindicated: JSON.stringify(["no-live"]) });
    const pregRule = mkConditionRule({ id: "preg", life_event_kind: "fertility", label_pattern: "%preg%", flags: JSON.stringify(["no-live"]) });
    const conditions = deriveActiveConditions([mkEvent({ id: "p1", kind: "fertility", label: "Pregnancy (2nd trimester)" })], [], TODAY);
    const flags = vaxContraindications([mmr], [mkSchedule({ vaccine_id: "mmr", doses: 2 })], [], conditions, [pregRule], TODAY, 32);
    expect(flags.find(f => f.vaccine.id === "mmr")?.severity).toBe("block");
  });

  it("T-VE-90: egg-allergy chapter → egg-flagged flu shows an (encourage) callout", () => {
    const flu = mkVaccine({ id: "flu", name: "Influenza", type: "inactivated", flags_contraindicated: JSON.stringify(["egg"]) });
    const eggRule = mkConditionRule({ id: "egg", life_event_kind: "condition", label_pattern: "%egg allergy%", flags: JSON.stringify(["egg"]) });
    const conditions = deriveActiveConditions([], [mkChapter({ id: "eg", domain: "allergy", label: "Egg", allergen: "egg" })], TODAY);
    const flags = vaxContraindications([flu], [mkSchedule({ vaccine_id: "flu", booster_months: 12 })], [], conditions, [eggRule], TODAY, 32);
    const fluFlag = flags.find(f => f.vaccine.id === "flu");
    expect(fluFlag).toBeDefined();
    expect(fluFlag?.severity).toBe("encourage");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// vaxGuidance
// ══════════════════════════════════════════════════════════════════════════════

describe("vaxGuidance", () => {
  it("T-VE-60: annual booster → 'Once a year' cadence", () => {
    const vaccine = mkVaccine({ id: "flu", name: "Influenza" });
    const sched = mkSchedule({ booster_months: 12 });
    const result = vaxGuidance(vaccine, sched, 34, "Female", null);
    expect(result.cadence).toMatch(/once a year/i);
  });

  it("T-VE-61: 10-year booster → 'Once every 10 years' cadence", () => {
    const vaccine = mkVaccine({ id: "tdap", name: "Tdap" });
    const sched = mkSchedule({ booster_months: 120 });
    const result = vaxGuidance(vaccine, sched, 34, "Female", null);
    expect(result.cadence).toMatch(/10 years/i);
  });

  it("T-VE-62: 3-dose finite series → '3-dose series' cadence", () => {
    const vaccine = mkVaccine({ id: "hepb", name: "Hepatitis B" });
    const sched = mkSchedule({ doses: 3, booster_months: null });
    const result = vaxGuidance(vaccine, sched, 34, "Female", null);
    expect(result.cadence).toMatch(/3-dose/i);
  });

  it("T-VE-63: user below ageMin → 'who' field notes years away", () => {
    const vaccine = mkVaccine({ id: "pcv", name: "Pneumococcal" });
    const sched = mkSchedule({ doses: 1, age_min: 65, booster_months: null });
    const result = vaxGuidance(vaccine, sched, 34, "Female", null);
    expect(result.who).toMatch(/65/);
    expect(result.who).toMatch(/away/i);
  });

  it("T-VE-64: user above ageMin → 'who' field confirms eligibility", () => {
    const vaccine = mkVaccine({ id: "pcv", name: "Pneumococcal" });
    const sched = mkSchedule({ doses: 1, age_min: 65, booster_months: null });
    const result = vaxGuidance(vaccine, sched, 68, "Female", null);
    expect(result.who).toMatch(/eligible/i);
  });

  it("T-VE-65: immunity-role biomarker linked → serology field populated", () => {
    const vaccine = mkVaccine({ id: "hepb", name: "Hepatitis B" });
    const sched = mkSchedule({ doses: 3, booster_months: null });
    const biomarkerLinks = [{ id: "bl1", vaccine_id: "hepb", biomarker_id: "hbsab", role: "immunity", note: null, abbr: "anti-HBs" }];
    const result = vaxGuidance(vaccine, sched, 34, "Female", biomarkerLinks);
    expect(result.serology).toContain("anti-HBs");
  });

  it("T-VE-66: no immunity-role biomarker → serology field null", () => {
    const vaccine = mkVaccine({ id: "flu", name: "Influenza" });
    const sched = mkSchedule({ booster_months: 12 });
    const result = vaxGuidance(vaccine, sched, 34, "Female", []);
    expect(result.serology).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Edge cases
// ══════════════════════════════════════════════════════════════════════════════

describe("vaxStatus — edge cases", () => {
  it("T-VE-70: schedule with null doses and no booster → treats as single dose series", () => {
    const vaccine = mkVaccine({});
    const sched = mkSchedule({ doses: null, booster_months: null });
    const result = vaxStatus(vaccine, sched, [], TODAY, 34);
    expect(result.required).toBe(1);
    expect(result.state).toBe("due");
  });

  it("T-VE-71: extra doses beyond required → still complete, given > required", () => {
    const vaccine = mkVaccine({ id: "pcv", name: "Pneumococcal" });
    const sched = mkSchedule({ doses: 1, booster_months: null });
    const doses = [mkDose({ date: "2020-01-01" }), mkDose({ date: "2022-06-01" })];
    const result = vaxStatus(vaccine, sched, doses, TODAY, 66);
    expect(result.state).toBe("complete");
    expect(result.given).toBe(2);
  });

  it("T-VE-72: MMR with 2 doses and immunocompromised condition (no-live) → block severity shown", () => {
    const mmr = mkVaccine({ id: "mmr", name: "MMR", type: "live", flags_contraindicated: JSON.stringify(["no-live"]) });
    const sched = mkSchedule({ vaccine_id: "mmr", doses: 2, booster_months: null });
    const immuno = mkCondition({ id: "ic_1", kind: "condition", label: "Immunosuppression post-transplant" });
    const immunoRule = mkConditionRule({
      id: "immuno_rule",
      life_event_kind: "condition",
      label_pattern: "%immunosuppress%",
      flags: JSON.stringify(["no-live"]),
    });
    // 0 doses — MMR outstanding
    const result = vaxContraindications(
      [mmr], [sched], [],
      [immuno], [immunoRule], TODAY, 34
    );
    const flag = result.find(f => f.vaccine.id === "mmr");
    expect(flag?.severity).toBe("block");
  });
});
