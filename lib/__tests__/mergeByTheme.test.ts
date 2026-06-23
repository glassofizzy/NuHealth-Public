/**
 * Sprint R — theme merge step.
 *
 * Verifies that the four overlapping cards observed in the user's screenshot
 * (a Vitamin-D-bone pattern + a bone-longevity risk narrative + a nutrient_bone
 * cross-system insight, plus a cardio-metabolic pattern + a cardio_metabolic
 * cross-system insight) collapse to one UnifiedInsight per body system.
 */

import { describe, it, expect } from "vitest";
import { mergeByTheme, type InsightOutput } from "../insights";
import type { ClinicalContext, MarkerSnapshot } from "../patterns";

function marker(id: string, name: string, status: "atrisk" | "borderline" | "optimal" | null): MarkerSnapshot {
  return {
    id, name, unit: null, value: 0, categoryId: "test",
    status, direction: null,
    cyclePhase: null, cycleDay: null, reportDate: "2026-01-01",
    refMin: null, refMax: null, optimalMin: null, optimalMax: null,
    qualitative: null,
    volatilityClass: null,
  };
}

function makeCtx(): ClinicalContext {
  return {
    markers: new Map([
      ["vd", marker("vd", "Vitamin D", "borderline")],
      ["cca",             marker("cca",             "Corrected Calcium", "optimal")],
      ["alp",             marker("alp",             "Alkaline Phosphatase", "optimal")],
      ["ldl",             marker("ldl",             "LDL Cholesterol", "atrisk")],
      ["apo_b",           marker("apo_b",           "Apolipoprotein B", "atrisk")],
      ["lp_a",            marker("lp_a",            "Lipoprotein (a)", "atrisk")],
      ["hs_crp",          marker("hs_crp",          "hsCRP", "optimal")],
    ]),
    symptoms: new Set(),
    profile: null,
    age: 35,
    lifeEvents: [],
    lifeStageDerivedFrom: null,
  };
}

