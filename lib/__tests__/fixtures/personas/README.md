# Golden persona fixtures — insight-quality CI harness (Workstream I seed)

This directory is the seed for the **CI half** of the "live now, CI later" judge decision
(Workstream C). The judge's rubric + schema + pure helpers are already shipped and reusable:

- Schema: `JUDGE_SCHEMA` and the `JudgeResult` types in [lib/insightSchemas.ts](../../../insightSchemas.ts).
- Prompt: `JUDGE_PROMPT` in [lib/insights.ts](../../../insights.ts) (CMS-overridable via
  Settings → Data & AI → "AI prompts").
- Pure helpers (deterministic, no cloud): `normalizeJudge()` and `applyJudgeToUnified()`,
  exported from `lib/insights.ts` and unit-tested in [lib/__tests__/judge.test.ts](../../judge.test.ts).

## What lands here next (Workstream I)

One fixture dataset per archetype — biomarkers + treatments + chapters + symptoms + profile —
run through `generateReportInsights` (LLM stages mocked or live), then scored by the judge:

| Persona | Purpose |
|---|---|
| `fertility-user` | **Regression guard** — the current demo user; scores must not regress. |
| `male-metabolic` | non-fertility framing (overfit axis) |
| `young-athlete` | goal-derived ranking (Workstream H) |
| `polypharmacy-elderly` | interaction density (Workstream A/B) |
| `sparse-single-panel` | graceful sparsity axis |
| `post-menopausal-non-fertility` | de-fertility-hardcode (Workstream H) |

## Gating strategy

- **Deterministic axes** (register-safety, overfit-framing absence, citation presence) →
  checkable assertions that can hard-gate in CI.
- **Subjective axes** (coverage, clinical correctness) → LLM-judge scored; record-and-track
  (or `≥ threshold` with tolerance) rather than a brittle equality gate, since they need the
  cloud judge and are non-deterministic.

Until the persona datasets land, the judge is verified by:
- `lib/__tests__/judge.test.ts` — the pure down-only + coercion invariants,
- `lib/__tests__/insightsSynthesis.test.ts` — the in-pipeline judge (chip attach + downgrade + log).
