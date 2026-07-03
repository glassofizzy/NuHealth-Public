# NüHealth — Your labs, with memory.

> Your health records, your machine. Upload lab reports, track trends over time, understand what your numbers mean — PII scrubbed before any cloud call, LLM setup yours to configure.

<!-- SCREENSHOT PLACEHOLDER
Replace this comment with a screenshot or GIF of the dashboard:
![NüHealth Dashboard](docs/screenshots/dashboard.png)
Suggested shots: dashboard overview, a trend chart with 4-zone bands, the insights panel.
-->

---

## Why I Built NüHealth

Lab reports arrive as PDFs and paper printouts. You open them once, zoom in on the asterisked biomarker, and stuff the printout in your bag until it's frayed and gets tossed. A year later you get new results and have no idea if anything changed.

Existing tools want your data in the cloud, give you generic context that ignores your personal history, or belong to a provider who now owns an incomplete snapshot of your health. None of them know you started a new medication in March or went through a daily padel phase in Q2.

## What it does

- Extracts biomarker and imaging values from uploaded lab PDFs (or copy & paste)
- Scrubs PII before any LLM sees them and stores everything locally as files you control
- Generates cross-biomarker insights that take life events into account as context
- Applies reference ranges that account for factors generic ranges ignore — including cycle phase and age bracket
- Tracks health chapters — conditions, infections, allergies, MSK issues, and goals — with episode history and links to labs and treatments
- Detects treatment–biomarker interactions and contraindications inline, before you start or combine anything

## What it is not

A diagnostic tool. A replacement for your doctor. A reason to spiral at 2am about your ferritin levels.

---

## What's in the App

**Biomarker Overview** — filterable grid across 8 clinical categories (Heart, Metabolic, Blood/CBC, Hormones, etc.), each marker showing current status, last value, and recheck reminder. Filterable by category, status, and free text.

