# NüHealth — Your labs, with memory.

> Your health records, your machine. Upload lab reports, track trends over time, understand what your numbers mean — PII scrubbed before any cloud call, LLM setup yours to configure.

<img width="1291" height="693" alt="image" src="https://github.com/user-attachments/assets/d53286b7-145d-4828-ac37-45c7cf7e02ad" />

---

## Why I Built NüHealth

Lab reports arrive as PDFs and paper printouts. You open them once, zoom in on the asterisked biomarker, and stuff the printout in your bag until it's frayed and gets tossed. A year later you get new results and have no idea if anything changed.

Existing tools want your data in the cloud, give you generic context that ignores your personal history, or belong to a provider who now owns an incomplete snapshot of your health. None of them know you started a new medication in March or went through a daily padel phase in Q2.

### What it does

- Extracts biomarker and imaging values from uploaded lab PDFs (or copy & paste)
- Scrubs PII before any LLM sees them and stores everything locally as files you control
- Generates cross-biomarker insights that take life events into account as context
- Applies reference ranges that account for factors generic ranges ignore — including cycle phase and age bracket

### What it is not

A diagnostic tool. A replacement for your doctor. A reason to spiral at 2am about your ferritin levels.


---

## What's in the App

**Biomarker Overview** — filterable grid across 8 clinical categories (Heart, Metabolic, Blood/CBC, Hormones, etc.), each marker showing current status, last value, and recheck reminder. Filterable by category, status, and free text.

