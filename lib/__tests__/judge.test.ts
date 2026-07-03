/**
 * Workstream C — Stage-6 judge helpers (pure, deterministic; no LLM).
 * Verifies the safety-critical invariant: the judge attaches a user-facing chip and
 * may only LOWER clinical confidence — never raise it, never touch other fields.
 */

import { describe, it, expect } from "vitest";
import {
  applyJudgeToUnified, normalizeJudge,
  type InsightOutput, type UnifiedInsight,
} from "../insights";
import type { JudgeResult } from "../insightSchemas";

function ui(themeKey: string, confidence: UnifiedInsight["confidence"]): UnifiedInsight {
  return {
    themeKey, confidence, title: "t", variant: "now", systems: [], riskLevel: null,
    shortTerm: null, longTerm: null, connection: null,
    biomarkerTiles: [], supportingSignals: [], protectiveSignals: [],
    competingExplanations: [], missingEvidence: [], dontOverreact: null,
    actionLadder: { doNow: [], discussWithDoctor: [], recheck: null, avoid: [], escalateIf: [] },
    biomarkerIds: [],
  };
}

function out(unifiedInsights: UnifiedInsight[]): InsightOutput {
  return {
    summary: "", patterns: [], correlations: [], guardrails: [], systemNav: [],
    doctorQuestions: [], disclaimer: "", crossSystemInsights: [], riskNarratives: [],
    topRisks: [], topProtectiveSignals: [], negativeFindings: [], unifiedInsights,
  };
}

const judge = (perInsight: JudgeResult["perInsight"]): JudgeResult => ({
  report: { coverage: 5, clinicalCorrectness: 5, registerSafety: 5, overfit: 5, gracefulSparsity: 5, overall: 5, notes: [] },
  perInsight,
});

describe("normalizeJudge", () => {
  it("coerces out-of-range scores, bad chips, and bad downgrades; drops keyless entries", () => {
    const r = normalizeJudge({
      report: { coverage: 9, clinicalCorrectness: "x", registerSafety: 5, overfit: 3, gracefulSparsity: 4, overall: 4, notes: ["a", 1] },
      perInsight: [
        { themeKey: "metabolic", confidence: "high", rationale: "ok", clinicalDowngrade: "weak" },
        { themeKey: "", confidence: "low", rationale: "drop me", clinicalDowngrade: null },
        { themeKey: "iron", confidence: "bogus", rationale: "r", clinicalDowngrade: "nonsense" },
      ],
    });
    expect(r.report.coverage).toBe(0);            // out of range → 0
    expect(r.report.clinicalCorrectness).toBe(0);  // non-numeric → 0
    expect(r.report.registerSafety).toBe(5);
    expect(r.report.notes).toEqual(["a"]);          // non-strings filtered
    expect(r.perInsight).toHaveLength(2);           // empty themeKey dropped
    expect(r.perInsight[0]).toEqual({ themeKey: "metabolic", confidence: "high", rationale: "ok", clinicalDowngrade: "weak" });
    expect(r.perInsight[1].confidence).toBe("moderate");  // bad chip → moderate default
    expect(r.perInsight[1].clinicalDowngrade).toBeNull();  // bad downgrade → null
  });
});

describe("applyJudgeToUnified — chip + down-only", () => {
  it("attaches the chip + rationale by themeKey, no downgrade leaves clinical confidence unchanged", () => {
    const res = applyJudgeToUnified(out([ui("metabolic", "strong")]), judge([
      { themeKey: "metabolic", confidence: "high", rationale: "well supported", clinicalDowngrade: null },
    ]));
    expect(res.unifiedInsights[0].judgeConfidence).toBe("high");
    expect(res.unifiedInsights[0].judgeConfidenceRationale).toBe("well supported");
    expect(res.unifiedInsights[0].confidence).toBe("strong");
  });

  it("LOWERS clinical confidence when clinicalDowngrade is weaker", () => {
    const res = applyJudgeToUnified(out([ui("metabolic", "strong")]), judge([
      { themeKey: "metabolic", confidence: "low", rationale: "thin", clinicalDowngrade: "weak" },
    ]));
    expect(res.unifiedInsights[0].confidence).toBe("weak");
  });

  it("NEVER raises clinical confidence — a stronger clinicalDowngrade is a no-op", () => {
    const res = applyJudgeToUnified(out([ui("iron", "weak")]), judge([
      { themeKey: "iron", confidence: "high", rationale: "great", clinicalDowngrade: "strong" },
    ]));
    expect(res.unifiedInsights[0].confidence).toBe("weak"); // stays weak — down-only
  });

  it("leaves non-matching insights untouched", () => {
    const res = applyJudgeToUnified(out([ui("iron", "moderate")]), judge([
      { themeKey: "metabolic", confidence: "low", rationale: "x", clinicalDowngrade: "weak" },
    ]));
    expect(res.unifiedInsights[0].confidence).toBe("moderate");
    expect(res.unifiedInsights[0].judgeConfidence).toBeUndefined();
  });
});