**AI Insights** — cross-biomarker insights synthesized by the 6-stage LLM pipeline after each upload, grouped by clinical theme (hormones, metabolic, cardiovascular, etc.). Each insight includes a storyline, competing explanations, an action ladder, and a retest recommendation. A Judge stage produces a per-insight confidence chip (low / moderate / high) so you can see how much weight to put on each finding. See [LLM Orchestration](#llm-orchestration--ai-pipeline) for how it works.

**Fertility Tracker** — dedicated module for tracking IVF cycles: stimulation protocols, retrieval outcomes (eggs retrieved, mature, fertilized, blastocysts), medication doses, and costs. Hormone readings from each cycle phase are evaluated against IVF-specific reference ranges rather than standard population norms.

**Health Chapters** — the evolved form of Life Events. Structured records for conditions (chronic/acute), infections (with culture and antibiotic sensitivity), musculoskeletal issues, allergies, reproductive health, and personal health goals. Each chapter tracks episodes, links to relevant biomarkers and treatments, and feeds the clinical context layer that personalizes insights. Life events (medications, supplements, surgeries, conditions) are still logged here and render as bracket overlays on trend charts, so you can visually correlate a result spike with a life event without leaving the chart.

**Treatments & Immunizations** — a unified catalog covering medications, injections, supplements, vaccines, procedures, and physio. Active and past sections, treatment groups (stacks), and outcome monitoring that tracks before/after biomarker changes per treatment. Immunizations are integrated here: vaccine records, CDC/ACIP schedule reminders, and serology-aware immunity status (titer results cross-checked against dose history). An interaction and contraindication engine surfaces personalized warnings based on your own conditions, allergies, and active treatments — not generic population flags.

**Biomarker CMS** — full CRUD interface for the biomarker library: clinical descriptions, reference ranges, cycle-phase specificity, units. Curators can update medical copy without touching code or triggering a deploy.

**AI Eval & Traces** — configurable AI behavior (model overrides, trace logging toggle) plus a Traces tab showing the exact system prompt, LLM response, token counts, latency, cost estimates, and critic guardrail violations for every stage of every insights run. Provider identity (Gemini vs Claude) is captured per call. Observability built into the UI.

**Exploratory Discovery** — a parallel async research tier that generates hypothesis-grade connections between biomarkers, treatments, symptoms, and chapters. Grounded by an evaluator gate before surfacing. These appear as a secondary band on the Insights page, clearly marked as exploratory rather than pattern-confirmed.

---

## Product Decisions That Shaped the Build

**Biomarker clustering.** Panels are read in proven clinical groupings. TSH alone misses thyroid conversion problems (needs Free T3/T4). Serum iron without ferritin hides depleted stores. LDL without ApoB underestimates cardiovascular risk.

**Cycle-aware reference ranges for women.** Reproductive hormones (LH, FSH, Progesterone, Oestradiol, AMH) have phase-dependent norms. NüHealth uses Endocrine Society phase-specific bands, not a single flattened "female" average.

**Local-first privacy.** PII is scrubbed before any cloud call. Scanned PDFs clear a local model first; you approve before anything leaves your device. Records live in a SQLite file you own.

**Immutable records.** Results lock after save. Re-uploads never overwrite past readings. Retroactive edits would just be lying to your future self.

**Entity graph linking.** Treatments, health chapters, vaccines, and biomarkers are connected via a many-to-many entity link graph rather than separate silos. A treatment can monitor specific biomarkers, treat a condition, and trigger a retest rule — all in one place. This is what makes outcome tracking and interaction detection possible without duplicating records.

**CMS-owned clinical copy.** All biomarker descriptions, reference ranges, and retest intervals live in the database and are editable via Settings → Library. No medical text is hardcoded — clinical copy can be updated without a code deploy.

**Personalized dosage, with an honest coverage map.** "What's the optimal dose?" has no single answer — it's a function of the person, their current lab state, their intent, the regimen, interactions, and the form. Rather than pretend the dosage insight considers everything, we wrote down the *complete* factor space and graded ourselves against it, tracking each gap explicitly instead of quietly ignoring it. This is the taxonomy the dosage engine (`lib/treatmentDosageInsight.ts`) is measured against:

| Group | Factor | Status |
|---|---|---|
| **Person (stable)** | Age, sex | ✅ have |
| | Life stage (pregnancy, lactation, trimester, postpartum) | ⚠️ partial (phase) |
| | Body weight / lean mass → mg/kg dosing (creatine, pediatric, vit D) | ❌ missing |
| | Genotype (MTHFR→methylfolate, G6PD→iron/C caution, VDR) | ❌ future |
| | Ethnicity / skin tone (vit D synthesis) | ❌ minor |
| | Organ function (renal eGFR, hepatic) → clearance + safe ceiling | ❌ missing (overlaps conditions) |
| **Current state (labs)** | Baseline blood level of the nutrient → repletion vs maintenance | ❌ missing — highest value, data exists |
| | Companion markers (PTH + Ca for vit D, K for Mg) | ❌ missing |
| **Intent** | Goal: prevention vs repletion vs maintenance vs therapeutic vs performance | ❌ missing as explicit axis |
| **Regimen / PK** | Max absorption per dose | ✅ have |
| | Timing, food/fat, splitting, time-to-effect | ✅ have (intake guidance) |
| | Cumulative / chronic toxicity (vs per-dose) | ⚠️ partial |
| **Interactions** | Nutrient antagonists / synergies | ✅ have |
| | Drug-induced depletion raising the requirement | ❌ missing — this is literally why statin users need more CoQ10 |
| | Nutrient ↔ drug dose interactions (vit K + warfarin) | ⚠️ partial (interaction rules) |
| **Safety** | UL, per-context UL (renal lowers it) | ✅ have (per-row upper limit) |
| **Form** | Elemental %, absorption quality, formulation | ✅ have (forms) |

The highest-value gap is *baseline blood level of the nutrient* — the data already exists as tracked biomarkers, so wiring it flips the insight from generic ("the RDA is X") to personal ("your level is low → repletion dose, not maintenance"). Keeping this map current is how the feature stays honest about what it does and doesn't yet personalize. (Full version, with schema references: REQUIREMENTS.md §28.)

---

## LLM Orchestration & AI Pipeline

### Extraction Pipeline

Converts a lab report PDF or image into structured biomarker values. Designed as a cost-optimized, privacy-preserving fallback chain:

```
Text PDF
  └─► Stage 1: Deterministic regex parser (lib/pdfParser.ts)
        Fast, zero cost, zero LLM calls. Handles Eurofins-format reports.
        If ≥1 result found → return immediately (no LLM called).
        ↓ (fallback: 0 results)
  └─► Stage 2: Cloud LLM vision
        [Your preferred LLM]
        PII scrubbed from text before send.
        ↓ (fallback: no cloud configured)
  └─► Stage 3: Local Ollama (llama3.2)
        Runs entirely on-device. No data leaves the machine.

Scanned PDF / Image
  └─► LLM Vision (Gemini → Claude → Ollama llama3.2-vision)
        Local Ollama PII scan runs first. User consent gate before cloud send.
        Regex parser is never used — images require vision, not text extraction.
```

### AI Insights Pipeline

After results are saved, a 6-stage orchestration synthesizes clinical insights. Entry point: `lib/insights.ts`. See [docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md) for full detail.

**Stage 0 — PII scrub** (`lib/piiScrubber.ts`): Strips all patient-identifying fields before any data is sent to a cloud LLM. Runs unconditionally on every pipeline invocation.

**Stage 1 — Per-pattern narrator:** A deterministic pattern detector (`lib/patterns.ts`) first identifies which clinical patterns are present in the data (e.g. `iron_depletion`, `thyroid_axis`, `pcos_androgen`). One LLM call per pattern, all running in parallel. The LLM narrates the pattern it was handed — it cannot invent new ones. Confidence is clamped post-parse to never exceed the detector's `baseStrength`.

**Stage 2 — Cross-system synthesizer:** Receives all Stage 1 narratives plus a biological relationship map (30+ axes, temporal compatibility matrix). Two parallel calls: one reasons across the full pattern set for cross-system signals (e.g. insulin resistance suppressing SHBG, amplifying androgen effect); the other produces deterministic mechanical readouts (correlations, guardrails, system navigation) and degrades gracefully if it fails.

**Stage 3 — Action planner** (single LLM call): Builds a prioritized action ladder per pattern: `doNow`, `discussWithDoctor`, `recheck`, `avoid`, `escalateIf`. Mandatory sweep of life events (don't re-recommend something the user is already taking) and conflict hints (contraindications).

**Stage 4 — Clinical critic** (best-effort, never blocks): Validates the assembled output for guardrail violations: "root cause" language, diagnosis verbs ("you have X"), invented pattern IDs, confidence inflation, temporal consistency. Violations are logged; corrections are applied programmatically — no new LLM text enters the final output.

**Stage 5 — Theme merge** (deterministic, no LLM): Routes all narratives and insights into clinical themes (heart/circulation, metabolic, fertility, hormones, etc.), builds a `UnifiedInsight` per theme, scores by actionability + risk + user goals + data freshness, returns the top 6.

**Stage 6 — LLM Judge** (best-effort, user-facing): Scores the assembled output against a rubric: coverage of detected patterns, clinical register safety (no diagnosis language, appropriate hedging), confidence calibration (are chips set appropriately for data quality?), and graceful sparsity (does it acknowledge what's missing?). Produces per-insight confidence chips (low / moderate / high) with a one-sentence rationale. The judge never raises confidence, only downgrades. Scores are stored for eval tracking.

**Tier 2 — Exploratory Discovery** (separate async pipeline): Runs after the main report saves. Five research lenses (treatment↔biomarker, symptom↔chapter, cross-system, safety, protective/longevity) generate hypothesis-grade connections grounded by an evaluator gate. Results blend into the Insights page as a non-blocking secondary band, clearly distinguished from pattern-confirmed findings.

### Eval & Observability

Every pipeline run logs token counts, latency, prompt version, provider identity (Gemini vs Claude), reasoning token counts, cost estimates, and a generation UUID threading all stages. The critic stage logs every guardrail violation with the offending path and rule. Full prompt + response tracing is available in Settings → AI & Traces (gated by a user-facing toggle).

**Current observability shipped:** stage input JSON logging, provider identity per call, reasoning token counts, cost estimates in UI, critic violation log. **Remaining gaps:** no golden dataset for extraction accuracy regression; confidence calibration over time not yet charted.

---

## Clinical Grounding

Reference ranges come from published clinical guidelines and are calibrated starting points for context — not diagnostic thresholds. This is not a medical device.

Sources used for reference range calibration:

- **Endocrine Society Clinical Practice Guidelines** — hormone reference ranges (LH, FSH, AMH, progesterone, TSH, testosterone, SHBG)
- **American Heart Association / ACC** — lipid panel targets (ApoB, LDL, non-HDL, Lp(a))
- **USPSTF Screening Recommendations** — retest frequency guidelines
- **NIH MedlinePlus / LabCorp / Quest Diagnostics** — population reference data for general chemistry panels (CBC, metabolic, vitamins)
- **Published reproductive endocrinology norms** — IVF stimulation protocol reference ranges for E2, LH, Progesterone, and FSH during controlled ovarian hyperstimulation, separate from standard cycle-phase bands
- **Clinical contraindication guidelines** — interaction rules (drug–condition flags, allergy-triggered vaccine contraindications) seeded from published sources and curated via Settings → Library

Cycle-phase ranges for reproductive hormones are specifically grounded in the Endocrine Society's published norms for follicular, mid-cycle, and luteal phases — not generic "female" averages.

---

## Roadmap

### Shipped

- ✅ **Generalized Treatments** — expanded from immunizations only to a unified catalog covering medications, injections, supplements, vaccines, procedures, and physio. Active/past sections, treatment stacks, and deep-linkable drawers.
- ✅ **Contraindication & interaction engine** — personalized prewarning based on your own conditions, allergies, and active treatments. Drug–condition flags, allergy-triggered vaccine contraindications, and biomarker-level conflict hints.
- ✅ **Health Chapters** — Life Events refactored into structured chapters: conditions, infections (with culture/sensitivity), MSK, allergies, reproductive health, goals. Episodes, cross-links to biomarkers and treatments, and bracket overlays on trend charts.
- ✅ **Immunization tracking** — vaccine records, CDC/ACIP schedule reminders, serology-aware immunity status (titer cross-check), certificate PDF extraction, and contraindication rules — fully integrated into the Treatments module.
- ✅ **AI Insights pipeline rethink & refactor** — redesigned from a 5-stage to a 6-stage pipeline with a deterministic pattern detector seeding all LLM calls, a Judge stage for confidence calibration, a parallel cross-system synthesizer, and a Tier-2 Exploratory Discovery layer. Structured JSON outputs for every stage. Full trace observability baked into the UI.
- ✅ **Eval & Observability** — Traces tab in Settings showing token counts, latency, model fallback, cost estimates, critic violation log, and per-stage prompt + response (gated by user setting).

### Up Next

- **Apple Health integration** — cross-reference wearable data (HRV, resting HR, sleep stages, steps) with lab trends to find correlations
- **Agentic research assistant** — user-approved tool calls that look up a biomarker in PubMed, retrieve relevant abstracts, and generate a cited intervention summary. Architecture: Claude Agent SDK + MCP tools. *(Exploratory Discovery tier is shipped; live PubMed retrieval is the remaining piece.)*
- **Eval dashboard** — extraction accuracy metrics by lab format (Eurofins, Quest, LabCorp), confidence calibration over time, CSV audit export. *(Traces tab is shipped; structured accuracy benchmarking is next.)*

---

## Setup

**Prerequisites:** Node.js 20+

**For cloud AI (recommended):** Set `GOOGLE_CLOUD_PROJECT` (Vertex AI / Gemini) and/or `ANTHROPIC_API_KEY` (Claude). At least one must be configured for the insights pipeline.

**For fully local operation:** Install [Ollama](https://ollama.ai):

```bash
ollama serve
ollama pull llama3.2          # text PDF extraction
ollama pull llama3.2-vision   # image/scanned PDF extraction
```

**Install and run:**

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. The SQLite database is created automatically on first request.

**Optional env vars:**

| Variable | Default | Purpose |
|---|---|---|
| `GOOGLE_CLOUD_PROJECT` | — | Enables Gemini (primary LLM) |
| `ANTHROPIC_API_KEY` | — | Enables Claude (fallback LLM) |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server URL |
| `OLLAMA_MODEL` | `llama3.2-vision` | Vision model for image reports |
| `OLLAMA_TEXT_MODEL` | `llama3.2` | Text model for PDF reports |

---

## Documentation

| Doc | Contents |
|---|---|
| [docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md) | Deep-dive: all 6 insight stages, prompt contracts, guardrails, eval gaps |
| [docs/API.md](./docs/API.md) | API reference for all endpoints |
| [docs/TESTING.md](./docs/TESTING.md) | Manual QA checklist |

---

*Not a medical device. Reference ranges are calibrated from published guidelines — consult a clinician for interpretation.*
