# NüHealth — Personal Biomarker Tracker

> Your health records, your machine. Upload lab reports, track trends over time, understand what your numbers mean — PII scrubbed before any cloud call, LLM setup yours to configure.

<!-- SCREENSHOT PLACEHOLDER
Replace this comment with a screenshot or GIF of the dashboard:
![NüHealth Dashboard](docs/screenshots/dashboard.png)
Suggested shots: dashboard overview, a trend chart with 4-zone bands, the insights panel.
-->

---

## Why I Built This

Lab reports arrive as PDFs in email. Most people open them once, see a wall of numbers, and file them away. There's no trend view, no context for what the values mean relative to *your* history, and no way to correlate a result with a life event (a medication you started, a cycle phase, a stressful month).

Existing consumer tools are cloud-dependent (a privacy risk for medical data), too generic to be useful (no cycle-aware reference ranges, no life events), or tied to a specific provider who then owns your partial data.

The design hypothesis: an extraction-first app built around data ownership — your records as a local file you control, PII scrubbed before any LLM sees them, no account required — can make longitudinal health tracking low-friction enough to actually use. Upload a PDF → review the extracted values → see your trends in context.

---

## What's in the App

**Biomarker Overview** — filterable grid across 8 clinical categories (Heart, Metabolic, Blood/CBC, Hormones, etc.), each marker showing current status, last value, and a sparkline trend preview. Filterable by category, status, and free text.

**Trends** — per-marker SVG trend chart with 4-zone color bands, life-event bracket overlays, date range presets, and a range bar showing current position across optimal/borderline/warning/high-risk zones. Phase-aware: hormone charts shift their reference bands based on the cycle phase tagged at each reading. *The primary analytical view; Dashboard is a work in progress.*

