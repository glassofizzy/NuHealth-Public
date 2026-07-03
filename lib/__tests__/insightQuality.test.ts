/**
 * Workstream I — Insight-quality eval harness (the verification backbone).
 *
 * Runs the FULL `generateReportInsights` pipeline against each golden persona
 * (lib/__tests__/fixtures/personas.ts) with a generic stage-mock that returns
 * valid minimal output for ANY detected pattern. Two layers:
 *
 *  1. HARD INVARIANTS (gate now): the pipeline runs for every archetype; the
 *     output is structurally valid; register-safety holds (no Tier-2 hypothesis
 *     masquerading as a Tier-1 flag — trivially true pre-Workstream-G but
 *     asserted so it can't regress); non-sparse personas surface ≥1 pattern;
 *     the sparse user gets a clean (possibly empty) result, not a crash.
 *
 *  2. GENERALITY SCORECARD (recorded now, GATED after Workstream H): per-persona
 *     "framing leakage" — does a non-fertility user's Stage 1/3 prompt still call
 *     itself a "female-health" assistant? At baseline this leaks for everyone
 *     (the documented over-fit). After H, run with EXPECT_GENERALIZED=1 and the
 *     harness asserts no leakage for fertility-irrelevant personas. The scorecard
 *     is written to fixtures/insightQuality.baseline.json as a tracked artifact.
 *
 * The subjective axes (coverage, clinical correctness) require a live model judge
 * and run only under INSIGHT_EVAL_LIVE=1 (see the guarded block at the bottom).
 */

import { vi, describe, it, expect, afterAll, beforeEach } from "vitest";
import fs from "fs";
import path from "path";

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

import { generateReportInsights } from "../insights";
import { PERSONAS, seedPersona, type Persona } from "./fixtures/personas";

// ── Generic stage mock — valid minimal output for any persona's patterns ──────