**AI Insights** — cross-biomarker insights synthesized by the 5-stage LLM pipeline after each upload, grouped by clinical theme (hormones, metabolic, cardiovascular, etc.). Each insight includes a storyline, competing explanations, an action ladder, and a retest recommendation. See [LLM Orchestration](#llm-orchestration--ai-pipeline) for how it works.

**Fertility Tracker** — dedicated module for tracking IVF cycles: stimulation protocols, retrieval outcomes (eggs retrieved, mature, fertilized, blastocysts), medication doses, and costs. Hormone readings from each cycle phase are evaluated against IVF-specific reference ranges rather than standard population norms.

**Life Events** — log medications, supplements, fertility treatments, surgeries, and conditions with start/end dates and doses. Events render as bracket overlays directly on trend charts, so you can visually correlate a result spike with a life event without leaving the chart.

**Biomarker CMS** — full CRUD interface for the biomarker library: clinical descriptions, reference ranges, cycle-phase specificity, units. Curators can update medical copy without touching code or triggering a deploy.

**AI Eval & Traces** — configurable AI behavior (model overrides, trace logging toggle) plus a Traces tab showing the exact system prompt, LLM response, token counts, and latency for every stage of every insights run. Observability built into the UI.

---

## Product Decisions That Shaped the Build

**Biomarker clustering**. Panels are read in proven clinical groupings. TSH alone misses thyroid conversion problems (needs Free T3/T4). Serum iron without ferritin hides depleted stores. LDL without ApoB underestimates cardiovascular risk

**Cycle-aware reference ranges for women**. Reproductive hormones (LH, FSH, Progesterone, Oestradiol, AMH) have phase-dependent norms. NüHealth uses Endocrine Society phase-specific bands, not a single flattened "female" average.

**Local-first privacy**. PII is scrubbed before any cloud call. Scanned PDFs clear a local model first; you approve before anything leaves your device. Records live in a SQLite file you own.

**Immutable records**. Results lock after save. Re-uploads never overwrite past readings. Retroactive edits would just be lying to your future self.

---

## LLM Orchestration & AI Pipeline

### Extraction Pipeline

Converts a lab report PDF or image into structured biomarker values. Designed as a cost-optimized, privacy-preserving fallback chain:

```
Text PDF
  └─► Stage 1: Deterministic regex parser (lib/pdfParser.ts)

  └─► Stage 2: LLM vision
        [Your preferred LLM]
        PII scrubbed from text before send.
  └─► Stage 3: Local Ollama (llama3.2)
        Runs entirely on-device. No data leaves the machine.

Scanned PDF / Image
  └─► LLM Vision 
        Local Ollama PII scan runs first. User consent gate before cloud send.
```



### AI Insights Agent Orchestration

After results are saved, a 5-stage orchestration synthesizes clinical insights. Entry point: `lib/insights.ts`. See [docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md) for full detail.

**Agent 0 — PII scrub** (`lib/piiScrubber.ts`): Strips all patient-identifying fields before any data is sent to a cloud LLM. Runs unconditionally on every pipeline invocation.

**Agent 1 — Per-pattern narrator**: A deterministic pattern detector (`lib/patterns.ts`) first identifies which clinical patterns are present in the data (e.g. `iron_depletion`, `thyroid_axis`, `pcos_androgen`). One LLM call per pattern, all running in parallel. The LLM narrates the pattern it was handed — it cannot invent new ones. Confidence is clamped post-parse to never exceed the detector's `baseStrength`.

**Agent 2 — Cross-system synthesizer**: Receives all Stage 1 narratives plus a biological relationship map (30+ axes, temporal compatibility matrix). Looks for cross-pattern signals no individual narrator can see — e.g. insulin resistance suppressing SHBG, amplifying androgen effect.

**Agent 3 — Action planner** (single LLM call): Builds a prioritized action ladder per pattern: `doNow`, `discussWithDoctor`, `recheck`, `avoid`, `escalateIf`. Mandatory sweep of life events (don't re-recommend something the user is already taking) and conflict hints (contraindications).

**Agent 4 — Clinical critic** (best-effort, never blocks): Validates the assembled output for guardrail violations: "root cause" language, diagnosis verbs ("you have X"), invented pattern IDs, confidence inflation, temporal consistency. Violations are logged; corrections are applied programmatically — no new LLM text enters the final output.

**Stage 5 — Theme merge** (deterministic, no LLM): Routes all narratives and insights into clinical themes (heart/circulation, metabolic, fertility, hormones, etc.), builds a `UnifiedInsight` per theme, scores by actionability + risk + user goals + data freshness, returns the top 6.

### Eval & Observability

Every pipeline run logs token counts, latency, prompt version, and a generation UUID threading all stages. The critic stage logs every guardrail violation with the offending path and rule. Full prompt + response tracing is available (gated by a user-facing setting).

**Current gaps and the plan to close them:** stage input JSON is not yet logged; provider identity (Gemini vs Claude) is not captured per call; there's no golden dataset for regression testing. The prioritized roadmap for building a proper eval harness is documented in [docs/AI_PIPELINE.md#evaluation-gaps](./docs/AI_PIPELINE.md#evaluation-gaps).


---

## Clinical Grounding

Reference ranges come from published clinical guidelines and are calibrated starting points for context — not diagnostic thresholds. This is not a medical device.

Sources used for reference range calibration:

- **Endocrine Society Clinical Practice Guidelines** — hormone reference ranges (LH, FSH, AMH, progesterone, TSH, testosterone, SHBG)
- **American Heart Association / ACC** — lipid panel targets (ApoB, LDL, non-HDL, Lp(a))
- **USPSTF Screening Recommendations** — retest frequency guidelines
- **NIH MedlinePlus / LabCorp / Quest Diagnostics** — population reference data for general chemistry panels (CBC, metabolic, vitamins)

Cycle-phase ranges for reproductive hormones are specifically grounded in the Endocrine Society's published norms for follicular, mid-cycle, and luteal phases — not generic "female" averages.

---

## Roadmap

Items under active consideration, roughly in priority order:

- **Immunization tracking** — upload vaccine records, track boosters by antigen, flag overdue shots based on CDC/ACIP schedule
- **Apple Health integration** — cross-reference wearable data (HRV, resting HR, sleep stages, steps) with lab trends to find correlations
- **Agentic research assistant** — user-approved tool calls that look up a biomarker in PubMed, retrieve relevant abstracts, and generate a cited intervention summary. Architecture: Claude Agent SDK + MCP tools for search, summarization, and citation extraction
- **Eval dashboard** — extraction accuracy metrics by lab format (Eurofins, Quest, LabCorp), critic violation rates, confidence calibration over time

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
| [docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md) | Deep-dive: all 5 insight stages, prompt contracts, guardrails, eval gaps |
| [docs/API.md](./docs/API.md) | API reference for all 13 endpoints |
| [docs/TESTING.md](./docs/TESTING.md) | Manual QA checklist (38 test cases) |

---

*Not a medical device. Reference ranges are calibrated from published guidelines — consult a clinician for interpretation.*