function makeFourCardScenario(): InsightOutput {
  return {
    summary: "test",
    patterns: [
      {
        id: "vitamin_d_bone_axis",
        name: "Vitamin D / bone-mineral axis",
        confidence: "weak",
        riskLevel: "slight",
        riskNarrative: "Slightly low D — bone-mineral context worth monitoring.",
        storyline: "Your Vitamin D level is slightly below optimal.",
        whyWeThinkThis: ["Borderline Vitamin D (39.8 ng/mL)", "Life Stage: trying_to_conceive"],
        competingExplanations: ["Insufficient sun exposure", "Dietary intake"],
        missingEvidence: ["Parathyroid hormone (PTH) levels"],
        dontOverreact: "Borderline low vitamin D is very common.",
        actionLadder: {
          doNow: ["Consider Vitamin D3 1000-2000 IU daily after discussing dose with doctor."],
          discussWithDoctor: ["Discuss optimal D level for conception."],
          recheck: null, avoid: [], escalateIf: [],
        },
        biomarkerIds: ["vd", "cca", "alp"],
      },
      {
        id: "atherogenic_lipid_burden",
        name: "Atherogenic lipid burden",
        confidence: "moderate",
        riskLevel: "elevated",
        riskNarrative: "ApoB + Lp(a) reveal compounded cardiovascular risk.",
        storyline: "LDL alone understates risk; ApoB and Lp(a) raise the picture.",
        whyWeThinkThis: ["High LDL (5.05 mmol/L)", "High ApoB (1.21 g/L)", "Elevated Lp(a) (>90 mg/dL)"],
        competingExplanations: ["Genetic Lp(a) elevation"],
        missingEvidence: ["Family CVD history"],
        dontOverreact: null,
        actionLadder: {
          doNow: ["Discuss statin appropriateness with PCP."],
          discussWithDoctor: ["Long-term CVD plan given Lp(a)."],
          recheck: { what: "Lipid panel", when: "12 months", why: "Track response" },
          avoid: [], escalateIf: [],
        },
        biomarkerIds: ["ldl", "apo_b", "lp_a"],
      },
    ],
    crossSystemInsights: [
      {
        systems: ["Nutrient", "Bone", "Hormonal"],
        relationshipAxis: "nutrient_bone",
        observation: "Vitamin D at lower end of optimal range — relevant for bone, immune, fertility.",
        whyItMatters: "Optimizing Vitamin D is a simple effective action.",
        supportingSignals: ["Borderline Vitamin D (39.8 ng/mL)", "Life Stage: trying_to_conceive"],
        protectiveSignals: ["Normal Calcium (2.32 mmol/L)", "Optimal Alkaline Phosphatase (40 U/L)"],
        missingEvidence: [],
        changesActionPlan: true,
        actionImplication: "Consider increasing sun exposure or supplement; discuss with your doctor.",
        confidence: "moderate",
        biomarkerIds: ["vd", "cca", "alp"],
      },
      {
        systems: ["Cardio", "Metabolic"],
        relationshipAxis: "cardio_metabolic",
        observation: "ApoB and Lp(a) extend LDL-only read of cardiovascular risk.",
        whyItMatters: "Compounded particle and genetic risk.",
        supportingSignals: ["High LDL", "High ApoB"],
        protectiveSignals: ["Very low hsCRP"],
        missingEvidence: [],
        changesActionPlan: true,
        actionImplication: "Discuss long-term LDL strategy and Lp(a) implications.",
        confidence: "strong",
        biomarkerIds: ["ldl", "apo_b", "lp_a", "hs_crp"],
      },
    ],
    riskNarratives: [
      {
        domain: "bone_longevity",
        timeHorizon: "5–15 years",
        longevityPriority: "medium",
        riskIncreasingSignals: ["Borderline Vitamin D"],
        protectiveSignals: ["Normal Calcium"],
        whatThisDoesNotMean: "This is not an osteoporosis diagnosis.",
        actionPlan: ["Consider DEXA baseline if fertility journey extends."],
        biomarkerIds: ["vd", "cca"],
        confidence: "weak",
      },
      {
        domain: "brain_longevity",
        timeHorizon: "10–20 years",
        longevityPriority: "medium",
        riskIncreasingSignals: ["High ApoB"],
        protectiveSignals: ["Optimal glycemic markers"],
        whatThisDoesNotMean: "Not a dementia prediction.",
        actionPlan: ["Cardiovascular control is the primary lever for brain longevity."],
        biomarkerIds: ["apo_b", "ldl"],
        confidence: "moderate",
      },
    ],
    correlations: [],
    guardrails: [],
    systemNav: [],
    doctorQuestions: [],
    disclaimer: "",
    topRisks: [],
    topProtectiveSignals: [],
    negativeFindings: [],
    unifiedInsights: [],
  };
}

