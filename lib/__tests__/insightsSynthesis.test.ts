/**
 * 4-stage insights pipeline (map-reduce + fan-out + critic). Mocks the LLM
 * provider and verifies that:
 *  - Stage 1 receives one PatternCandidate at a time with PII-safe context,
 *  - Stage 2 receives all Stage 1 narratives + the relationship-axis structure,
 *  - Stage 3 wires action ladders into per-pattern output,
 *  - Stage 4 (critic) corrections are applied,
 *  - the hybrid guarantee holds by construction: candidates the model
 *    refuses to narrate (mismatched patternId) are dropped from the output,
 *  - cached output is re-readable.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";

const { callLLM, state } = vi.hoisted(() => ({
  callLLM: vi.fn(),
  state: { enabled: true },
}));

vi.mock("../aiProvider", () => ({
  callLLM,
  isLLMEnabled: () => state.enabled,
  activeLLMModel: () => "test-model",
  GeminiAuthError: class GeminiAuthError extends Error {},
}));

import { getDb } from "../db";
import { generateReportInsights, getCachedInsights } from "../insights";

// Per-stage mock responses. The mock dispatcher inspects the user payload to
// route each callLLM invocation to the appropriate stage.
const STAGE1_IRON = JSON.stringify({
  patternId: "iron_depletion",
  name: "Iron depletion (before anaemia)",
  confidence: "strong",
  riskLevel: "moderate",
  riskNarrative: "Iron stores low; energy and exercise capacity at risk over the coming months.",
  storyline: "Low ferritin with normal haemoglobin points to early iron depletion.",
  whyWeThinkThis: ["low ferritin", "haemoglobin still normal"],
  competingExplanations: ["low dietary intake", "malabsorption"],
  missingEvidence: ["transferrin saturation"],
  dontOverreact: "Haemoglobin is normal — not anaemia yet.",
  biomarkerIds: ["fer", "hgb"],
});

// Workstream D — Stage 2 is two calls. Call A (reasoning + prioritization) is keyed
// by the `activeAxes` payload; Call B (mechanical readouts) by the `core` payload.
const STAGE2_CORE = JSON.stringify({
  summary: "Iron looks like the main story.",
  crossSystemInsights: [{
    systems: ["Iron", "Energy"], relationshipAxis: "blood_iron_energy",
    observation: "Low ferritin with heavy periods explains the fatigue.",
    whyItMatters: "Replenishing stores prevents anaemia.",
    supportingSignals: ["heavy_periods"], protectiveSignals: ["normal hgb"],
    missingEvidence: ["transferrin saturation"],
    changesActionPlan: true,
    actionImplication: "Iron repletion + cycle management.",
    confidence: "moderate", biomarkerIds: ["fer", "hgb"],
  }],
  riskNarratives: [{
    domain: "energy_performance", timeHorizon: "3–6 months",
    longevityPriority: "medium",
    riskIncreasingSignals: ["low ferritin", "heavy menstrual loss"],
    protectiveSignals: ["normal haemoglobin"],
    whatThisDoesNotMean: "This is not anaemia.",
    actionPlan: ["iron-rich foods", "discuss cycle management"],
    biomarkerIds: ["fer", "hgb"], confidence: "moderate",
  }],
  topRisks: [{ label: "Iron stores low", detail: "ferritin below repletion threshold", biomarkerIds: ["fer"], relatedAxes: ["blood_iron_energy"] }],
  topProtectiveSignals: [{ label: "Hgb normal", detail: "no anaemia yet", biomarkerIds: ["hgb"], relatedAxes: ["blood_iron_energy"] }],
  negativeFindings: [{ biomarkerIds: ["hgb"], observation: "Haemoglobin in range", reducesConcernFor: "anaemia urgency" }],
});

const STAGE2_DERIVED = JSON.stringify({
  correlations: [{ biomarkerIds: ["fer", "hgb"], observation: "Ferritin low while Hgb holds.", confidence: "moderate" }],
  guardrails: [{ biomarkerId: "ast", note: "Isolated AST can be muscle/exercise." }],
  systemNav: [{ categoryId: "blood", categoryName: "Blood Health", oneLine: "iron trending down", tone: "watch" }],
});

const STAGE3 = JSON.stringify({
  actionLadders: {
    iron_depletion: {
      doNow: ["eat iron-rich foods with vitamin C"],
      discussWithDoctor: ["full iron studies"],
      recheck: { what: "ferritin + CBC", when: "8–12 weeks", why: "after iron repletion" },
      avoid: ["retesting weekly"],
      escalateIf: ["bleeding soaks a pad hourly"],
    },
  },
  doctorQuestions: ["Should we run full iron studies given heavy periods?"],
});

const STAGE4_NOOP = JSON.stringify({
  violations: [],
  confidenceDowngrades: {},
  textReplacements: [],
});

function dispatchByPayload(_system: string, user: string): string {
  if (user.includes('"pattern":{'))           return STAGE1_IRON;
  if (user.includes('"activeAxes":['))        return STAGE2_CORE;
  if (user.includes('"core":{'))              return STAGE2_DERIVED;
  if (user.includes('"actionLadders"') || user.includes('"conflictHints":[')) return STAGE3;
  if (user.includes('"assembled":{'))         return STAGE4_NOOP;
  if (user.includes('"output":{')) {
    // Stage 6 judge — echo a neutral chip for the first unified insight, no downgrade.
    const payload = JSON.parse(user) as { output?: { unifiedInsights?: Array<{ themeKey: string }> } };
    const ui0 = payload.output?.unifiedInsights?.[0];
    return JSON.stringify({
      report: { coverage: 4, clinicalCorrectness: 4, registerSafety: 5, overfit: 5, gracefulSparsity: 5, overall: 4, notes: [] },
      perInsight: ui0 ? [{ themeKey: ui0.themeKey, confidence: "moderate", rationale: "single reading", clinicalDowngrade: null }] : [],
    });
  }
  throw new Error("unmocked callLLM payload: " + user.slice(0, 80));
}

function addReport(date = "2026-05-20"): string {
  const id = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(id, date);
  return id;
}
function addResult(reportId: string, bioId: string, value: number) {
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value) VALUES (?, ?, ?, ?)")
    .run(uuid(), reportId, bioId, value);
}
function setFemale() {
  getDb().prepare("INSERT INTO user_profile (id, sex, birth_year) VALUES ('default','F',1990) ON CONFLICT(id) DO UPDATE SET sex='F', birth_year=1990").run();
}

beforeEach(() => {
  const db = getDb();
  for (const t of ["test_results", "lab_reports", "treatment_records", "user_profile", "health_symptoms", "report_insights", "insights_critic_log", "insights_judge_log", "health_chapters", "allergy_ext"]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  state.enabled = true;
  callLLM.mockReset();
  callLLM.mockImplementation(dispatchByPayload);
});

describe("generateReportInsights — 4-stage pipeline", () => {
  it("fans out per-pattern, reduces, plans actions, applies critic, and caches", async () => {
    setFemale();
    const reportId = addReport();
    addResult(reportId, "fer", 15); // low (female 13–150, <30 → depletion)
    addResult(reportId, "hgb", 13); // normal
    getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, 'heavy_periods', 1)").run(uuid());

    const out = await generateReportInsights(reportId);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok result");
    const output = out.output;

    // Hybrid guarantee — only detected candidates survive.
    expect(output.patterns.map(p => p.id)).toEqual(["iron_depletion"]);
    // Stage 3 wires actionLadder into the per-pattern output.
    expect(output.patterns[0].actionLadder.recheck?.what).toBe("ferritin + CBC");
    // Stage 2 outputs are assembled in.
    expect(output.correlations).toHaveLength(1);
    expect(output.guardrails).toHaveLength(1);
    expect(output.systemNav).toHaveLength(1);
    expect(output.doctorQuestions).toHaveLength(1);
    expect(output.crossSystemInsights).toHaveLength(1);
    expect(output.riskNarratives).toHaveLength(1);
    expect(output.topRisks).toHaveLength(1);
    expect(output.topProtectiveSignals).toHaveLength(1);
    expect(output.negativeFindings).toHaveLength(1);

    // Stage 1 received one pattern at a time with grounded context.
    const stage1Call = callLLM.mock.calls.find(c => (c[1] as string).includes('"pattern":{'));
    expect(stage1Call).toBeDefined();
    const stage1Payload = stage1Call![1] as string;
    expect(stage1Payload).toContain("iron_depletion");
    expect(stage1Payload).toContain("heavy_periods");

    // Stage 2 received the axis structure (not raw pairwise correlations).
    const stage2Call = callLLM.mock.calls.find(c => (c[1] as string).includes('"activeAxes":['));
    expect(stage2Call).toBeDefined();
    expect(stage2Call![1] as string).toContain("blood_iron_energy");

    // Workstream D — Stage 2 is two distinct calls: the reasoning call (activeAxes)
    // and the mechanical-readouts call (core), which receives Call A's synthesis.
    const stage2CoreCall = callLLM.mock.calls.find(c => (c[1] as string).includes('"core":{'));
    expect(stage2CoreCall).toBeDefined();
    expect(stage2CoreCall![1] as string).toContain("Iron looks like the main story.");

    // Cached + re-readable.
    const { insights: cached } = getCachedInsights(reportId);
    expect(cached?.patterns.map(p => p.id)).toEqual(["iron_depletion"]);
    expect(cached?.riskNarratives).toHaveLength(1);
  });

  it("sources condition context from health_chapters with rich fields (C3/C5 — sole source)", async () => {
    setFemale();
    const reportId = addReport();
    addResult(reportId, "fer", 15); // triggers iron_depletion so the pipeline runs

    // Conditions live only on health_chapters post-C5 — the rich status/severity/notes
    // must reach the LLM context.
    getDb().prepare("INSERT INTO health_chapters (id,domain,label,status,severity,notes,attributes) VALUES (?,?,?,?,?,?,?)")
      .run("cse_hc", "condition", "TEST_Hashimoto", "monitoring", "moderate", "TSH trending up", "{}");

    const out = await generateReportInsights(reportId);
    expect(out.ok).toBe(true);

    const payloads = callLLM.mock.calls.map(c => c[1] as string);
    expect(payloads.some(p => p.includes("TEST_Hashimoto"))).toBe(true);
    expect(payloads.some(p => p.includes("monitoring"))).toBe(true);
  });

  it("drops candidates when Stage 1 returns a mismatched patternId", async () => {
    setFemale();
    const reportId = addReport();
    addResult(reportId, "fer", 15);
    addResult(reportId, "hgb", 13);
    getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, 'heavy_periods', 1)").run(uuid());

    // Override Stage 1 to return a hallucinated patternId — by construction the
    // narrative must be dropped (runStage1 returns null on mismatch).
    callLLM.mockImplementation((_s, user) => {
      if ((user as string).includes('"pattern":{')) {
        return Promise.resolve(JSON.stringify({
          patternId: "made_up_pattern", name: "Hallucinated", confidence: "weak",
          riskLevel: null, riskNarrative: "", storyline: "",
          whyWeThinkThis: [], competingExplanations: [], missingEvidence: [],
          dontOverreact: null, biomarkerIds: [],
        }));
      }
      return Promise.resolve(dispatchByPayload(_s as string, user as string));
    });

    const out = await generateReportInsights(reportId);
    // All Stage 1 narratives failed (mismatched id) → orchestrator surfaces stage1 failure with reason.
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.stage).toBe("stage1");
    expect(out.reason).toMatch(/per-pattern narratives failed/);
  });

  it("applies Stage 4 critic corrections — downgrades confidence and rewrites text", async () => {
    setFemale();
    const reportId = addReport();
    addResult(reportId, "fer", 15);
    addResult(reportId, "hgb", 13);
    getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, 'heavy_periods', 1)").run(uuid());

    // Override Stage 4 to return a downgrade + a text replacement.
    callLLM.mockImplementation((_s, user) => {
      if ((user as string).includes('"assembled":{')) {
        return Promise.resolve(JSON.stringify({
          violations: [
            { path: "patterns[0].confidence", rule: "no_upgrade_past_baseStrength", message: "iron_depletion confidence stronger than allowed" },
            { path: "patterns[0].storyline", rule: "no_root_cause", message: "uses 'root cause' phrase" },
          ],
          confidenceDowngrades: { iron_depletion: "weak" },
          textReplacements: [
            { find: "Low ferritin", replace: "Lower ferritin" },
          ],
        }));
      }
      return Promise.resolve(dispatchByPayload(_s as string, user as string));
    });

    const out = await generateReportInsights(reportId);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok result");
    const output = out.output;

    // Critic downgrade applied — confidence dropped strong → weak (also below baseStrength=strong).
    expect(output.patterns[0].confidence).toBe("weak");
    // Critic text replacement applied across all string fields.
    expect(output.patterns[0].storyline).toContain("Lower ferritin");
    expect(output.patterns[0].storyline).not.toContain("Low ferritin");

    // Violations logged to insights_critic_log.
    const logged = getDb().prepare("SELECT violations FROM insights_critic_log WHERE report_id = ?")
      .get(reportId) as { violations: string } | undefined;
    expect(logged).toBeDefined();
    const parsedViolations = JSON.parse(logged!.violations) as Array<{ rule: string }>;
    expect(parsedViolations.map(v => v.rule)).toContain("no_root_cause");
  });

  it("Stage 6 judge attaches a confidence chip, lowers clinical confidence down-only, and logs scores", async () => {
    setFemale();
    const reportId = addReport();
    addResult(reportId, "fer", 15);
    addResult(reportId, "hgb", 13);
    getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, 'heavy_periods', 1)").run(uuid());

    callLLM.mockImplementation((_s, user) => {
      const u = user as string;
      if (u.includes('"output":{')) {
        const payload = JSON.parse(u) as { output: { unifiedInsights: Array<{ themeKey: string }> } };
        const ui0 = payload.output.unifiedInsights[0];
        return Promise.resolve(JSON.stringify({
          report: { coverage: 4, clinicalCorrectness: 3, registerSafety: 5, overfit: 5, gracefulSparsity: 5, overall: 4, notes: ["correctness could be stronger"] },
          perInsight: [{ themeKey: ui0.themeKey, confidence: "low", rationale: "single ferritin reading", clinicalDowngrade: "weak" }],
        }));
      }
      return Promise.resolve(dispatchByPayload(_s as string, u));
    });

    const out = await generateReportInsights(reportId);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok result");
    const insight = out.output.unifiedInsights[0];

    // User-facing chip attached (distinct from the clinical confidence).
    expect(insight.judgeConfidence).toBe("low");
    expect(insight.judgeConfidenceRationale).toContain("ferritin");
    // Down-only clinical downgrade applied.
    expect(insight.confidence).toBe("weak");

    // Persisted to insights_judge_log for trend/CI.
    const row = getDb().prepare("SELECT overall, per_insight FROM insights_judge_log WHERE report_id = ?")
      .get(reportId) as { overall: number; per_insight: string } | undefined;
    expect(row).toBeDefined();
    expect(row!.overall).toBe(4);
    const perInsight = JSON.parse(row!.per_insight) as Array<{ confidence: string }>;
    expect(perInsight[0].confidence).toBe("low");
  });

  it("returns preflight failure when no LLM provider is configured", async () => {
    state.enabled = false;
    const reportId = addReport();
    addResult(reportId, "fer", 15);
    const out = await generateReportInsights(reportId);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.stage).toBe("preflight");
    expect(out.reason).toMatch(/No LLM provider/);
    expect(callLLM).not.toHaveBeenCalled();
  });

  it("returns preflight failure when there is no data to analyse", async () => {
    const reportId = addReport();
    const out = await generateReportInsights(reportId);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.stage).toBe("preflight");
    expect(out.reason).toMatch(/No biomarker data/);
  });

  it("surfaces Stage 2 failure with the underlying error message", async () => {
    setFemale();
    const reportId = addReport();
    addResult(reportId, "fer", 15);
    addResult(reportId, "hgb", 13);
    getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, 'heavy_periods', 1)").run(uuid());

    // Stage 1 succeeds, Stage 2 throws a recognisable error.
    callLLM.mockImplementation((_s, user) => {
      if ((user as string).includes('"activeAxes":[')) {
        return Promise.reject(new Error("Vertex quota exceeded (test)"));
      }
      return Promise.resolve(dispatchByPayload(_s as string, user as string));
    });

    const out = await generateReportInsights(reportId);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.stage).toBe("stage2");
    expect(out.reason).toContain("Vertex quota exceeded");
  });

  it("degrades gracefully when the Stage-2 derived call fails — keeps the headline ranking", async () => {
    setFemale();
    const reportId = addReport();
    addResult(reportId, "fer", 15);
    addResult(reportId, "hgb", 13);
    getDb().prepare("INSERT INTO health_symptoms (id, symptom, active) VALUES (?, 'heavy_periods', 1)").run(uuid());

    // Call A (reasoning) succeeds; the mechanical-readouts call (core payload) fails.
    callLLM.mockImplementation((_s, user) => {
      if ((user as string).includes('"core":{')) {
        return Promise.reject(new Error("derived readouts model hiccup (test)"));
      }
      return Promise.resolve(dispatchByPayload(_s as string, user as string));
    });

    const out = await generateReportInsights(reportId);
    // The report still succeeds — a flaky readouts call must not sink it.
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok result");
    const output = out.output;

    // High-value judgment outputs (from Call A) survive.
    expect(output.crossSystemInsights).toHaveLength(1);
    expect(output.riskNarratives).toHaveLength(1);
    expect(output.topRisks).toHaveLength(1);
    expect(output.topProtectiveSignals).toHaveLength(1);
    expect(output.negativeFindings).toHaveLength(1);
    // Only the mechanical chrome is dropped.
    expect(output.correlations).toHaveLength(0);
    expect(output.guardrails).toHaveLength(0);
    expect(output.systemNav).toHaveLength(0);
  });
});