**AI Insights** — cross-biomarker insights synthesized by the 5-stage LLM pipeline after each upload, grouped by clinical theme (hormones, metabolic, cardiovascular, etc.). Each insight includes a storyline, competing explanations, an action ladder, and a retest recommendation. See [LLM Orchestration](#llm-orchestration--ai-pipeline) for how it works.

**IVF Tracker** — dedicated module for tracking IVF cycles: stimulation protocols, retrieval outcomes (eggs retrieved, mature, fertilized, blastocysts), medication doses, and costs. Hormone readings from each cycle phase are evaluated against IVF-specific reference ranges rather than standard population norms.

**Life Events** — log medications, supplements, fertility treatments, surgeries, and conditions with start/end dates and doses. Events render as bracket overlays directly on trend charts, so you can visually correlate a result spike with a life event without leaving the chart.

**Settings — Biomarker CMS** — full CRUD interface for the biomarker library: clinical descriptions, reference ranges, cycle-phase specificity, units. Curators can update medical copy without touching code or triggering a deploy.

**Settings — Health Context** — personal profile (age, sex, cycle phase, fertility goal, known conditions) that feeds directly into the AI insights prompts to personalize pattern detection and action planning.

**Settings — AI & Traces** — configurable AI behavior (model overrides, trace logging toggle) plus a Traces tab showing the exact system prompt, LLM response, token counts, and latency for every stage of every insights run. Observability built into the UI, not just server logs.

**Dashboard** — summary counts of optimal/borderline/out-of-range markers, hero cards for 6 key markers (ApoB, LDL, HbA1c, CRP, Ferritin, Vitamin D), and a "needs attention" panel with sparklines. Currently underdeveloped — planned rebuild as the primary entry point with longitudinal summary and trend velocity.

---

## Product Decisions That Shaped the Build

Each was a deliberate product choice.

**Snapshot semantics.** Test results are immutable after save. A re-upload never overwrites a past reading. Health decisions are made at a point in time — retroactive mutation would falsify the historical record. Schema migrations are similarly constrained: they never touch the `test_results` table.

**Cycle-aware reference ranges.** Reproductive hormones (LH, FSH, Progesterone, Oestradiol, AMH) have phase-dependent reference bands. Most consumer tools use a single "female" range. NüHealth stores phase-specific rows in `reference_ranges` and resolves them at query time — so a mid-cycle LH reading is evaluated against mid-cycle norms, not a flattened average. Grounded in Endocrine Society guidelines.

**Privacy architecture by design.** PII is scrubbed from text before any cloud LLM call (`lib/piiScrubber.ts`). For images and scanned PDFs, a local Ollama model runs a PII detection scan first — the user reviews the result and decides whether to proceed before anything is sent to a cloud API. Your records are stored as a local SQLite file you own and control; no account, no cloud sync, no vendor holding your partial data.

**CMS-owned clinical copy.** There are no hardcoded tooltip maps. Every biomarker description is edited through a CMS interface in Settings → Library. Code never embeds medical text — which means clinicians or curators can update copy without a deploy.

**JTBD-driven requirements process.** The full specification is in [REQUIREMENTS.md](./REQUIREMENTS.md), written in Jobs-to-be-Done format before implementation. Each feature section leads with the user job, not the implementation task. Updated after every sprint to stay in sync with the code.

---

## LLM Orchestration & AI Pipeline

This is the technical core of the project. There are two distinct AI-powered flows.

### Extraction Pipeline

Converts a lab report PDF or image into structured biomarker values. Designed as a cost-optimized, privacy-preserving fallback chain:

```
Text PDF
  └─► Stage 1: Deterministic regex parser (lib/pdfParser.ts)
        Fast, zero cost, zero LLM calls. Handles Eurofins-format reports.
        If ≥1 result found → return immediately.
        ↓ (fallback: 0 results)
  └─► Stage 2: Cloud LLM vision
        Gemini 2.5 Flash (preferred) → Claude Sonnet 4.6 (fallback)
        PII scrubbed from text before send.
        ↓ (fallback: no cloud configured)
  └─► Stage 3: Local Ollama (llama3.2)
        Runs entirely on-device. No data leaves the machine.

Scanned PDF / Image
  └─► Gemini Vision → Claude Vision → Ollama llama3.2-vision → 503
        Local Ollama PII scan runs first. User consent gate before cloud send.
```

The deterministic parser handles the majority of real-world Eurofins PDFs without touching an LLM at all. The LLM stages exist for edge cases and non-standard formats.

### AI Insights Pipeline

After results are saved, a 5-stage pipeline synthesizes clinical insights. Entry point: `lib/insights.ts`. See [docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md) for full detail.

**Stage 0 — PII scrub** (`lib/piiScrubber.ts`): Strips all patient-identifying fields before any data is sent to a cloud LLM. Runs unconditionally on every pipeline invocation.

**Stage 1 — Per-pattern narrator** (parallel LLM calls): A deterministic pattern detector (`lib/patterns.ts`) first identifies which clinical patterns are present in the data (e.g. `iron_depletion`, `thyroid_axis`, `pcos_androgen`). One LLM call per pattern, all running in parallel. The LLM narrates the pattern it was handed — it cannot invent new ones. Confidence is clamped post-parse to never exceed the detector's `baseStrength`.

**Stage 2 — Cross-system synthesizer** (single LLM call): Receives all Stage 1 narratives plus a biological relationship map (30+ axes, temporal compatibility matrix). Looks for cross-pattern signals no individual narrator can see — e.g. insulin resistance suppressing SHBG, amplifying androgen effect.

**Stage 3 — Action planner** (single LLM call): Builds a prioritized action ladder per pattern: `doNow`, `discussWithDoctor`, `recheck`, `avoid`, `escalateIf`. Mandatory sweep of life events (don't re-recommend something the user is already taking) and conflict hints (contraindications).

**Stage 4 — Clinical critic** (best-effort, never blocks): Validates the assembled output for guardrail violations: "root cause" language, diagnosis verbs ("you have X"), invented pattern IDs, confidence inflation, temporal consistency. Violations are logged; corrections are applied programmatically — no new LLM text enters the final output.

**Stage 5 — Theme merge** (deterministic, no LLM): Routes all narratives and insights into clinical themes (heart/circulation, metabolic, fertility, hormones, etc.), builds a `UnifiedInsight` per theme, scores by actionability + risk + user goals + data freshness, returns the top 6.

**Provider routing** (`lib/aiProvider.ts`): Gemini 2.5 Flash is the primary model (Vertex AI, ADC auth). Claude Sonnet 4.6 is the automatic fallback. All four stage models are independently overridable via env vars at runtime.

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

## Tech Stack

| Layer | Choice | Why |
|---|---|---|
| Framework | Next.js 16 App Router, React 19 | RSC for data-heavy pages; client components only where interactivity is required |
| Language | TypeScript 5 | Strict mode throughout |
| Database | SQLite via `better-sqlite3` | Synchronous, single-file, no server process — right for a local-first app |
| AI (text insights) | Gemini 2.5 Flash → Claude Sonnet 4.6 → Ollama llama3.2 | Cost-tiered fallback chain |
| AI (vision/images) | Gemini Vision → Claude Vision → Ollama llama3.2-vision | Same pattern; local fallback keeps PII on-device |
| PDF parsing | `pdf-parse` v1.1.1 | v1 embeds pdfjs with workers disabled — Turbopack compatible |
| Image scrubbing | `sharp` | EXIF stripping before any storage |
| Charts | Hand-rolled SVG | Full control over zone rendering and life-event overlays |
| Styling | Global CSS + oklch tokens | No Tailwind, no CSS-in-JS |


**Built without:** chart library, Tailwind, ORM, auth service, telemetry. Each omission was intentional — the goal was a maintainable codebase with no framework opinions about data layout or styling.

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
| [REQUIREMENTS.md](./REQUIREMENTS.md) | Full JTBD-format specification — kept in sync with the code |
| [docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md) | Deep-dive: all 5 insight stages, prompt contracts, guardrails, eval gaps |
| [docs/API.md](./docs/API.md) | API reference for all 13 endpoints |
| [docs/TESTING.md](./docs/TESTING.md) | Manual QA checklist (38 test cases) |
| [architecture.html](./architecture.html) | Interactive system architecture diagram |

---

*Not a medical device. Reference ranges are calibrated from published guidelines — consult a clinician for interpretation.*