describe("mergeByTheme — Sprint R dedup", () => {
  it("collapses four overlapping cards into one card per theme", () => {
    const out = makeFourCardScenario();
    const unified = mergeByTheme(out, makeCtx());

    // Expected themes: bone_muscle_longevity (combined: pattern + cross + risk),
    // heart_circulation (combined: pattern + cross), brain_prevention (longevity-only).
    const keys = unified.map(u => u.themeKey).sort();
    expect(keys).toEqual(["bone_muscle_longevity", "brain_prevention", "heart_circulation"]);
    expect(unified).toHaveLength(3);
  });

  it("marks bone_muscle_longevity as the 'combined' variant", () => {
    const unified = mergeByTheme(makeFourCardScenario(), makeCtx());
    const bone = unified.find(u => u.themeKey === "bone_muscle_longevity")!;
    expect(bone.variant).toBe("combined");
    expect(bone.shortTerm).not.toBeNull();
    expect(bone.longTerm).not.toBeNull();
    expect(bone.connection).not.toBeNull();
  });

  it("marks brain_prevention as the 'longevity' variant when only a risk narrative is present", () => {
    const unified = mergeByTheme(makeFourCardScenario(), makeCtx());
    const brain = unified.find(u => u.themeKey === "brain_prevention")!;
    expect(brain.variant).toBe("longevity");
    expect(brain.shortTerm).toBeNull();
    expect(brain.connection).toBeNull();
  });

  it("resolves a 'Borderline Vitamin D' supporting signal to a SignalTile with biomarkerId", () => {
    const unified = mergeByTheme(makeFourCardScenario(), makeCtx());
    const bone = unified.find(u => u.themeKey === "bone_muscle_longevity")!;
    const vitD = bone.supportingSignals.find(s => s.biomarkerId === "vd");
    expect(vitD).toBeDefined();
    expect(vitD!.status).toBe("borderline");
  });

  it("keeps narrative-only signals (e.g. 'Life Stage: trying_to_conceive') as SignalTile with empty biomarkerId", () => {
    const unified = mergeByTheme(makeFourCardScenario(), makeCtx());
    const bone = unified.find(u => u.themeKey === "bone_muscle_longevity")!;
    const lifeStage = bone.supportingSignals.find(s => /life stage/i.test(s.label));
    expect(lifeStage).toBeDefined();
    expect(lifeStage!.biomarkerId).toBe("");
  });

  it("dedupes near-duplicate action bullets across pattern + risk narrative", () => {
    const out = makeFourCardScenario();
    // Inject a near-dup: risk narrative says basically the same as the pattern's doNow.
    out.riskNarratives[0].actionPlan = ["Consider Vitamin D3 1000-2000 IU daily."];
    const bone = mergeByTheme(out, makeCtx()).find(u => u.themeKey === "bone_muscle_longevity")!;
    const doNowMatches = bone.actionLadder.doNow.filter(s => /vitamin d3/i.test(s));
    expect(doNowMatches).toHaveLength(1);
  });

  it("ranks elevated-risk combined cards above slight-risk combined cards", () => {
    const unified = mergeByTheme(makeFourCardScenario(), makeCtx());
    expect(unified[0].themeKey).toBe("heart_circulation"); // elevated + combined → top
  });

  it("appends cross-system actionImplication to discussWithDoctor when not already covered", () => {
    const unified = mergeByTheme(makeFourCardScenario(), makeCtx());
    const cardio = unified.find(u => u.themeKey === "heart_circulation")!;
    expect(cardio.actionLadder.discussWithDoctor.some(s => /long-term LDL/i.test(s))).toBe(true);
  });
});

describe("routeToTheme (Sprint U W3)", () => {
  it("routes patterns by prefix", async () => {
    const { routeToTheme } = await import("../insightThemes");
    const r = routeToTheme({ id: "iron_depletion", name: "Iron depletion" } as any);
    expect(r.themeKey).toBe("blood_iron_oxygen");
    expect(r.sourceKind).toBe("pattern");
  });

  it("routes cross-system insights by relationshipAxis", async () => {
    const { routeToTheme } = await import("../insightThemes");
    const r = routeToTheme({ relationshipAxis: "hormonal_fertility" } as any);
    expect(r.themeKey).toBe("fertility");
    expect(r.sourceKind).toBe("cross");
  });

  it("routes risk narratives by domain", async () => {
    const { routeToTheme } = await import("../insightThemes");
    const r = routeToTheme({ domain: "bone_longevity" } as any);
    expect(r.themeKey).toBe("bone_muscle_longevity");
    expect(r.sourceKind).toBe("risk");
  });

  it("exposes themeRoutingTable as a read-only snapshot", async () => {
    const { themeRoutingTable } = await import("../insightThemes");
    expect(themeRoutingTable.length).toBeGreaterThan(0);
    expect(themeRoutingTable.find(t => t.key === "bone_muscle_longevity")).toBeDefined();
  });
});