function genericStageMock(_system: string, user: string): Promise<string> {
  // Stage 1 — echo the requested pattern so the hybrid guarantee keeps it.
  if (user.includes('"pattern":{')) {
    const cand = JSON.parse(user).pattern;
    return Promise.resolve(JSON.stringify({
      patternId: cand.id,
      name: cand.name,
      confidence: cand.baseStrength ?? "moderate",
      riskLevel: "slight",
      riskNarrative: "Background risk to keep an eye on over time.",
      storyline: `These signals are consistent with ${cand.name}.`,
      whyWeThinkThis: (cand.matchedSignals ?? []).slice(0, 2),
      competingExplanations: [],
      missingEvidence: cand.missingEvidence ?? [],
      dontOverreact: "A single snapshot — confirm before acting.",
      biomarkerIds: cand.biomarkerIds ?? [],
      protectiveContext: cand.protectiveContext ?? [],
      protectiveBiomarkerIds: cand.protectiveBiomarkerIds ?? [],
    }));
  }
  // Stage 2A — cross-system reasoning + prioritization (Workstream D; minimal shape).
  if (user.includes('"activeAxes":[')) {
    return Promise.resolve(JSON.stringify({
      summary: "These results read together as a small number of themes.",
      crossSystemInsights: [], riskNarratives: [],
      topRisks: [], topProtectiveSignals: [], negativeFindings: [],
    }));
  }
  // Stage 2B — mechanical readouts (keyed by Call A's synthesis under `core`).
  if (user.includes('"core":{')) {
    return Promise.resolve(JSON.stringify({
      correlations: [], guardrails: [], systemNav: [],
    }));
  }
  // Stage 3 — action ladders keyed by every pattern present.
  if (user.includes('"actionLadders"') || user.includes('"conflictHints":[')) {
    const ids = [...new Set([...user.matchAll(/"patternId":"([^"]+)"/g)].map(m => m[1]))];
    const actionLadders: Record<string, unknown> = {};
    for (const id of ids) {
      actionLadders[id] = { doNow: [], discussWithDoctor: [], recheck: null, avoid: [], escalateIf: [] };
    }
    return Promise.resolve(JSON.stringify({
      actionLadders,
      doctorQuestions: ["What do these results mean for me?"],
    }));
  }
  // Stage 4 — critic no-op.
  if (user.includes('"assembled":{')) {
    return Promise.resolve(JSON.stringify({ violations: [], confidenceDowngrades: {}, textReplacements: [] }));
  }
  throw new Error("unmocked callLLM payload: " + user.slice(0, 80));
}

// ── Per-run prompt capture ────────────────────────────────────────────────────

interface Captured { system: string; user: string }

function runWithCapture(): { calls: Captured[] } {
  const calls: Captured[] = [];
  callLLM.mockImplementation((system: string, user: string) => {
    calls.push({ system, user });
    return genericStageMock(system, user);
  });
  return { calls };
}

const isNarrationPrompt = (c: Captured) =>
  c.user.includes('"pattern":{') ||                                   // Stage 1
  c.user.includes('"actionLadders"') || c.user.includes('"conflictHints":['); // Stage 3

// ── Scorecard ─────────────────────────────────────────────────────────────────

interface Score {
  persona: string;
  ok: boolean;
  patterns: number;
  fertilityRelevant: boolean;
  /** A non-fertility user whose narration prompt still says "female-health". */
  framingLeak: boolean;
}

const scorecard: Score[] = [];

beforeEach(() => {
  state.enabled = true;
  callLLM.mockReset();
});

describe("insight-quality harness — any-user generality", () => {
  for (const persona of PERSONAS) {
    it(`${persona.label}: pipeline runs, register-safe, framing recorded`, async () => {
      const { calls } = runWithCapture();
      const reportId = seedPersona(persona);
      const out = await generateReportInsights(reportId);

      // ── Hard invariant: the pipeline produces a valid result for any user ──
      expect(out.ok).toBe(true);
      if (!out.ok) throw new Error(`${persona.id}: ${out.reason}`);
      const output = out.output;

      // Structural validity (every array the UI reads is present).
      for (const key of ["patterns", "correlations", "guardrails", "systemNav",
        "crossSystemInsights", "riskNarratives", "topRisks", "topProtectiveSignals",
        "negativeFindings", "doctorQuestions"] as const) {
        expect(Array.isArray(output[key])).toBe(true);
      }

      // Register-safety: pre-Workstream-G there are no exploratory items, so no
      // insight may carry an `exploratory` source yet. Asserted so G can't
      // silently render a hypothesis as an asserted card without updating this.
      const anyExploratory = (output.unifiedInsights ?? []).some(
        (u) => (u as { source?: string }).source === "exploratory",
      );
      expect(anyExploratory).toBe(false);

      // ── Generality scorecard (recorded; gated after H) ──
      const framingLeak = calls.filter(isNarrationPrompt).some(c => /female-health/i.test(c.system));
      scorecard.push({
        persona: persona.id,
        ok: out.ok,
        patterns: output.patterns.length,
        fertilityRelevant: persona.expect.fertilityRelevant,
        framingLeak,
      });

      // Non-sparse archetypes must surface deterministic coverage (else a real
      // user gets an empty report). Sparse users are allowed an empty result.
      if (persona.expect.nonSparse) {
        expect(output.patterns.length).toBeGreaterThan(0);
      }

      // GATE (Workstream H landed): a fertility-irrelevant user must never be told
      // they're being read by a "female-health" assistant. Permanent invariant now.
      if (!persona.expect.fertilityRelevant) {
        expect(framingLeak, `${persona.id} leaks female-health framing — H regression`).toBe(false);
      }
    });
  }

  afterAll(() => {
    if (scorecard.length === 0) return;
    // Stable order for a diffable artifact.
    scorecard.sort((a, b) => a.persona.localeCompare(b.persona));
    const artifact = {
      capturedAt: new Date().toISOString().slice(0, 10),
      note: "Post-Workstream-H: framingLeak must be false for non-fertility personas (permanent gate). Updated as the pipeline generalizes.",
      scores: scorecard,
    };
    const out = path.join(__dirname, "fixtures", "insightQuality.baseline.json");
    fs.writeFileSync(out, JSON.stringify(artifact, null, 2) + "\n");
    // Visible in the test run.
    // eslint-disable-next-line no-console
    console.table(scorecard);
  });
});

// ── Live model-judge eval (coverage + clinical correctness) ───────────────────
// Subjective axes need a real provider. Opt in with INSIGHT_EVAL_LIVE=1.
const LIVE = process.env.INSIGHT_EVAL_LIVE === "1";
describe.skipIf(!LIVE)("insight-quality harness — live model judge", () => {
  it("scores coverage + correctness per persona (placeholder until provider wiring)", () => {
    // Wired in alongside Workstream C (structured outputs) so the judge returns
    // a schema-validated rubric score per persona. Intentionally a no-op marker
    // here so the deterministic gate above can land first.
    expect(LIVE).toBe(true);
  });
});
