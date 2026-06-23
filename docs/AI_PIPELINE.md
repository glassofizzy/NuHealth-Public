# NüHealth — AI Insights Pipeline (Deep Dive)

Triggered after lab results are saved. Entry point: `lib/insights.ts → generateReportInsights()`.

For a summary of the pipeline, see the [README](../README.md#llm-orchestration--ai-pipeline).

---

## Full Flow Diagram

```
╔══════════════════════════════════════════════════════════════════════════════════╗
║  TRIGGER                                                                         ║
║  POST /api/reports (upload saves) → fire-and-forget background call             ║
║  POST /api/insights (manual regenerate) → blocking, returns InsightOutput        ║
╚══════════════════════════════════════════════════════════════════════════════════╝
                                   │
                                   ▼
╔══════════════════════════════════════════════════════════════════════════════════╗
║  STEP 0 — PII SCRUB    lib/piiScrubber.ts                                       ║
║                                                                                  ║
║  Pass 1: drop all lines BEFORE first numeric result line (removes header/PII)   ║
║  Pass 2: regex sweep — redact NRIC/FIN, DOB, name fields, email, phone          ║
║  Output: structured InsightInput with zero raw text and zero patient identity   ║
╚══════════════════════════════════════════════════════════════════════════════════╝
                                   │
                                   ▼
╔══════════════════════════════════════════════════════════════════════════════════╗
║  STEP 1 — DETERMINISTIC PRE-PROCESSING   (no LLM)                               ║
║                                                                                  ║
║  lib/patterns.ts         → PatternCandidate[]  (id, baseStrength, signals)      ║
║  lib/relationshipAxes.ts → ActiveAxis[], CrossAxisCorrelation[]                 ║
║  lib/freshness.ts        → ResultBlock[].freshnessScore  per marker             ║
║  lib/insights.ts         → temporalContext: Record<axisId, Compatibility>       ║
║  lib/retestEngine.ts     → RecheckSignalBlock[]                                 ║
║  lib/conflicts.ts        → ConflictHint[]  (treatment × condition)             ║
║  lib/guardrails.ts       → GuardrailSeed[]  ("don't overreact" seeds)          ║
╚══════════════════════════════════════════════════════════════════════════════════╝
                                   │
                                   ▼
╔══════════════════════════════════════════════════════════════════════════════════╗
║  PROVIDER ROUTER   lib/aiProvider.ts                                             ║
║                                                                                  ║
║  GOOGLE_CLOUD_PROJECT set + forceClaude=false?                                   ║
║    YES ──► callGemini (Vertex AI, ADC auth, model: gemini-2.5-flash)            ║
║              ├─ Auth error → throw GeminiAuthError (not swallowed)              ║
║              └─ Other error (quota/network) → log, fall through ──►             ║
║    NO / fallback ──► callClaude (Anthropic SDK, claude-sonnet-4-6)              ║
║    Neither configured → throw "No LLM provider configured"                      ║
║                                                                                  ║
║  Gemini: safetySettings ALL = BLOCK_NONE                                         ║
║  Claude: system prompt sent with cache_control: { type: "ephemeral" }           ║
╚══════════════════════════════════════════════════════════════════════════════════╝
                                   │
          ┌────────────────────────┼──────────────────────────────┐
          │                        │                              │
          ▼                [waits for Stage 1]           [waits for Stage 2]
  ┌───────────────────┐            │                              │
  │    STAGE 1        │            ▼                              ▼
  │  Per-Pattern      │    ┌─────────────────┐         ┌─────────────────┐
  │  Narrator         │    │    STAGE 2      │         │    STAGE 3      │
  │                   │    │  Cross-System   │         │  Action Planner │
  │  N parallel calls │    │  Synthesizer    │         │                 │
  │  (one per pattern)│    └────────┬────────┘         └────────┬────────┘
  └────────┬──────────┘             │                            │
           │                        └────────────────────────────┘
           │                                    │        [waits for Stages 1-3]
           └────────────────────────────────────┘
                                    │
                                    ▼
                           ┌─────────────────┐
                           │    STAGE 4      │
                           │  Clinical Critic│
                           │  (best-effort)  │
                           └────────┬────────┘
                                    │
                                    ▼
╔══════════════════════════════════════════════════════════════════════════════════╗
║  STAGE 5 — MERGE BY THEME   (deterministic, no LLM)                             ║
║                                                                                  ║
║  routeToTheme() maps each pattern/insight/narrative → themeKey                  ║
║  Builds UnifiedInsight per theme (storyline + connection + longTerm + ladder)   ║
║  resolveSignalTile(): longest-alias substring match → biomarkerId               ║
║  Guardrail: atrisk markers are filtered OUT of protectiveSignals                ║
║  Scores by: actionability, risk level, user goals, freshness, confidence        ║
║  Returns: top 6 UnifiedInsight[], ranked by clinical decision value             ║
╚══════════════════════════════════════════════════════════════════════════════════╝
                                   │
                                   ▼
                      ┌────────────────────────┐
                      │  report_insights table  │
                      │  (prompt_version=8)     │
                      │  + insights_trace table │
                      │  + insights_critic_log  │
                      └────────────────────────┘
```

---

## Stage 1 — Per-Pattern Narrator

One LLM call per detected pattern, all running in parallel via `Promise.all`. The LLM narrates ONLY the one pattern the detector found — it cannot invent new patterns.

**Input per call:**

```
{
  pattern: {
    id, name, baseStrength ("strong"|"moderate"|"weak"),
    matchedSignals[], missingEvidence[], cautions[],
    biomarkerIds[], symptomKeys[], protectiveContext[]
  },
  profile:                { sex, age, ethnicity, cyclePhase, countryCode, lifeStage,
                            fertilityGoal, contraception, cycleRegularity, familyHistory }
  relevantMarkers:        ResultBlock[]    ← filtered to this pattern's biomarkerIds
  relevantSymptoms:       SymptomBlock[]
  relevantLifeEvents:     LifeEventBlock[]
  relevantGuardrailSeeds: GuardrailSeed[]
}
```

**System prompt contract (`PER_PATTERN_PROMPT`):**
- NARRATE, DON'T INVENT — reuse pattern.id and name exactly
- Confidence starts at `pattern.baseStrength`; may DOWNGRADE only, never upgrade
- Must supply 2–3 competing explanations
- If a guardrailSeed applies → write a `dontOverreact` note (≤30 words), else null
- `{{FRESHNESS_RULES}}` injected: stale/historical markers → downgrade confidence; IVF stim override
- JSON only — no markdown fences

**Output (`PatternNarrative`):**

```
{
  patternId, name,
  confidence:            "strong"|"moderate"|"weak"  ← clamped ≤ baseStrength after parse
  riskLevel:             "slight"|"moderate"|"elevated"|null
  riskNarrative:         string  ≤40 words
  storyline:             string  ≤45 words (≤60 for _trajectory / _prevention patterns)
  whyWeThinkThis:        string[]
  competingExplanations: string[]   2–3 alternatives
  missingEvidence:       string[]
  dontOverreact:         string|null  ≤30 words
  biomarkerIds:          string[]     clamped to supplied markerSet
  protectiveContext:     string[]
  protectiveBiomarkerIds: string[]
}
```

**Guardrails:**

| Guardrail | Enforcement |
|---|---|
| Confidence never exceeds `baseStrength` | Post-parse: `downgradeFrom()` in code |
| "root cause" language | Stage 4 Critic flags + text-replaces |
| Diagnosis verbs ("you have X") | Stage 4 Critic flags + logs violation |
| Stale/historical marker → downgrade confidence | `{{FRESHNESS_RULES}}` in system prompt |
| IVF stim active → treat reproductive hormones as same-day fresh | `{{FRESHNESS_RULES}}` override |
| Parse failure | Pattern silently dropped; error captured |

**Example A — `iron_depletion`**

Fires on: ferritin 15 µg/L (low) + haemoglobin 13 g/dL (in-range) + heavy periods + fatigue.

```json
{
  "patternId": "iron_depletion",
  "confidence": "moderate",
  "riskLevel": "slight",
  "storyline": "Your ferritin is below the threshold where iron-deficiency symptoms typically emerge — especially with heavy periods. Haemoglobin is still in range, which is common at this stage.",
  "whyWeThinkThis": [
    "Ferritin 15 µg/L — below the functional threshold of ~30 µg/L",
    "Heavy periods are the most common driver of iron depletion in reproductive-age women",
    "Fatigue is a documented symptom of iron depletion even without anaemia"
  ],
  "competingExplanations": [
    "Thyroid dysfunction — hypothyroidism also causes fatigue and can lower ferritin secondarily",
    "Low B12 or folate — functional anaemia can mimic iron fatigue",
    "Chronic low-grade inflammation — ferritin is an acute-phase reactant"
  ],
  "missingEvidence": ["Transferrin saturation", "RDW", "CRP to rule out inflammation"],
  "dontOverreact": "Ferritin of 15 is low but haemoglobin is normal — iron depletion, not anaemia. Correctable without emergency treatment.",
  "protectiveContext": ["Haemoglobin still within reference range — bone marrow compensation is intact"]
}
```

**Example B — `thyroid_axis`**

Fires on: TSH 3.9 mIU/L (high-normal) + TPO antibodies 85 IU/mL + fatigue + hair loss + active fertility goal.

```json
{
  "patternId": "thyroid_axis",
  "confidence": "moderate",
  "riskLevel": "slight",
  "storyline": "Elevated TPO antibodies suggest autoimmune thyroid involvement (Hashimoto's pattern). TSH is within lab range but above the fertility-adjusted optimal of 2.5 mIU/L.",
  "competingExplanations": [
    "Iron depletion — co-exists frequently with thyroid autoimmunity; ferritin should also be checked",
    "Stress / HPA axis dysregulation — can suppress FT3 without primary thyroid pathology",
    "Subclinical hypothyroidism without autoimmunity — TPO antibodies confirm autoimmune mechanism here"
  ],
  "missingEvidence": ["FT4 and FT3 to confirm conversion", "Anti-thyroglobulin antibodies"],
  "dontOverreact": "TSH is still within the reference range — this is a watch-and-discuss finding, not a reason to start medication today."
}
```

---

## Stage 2 — Cross-System Synthesizer

Single call after all Stage 1 narrations complete. Receives ALL narratives plus the full biological-system map (30+ relationship axes, temporal compatibility matrix, prior report continuity). Looks for relationships across patterns that no individual pattern can see.

**System prompt contract (`CROSS_SYSTEM_PROMPT`):**
- Reason cluster-first using `activeAxes`; `crossAxisCorrelations` are boundary signals
- Inclusion rule: ≥2 signals OR 1 strong signal + symptom/life-event
- Validity axes → modify guardrails only, not standalone insights
- CAP: ≤5 crossSystemInsights, ≤5 riskNarratives, ≤3 topRisks, ≤3 topProtectiveSignals
- `{{TEMPORAL_COMPATIBILITY_RULES}}` injected: `incompatible` → skip entirely; `mixed_age` → downgrade + cite asOfDate
- `maxTokens: 16384`

**Output:**

```
Stage2Output {
  summary:               string  ≤45 words
  crossSystemInsights:   CrossSystemInsight[]  ≤5
  riskNarratives:        RiskNarrative[]       ≤5
  topRisks:              TopSignal[]           ≤3
  topProtectiveSignals:  TopSignal[]           ≤3
  negativeFindings:      NegativeFinding[]
  correlations:          CorrelationInsight[]
  guardrails:            Guardrail[]
  systemNav:             SystemNavItem[]       ← one per category
}
```

**Example — insulin → SHBG → androgen amplification:**

```json
{
  "systems": ["metabolic", "reproductive", "hormonal"],
  "observation": "Insulin resistance is suppressing SHBG, which amplifies the effect of already-elevated testosterone — a self-reinforcing cycle.",
  "whyItMatters": "Low SHBG means more free (bioactive) testosterone regardless of total testosterone. Improving insulin sensitivity is the upstream intervention.",
  "supportingSignals": ["High testosterone (2.8 nmol/L)", "Low SHBG (28 nmol/L)", "High fasting insulin"],
  "confidence": "moderate"
}
```

---

## Stage 3 — Action Planner

Single call after Stage 2 completes. Builds a concrete action ladder per pattern plus 3–6 prioritized doctor questions. Must cross-check life events for interactions and conflict hints for contraindications.

**ActionLadder anatomy:**

```typescript
interface ActionLadder {
  doNow:             string[];   // self-directed, low-risk
  discussWithDoctor: string[];   // ≤3 — medications, imaging, referrals
  recheck: {
    what: string;  // which marker(s)
    when: string;  // timing
    why:  string;  // biological rationale
  } | null;
  avoid:       string[];         // low-value effort
  escalateIf:  string[];         // red-flag thresholds
}
```

**Key prompt contracts:**
- `doNow`: ≤4 items (current patterns) / ≤6 items (trajectory/prevention)
- `discussWithDoctor`: ≤3 — specific drug classes, imaging type, referral specialty
- **MANDATORY life-event sweep**: if user is already taking something that addresses the pattern → don't re-recommend without dose-check note
- **CONFLICT HINTS sweep**: `severity="avoid"` → move to `avoid[]`, add "discuss alternatives" to `discussWithDoctor`

---

## Stage 4 — Clinical Critic *(best-effort — never blocks)*

Single call on the assembled InsightOutput. Acts as a structural and linguistic validator. Its output is applied programmatically — no new LLM-generated text enters the final output.

**6 rules checked:**

| # | Rule | Example violation | Correction applied |
|---|---|---|---|
| 1 | No "root cause" anywhere | `"insulin resistance is the root cause"` | Text replacement |
| 2 | No diagnosis verbs | `"You have Hashimoto's thyroiditis"` | Text replacement |
| 3 | Every pattern.id in candidatePatternIds | LLM invents `"adrenal_fatigue"` pattern | Violation logged |
| 4 | Confidence ≤ baseStrength | LLM emits `"strong"` for a `"moderate"` pattern | `confidenceDowngrades` applied |
| 5 | Conflict `avoid` items in `avoid[]`, not `doNow` | "Combined OCP" in `doNow` despite fertility conflict | Violation logged |
| 6 | Temporal: `mixed_age` axis cites asOfDate | Insight missing "last known" phrasing | Text replacement |

Applied in sequence: `applyConfidenceDowngrades()` → `applyTextReplacements()` → `logCriticViolations()` → `insights_critic_log`

---

## Stage 5 — Merge by Theme *(deterministic, no LLM)*

```
PatternNarrative[]
CrossSystemInsight[]    →  routeToTheme()  →  bucket by themeKey
RiskNarrative[]

Themes: heart_circulation · metabolic_health · fertility · hormones
        blood_iron_oxygen · bone_muscle_longevity · inflammation_immune
        brain_prevention · kidney_hydration · liver_detox_safety
        medication_supplement_safety

Per theme → build UnifiedInsight
  (storyline from pattern + observation from cross-system + trajectory from risk narrative + merged ActionLadder)

Score each:
  + doNow count × 0.5 (capped at 2)
  + riskLevel weight (elevated > moderate > slight)
  + user goal match (fertilityGoal=true boosts fertility theme)
  - freshness penalty if worstFreshness = "stale"|"historical"
  + confidence + multi-source bonus

Sort descending → return top 6 UnifiedInsight[]
```

---

## Tracing & Observability

| What is captured | Table | Gated? |
|---|---|---|
| System prompt + raw LLM response per stage | `insights_trace` | `app_settings.trace_insights_enabled` |
| Input/output token counts, latency per stage | Generation row | Always |
| Critic violations (rule, path, message) | `insights_critic_log` | Always on violation |
| Stage failure reason + stage name | `InsightOutput.failureReason` | Always on error |
| Prompt version | `report_insights.prompt_version` | Always |
| Generation UUID threading all stages | `generationId` | Always |

**Not currently traced:** assembled JSON user message per stage · which provider was actually used (Gemini vs Claude) per stage · per-pattern latency within Stage 1 · running token cost · Claude cache hit/miss.

---

## Performance Model

S1 calls run in parallel via `Promise.all`. The `/settings/trace` **total** figure is the **sum of all individual call latencies**, not wall-clock time — it overcounts S1 by `Σ(S1 latencies) − max(S1 latency)`.

Actual wall-clock pipeline for a 7-pattern report (observed):

| Phase | Wall-clock |
|---|---|
| S1 × 7 patterns (parallel) | ~33s |
| S2 | ~88s ← bottleneck |
| S3 | ~55s |
| S4 | ~42s |
| **Total** | **~218s** |

S2 is the bottleneck because it processes the largest payload (all S1 narratives + full raw results), typically 50,000+ input tokens.

---

## Evaluation Gaps

To build a minimal eval suite, in priority order:

| Priority | Gap | Fix |
|---|---|---|
| 1 | Stage input JSON not logged | Add `stageInput: string` to `insights_trace`; log payload before each `callLLM()` |
| 2 | Provider identity not in metrics | Add `providerUsed: "gemini"\|"claude"` to `LLMMetrics` in `lib/aiProvider.ts` |
| 3 | No golden dataset | Curate 5–10 de-identified clinical scenarios with annotated expected outputs |
| 4 | No offline replay script | `scripts/eval-replay.ts` — re-runs a stage from a trace row, diffs structured fields |
| 5 | No critic batch job | `scripts/eval-critic-batch.ts` — measures violation rate across all `report_insights` rows |
| 6 | No LLM-as-judge | 5th rubric-scored call after Stage 5; score stored in DB, not shown to user |
| 7 | No guardrail hit-rate dashboard | Settings tab: violation rate over time, confidence inflation rate, temporal compliance failures |

---

## Model Overrides

All four stage models are overridable at runtime without code changes:

```
INSIGHTS_STAGE1_MODEL=gemini-2.5-flash   # safe — each call is narrow
INSIGHTS_STAGE2_MODEL=gemini-2.5-flash   # test carefully on complex panels
INSIGHTS_STAGE3_MODEL=gemini-2.5-flash   # moderate — action ladders benefit from Pro reasoning
INSIGHTS_STAGE4_MODEL=gemini-2.5-flash   # low risk — critic pass is best-effort
```
