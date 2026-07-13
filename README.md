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

**Biomarker Overview** — filterable grid across clinical categories (Heart, Metabolic, Blood/CBC, Hormones, Imaging, and more), each marker showing current status, last value, and a recheck stamp once a reading goes stale. Filterable by category, status, and free text. Categories and markers are themselves editable, so the library grows with your labs instead of being capped by a fixed taxonomy.

**AI Insights** — cross-biomarker insights synthesized by the 6-stage LLM pipeline after each upload, grouped by clinical theme (hormones, metabolic, cardiovascular, etc.). Each insight includes a storyline, competing explanations, an action ladder, and a retest recommendation. A Judge stage produces a per-insight confidence chip (low / moderate / high) so you can see how much weight to put on each finding. See [LLM Orchestration](#llm-orchestration--ai-pipeline) for how it works.

**Fertility Tracker** — dedicated module for tracking IVF cycles: stimulation protocols, retrieval outcomes (eggs retrieved, mature, fertilized, blastocysts), medication doses, and costs. Hormone readings from each cycle phase are evaluated against IVF-specific reference ranges rather than standard population norms.

**Health Chapters** — the evolved form of Life Events. Structured records for conditions (chronic/acute), infections, musculoskeletal issues, allergies, reproductive health, and personal health goals. Each chapter tracks episodes, links to relevant biomarkers and treatments, and feeds the clinical context layer that personalizes insights. Life events (medications, supplements, surgeries, conditions) are still logged here and render as bracket overlays on trend charts, so you can visually correlate a result spike with a life event without leaving the chart.

Infections go deeper than a label: NüHealth extracts the cultured organism and the full per-antibiotic sensitivity panel from a lab report, renders it with colour-coded S/I/R chips, and **feeds the resistance profile back into the interaction engine** — so if you're later prescribed an antibiotic your own culture tested resistant to, the app tells you before you take it.

**Imaging & Scan Findings** — structural markers are first-class biomarkers, not attachments. Endometrial thickness, uterine and ovarian volume, fibroids, and endometrioma are extracted from ultrasound reports and tracked *per lesion* — so an individual fibroid gets its own trend line, and "is it growing?" becomes a chart instead of a memory exercise.

**Treatments & Immunizations** — a unified catalog covering medications, injections, supplements, vaccines, procedures, and physio. Active and past sections, treatment groups (stacks), and outcome monitoring that tracks before/after biomarker changes per treatment. Immunizations are integrated here: vaccine records, CDC/ACIP schedule reminders, and serology-aware immunity status (titer results cross-checked against dose history). An interaction and contraindication engine surfaces personalized warnings based on your own conditions, allergies, and active treatments — not generic population flags.

**Treatment Explorer** — research a treatment *before* it touches your record. A "Just exploring" mode on the add-treatment form runs a candidate against your own conditions, active treatments, and current biomarker values: deterministic safety checks (interaction rules, dose vs. published upper limits, how fresh the relevant labs are) return instantly, while a background research-then-evaluate AI pipeline produces a cited "what to watch out for" report — interactions with what you already take, biomarkers to baseline or recheck, symptoms that would matter, and questions to bring to your doctor, each with a confidence level and source links. Candidates live in a separate "Treatments you're considering" band and are never mixed into your record until you explicitly add them.

**Personalized Dosage** — "is this dose right *for me*?" is a different question from "what does the label say", and it's the one the app answers. Dose guidance is computed against your sex, age and life stage, your latest biomarker values, active conditions and treatments, goals, and logged side effects. A dose number-line puts the well-documented range, your RDA, the published upper limit, and your actual dose on a single axis — and turns red when you're over it. It handles the cases that break naive dosing tables: magnesium, where the tolerable upper limit sits *below* the RDA, and compounds like creatine that have no RDA at all.

**Doctor Prep Packet** — a printable one-page clinical handoff: your top patterns, an out-of-range table, notable trend changes, active symptoms, everything you're currently taking, and a prioritized list of questions to ask. The thing you actually wish you'd had in the room.

**Reference Libraries** — five curated libraries back the whole app: Biomarkers, Medications & Injections, Supplements, Procedures & Therapy, and Vaccines. Each holds the clinical copy — indications, dosing guidelines, interactions, contraindications, side effects, monitoring — editable without touching code or triggering a deploy.

They're populated by an **AI-drafts → human-approves** pipeline: an LLM drafts the clinical content grounded via web search, and it lands *unreviewed*. Nothing unreviewed reaches the user or the interaction engine until a curator approves it. Approving a supplement entry auto-generates its interaction rules — which themselves land unreviewed, for a second pass. The model is a research assistant here, never the last word.

**Supplement Product Import** — paste an iHerb, Amazon, or manufacturer URL into the add-supplement form and the server parses the page's Supplement Facts panel, capturing the *elemental* dose separately from the compound weight wherever the label distinguishes them — the difference between "Calcium Citrate 1200 mg" and how much calcium you're actually taking. Retailer bot-walls are handled by a tiered fetch (direct → server-side → label image), and anything prefilled this way is flagged as web-sourced so you double-check it.

**Your Data, Portable** — records live in a SQLite file you own. A full JSON export dumps every table on demand, backups are one click, and the database automatically snapshots itself before any schema migration — where a *failed snapshot aborts the migration entirely*, because nothing should ever mutate data it couldn't back up first.

**AI Eval & Traces** — configurable AI behavior (model overrides, trace logging toggle) plus a Traces tab showing the exact system prompt, LLM response, token counts, latency, cost estimates, and critic guardrail violations for every stage of every insights run. Provider identity (Gemini vs Claude) is captured per call. Observability built into the UI.

**Exploratory Discovery** — a parallel async research tier that generates hypothesis-grade connections between biomarkers, treatments, symptoms, and chapters. Grounded by an evaluator gate before surfacing. These appear as a secondary band on the Insights page, clearly marked as exploratory rather than pattern-confirmed.

---

## Product Decisions That Shaped the Build

**Biomarker clustering.** Panels are read in proven clinical groupings. TSH alone misses thyroid conversion problems (needs Free T3/T4). Serum iron without ferritin hides depleted stores. LDL without ApoB underestimates cardiovascular risk.

**Cycle-aware reference ranges for women.** Reproductive hormones (LH, FSH, Progesterone, Oestradiol, AMH) have phase-dependent norms. NüHealth uses Endocrine Society phase-specific bands, not a single flattened "female" average.

**Freshness is a signal, not a timestamp.** Every biomarker carries a volatility class — CRP moves in weeks, AMH in years — so "recent" means something different per marker. Results are labelled *Current* or *Outdated* on that basis, and the AI is held to it: it **downgrades its own confidence when reasoning from stale markers, and refuses to correlate two markers whose timestamps aren't compatible.** A cholesterol reading from 2023 and a CRP from last week do not get to tell a story together.

**Local-first privacy.** PII is scrubbed before any cloud call. Scanned PDFs clear a local model first; you approve before anything leaves your device. Records live in a SQLite file you own.

**Immutable records.** Results lock after save. Re-uploads never overwrite past readings. Retroactive edits would just be lying to your future self.

**Entity graph linking.** Treatments, health chapters, vaccines, and biomarkers are connected via a many-to-many entity link graph rather than separate silos. A treatment can monitor specific biomarkers, treat a condition, and trigger a retest rule — all in one place. This is what makes outcome tracking and interaction detection possible without duplicating records.

**CMS-owned clinical copy.** All biomarker descriptions, reference ranges, and retest intervals live in the database and are editable via Settings → Library. No medical text is hardcoded — clinical copy can be updated without a code deploy.

**AI drafts, humans approve.** Every piece of generated clinical copy lands in a review queue before it can reach a user or fire a warning. The model is fast and well-read; it is not accountable. A person still signs off.

**An honest map of what isn't personalized yet.** "What's the optimal dose?" has no single answer — it's a function of the person, their current lab state, their intent, the regimen, interactions, and the form. Rather than let the dosage engine imply it considers all of that, we wrote down the *complete* factor space and graded ourselves against it.

Today it personalizes on **age and sex, life stage, max absorption per dose, timing and food/fat interactions, nutrient antagonists and synergies, upper limits, and formulation** (elemental percentage, absorption quality).

It does **not** yet account for body weight (mg/kg dosing), organ function, genotype, or — the highest-value gap by a distance — **your baseline blood level of the nutrient itself.** That data already exists as tracked biomarkers, so wiring it flips the insight from generic ("the RDA is X") to personal ("your level is low → this is a repletion dose, not a maintenance one"). Writing the gap down, rather than quietly rounding up to "personalized", is how the feature stays honest. Full audited taxonomy: `REQUIREMENTS.md` §28.

---

## Architecture

Single-process Next.js App Router app over a synchronous SQLite file. No ORM, no background job queue, no chart library, no external service other than the LLM provider — the entire product runs on the user's machine, and there are exactly four outbound network calls in the codebase.

The load-bearing idea is the split inside `lib/`: **deterministic engines decide *what is true*, and the AI harness only decides *how to say it*.** Pattern detection, interaction rules, derived biomarkers, and reference-range resolution are plain TypeScript with zero LLM calls. The model is handed a pattern it did not choose and is not allowed to invent new ones.

```mermaid
flowchart LR
    subgraph ui["UI — Next.js App Router"]
        pages["Pages<br/>/ · /biomarkers · /trends · /insights<br/>/treatments · /health-chapters · /ivf"]
        upload["Upload surfaces<br/>useDocumentExtraction hook<br/>PiiConsentGate · GeminiAuthPrompt"]
        settings["Settings<br/>health-profile · library<br/>documents · data-ai + traces"]
    end

    subgraph api["API — app/api/** · ~95 route handlers"]
        r_ingest["Ingest<br/>/upload · /extract<br/>/reports · /results"]
        r_domain["Domain<br/>/treatments · /health-chapters<br/>/ivf · /vaccinations · /observations"]
        r_cms["CMS<br/>/cms/biomarkers · /drug-library<br/>/supplement-library · /procedure-library"]
        r_ai["AI<br/>/insights · /insights/discover<br/>/treatments/explore · /traces · /settings"]
    end

    subgraph lib["lib/ — domain logic, framework-free"]
        extract["Ingest &amp; extraction<br/>extractDocument · privacy · piiScrubber<br/>piiVisionScan · pdfParser"]
        engines["<b>Deterministic engines — ZERO LLM</b><br/>patterns · relationshipAxes · interactionEngine<br/>derivedBiomarkers · freshness · retestEngine"]
        harness["<b>AI harness — see next diagram</b><br/>insights · discovery/* · treatmentExplorer<br/>drug / supplement / procedure LibraryEnrich"]
        adapters["DB adapters<br/>db.ts · treatmentDb · healthChapterDb<br/>vaccineDb · discoveryDb · interactionDb"]
    end

    subgraph aip["LLM boundary + observability"]
        provider["<b>lib/aiProvider.ts — the single LLM funnel</b><br/>callLLM · callLLMVision<br/>Gemini preferred → Claude fallback → 503"]
        tracer["insightTracer + llmCost<br/>onMetrics fires on every call<br/>tokens · latency · provider · cost"]
    end

    subgraph store["Local storage — the entire product state"]
        db[("data/biomarkers.db<br/>better-sqlite3 · synchronous<br/>schema v62 · user_version-gated migrations<br/>auto-snapshot before every migration")]
        disk[("data/uploads/<br/>SHA-256 filenames · EXIF stripped<br/>original filenames never touch disk")]
    end

    subgraph ext["Model providers — the complete outbound list"]
        gemini{{"Vertex AI — Gemini<br/>GOOGLE_CLOUD_PROJECT"}}
        claude{{"Anthropic — Claude<br/>ANTHROPIC_API_KEY"}}
        ollama{{"Ollama @ localhost:11434<br/>on-device — not egress"}}
    end

    pages --> r_domain
    pages --> r_ai
    upload --> r_ingest
    settings --> r_cms
    settings --> r_ai

    r_ingest --> extract
    r_domain --> engines
    r_cms --> adapters
    r_ai --> harness

    engines --> harness
    engines --> adapters
    harness --> adapters
    adapters --> db
    extract --> disk
    extract --> provider
    harness --> provider

    provider --> tracer
    tracer --> db
    provider --> gemini
    provider -.->|"non-auth failure:<br/>quota · network · parse"| claude
    extract -.->|"no cloud provider configured"| ollama
```

**Boundaries worth naming.** PII is scrubbed from text before any cloud call, and images hit a consent gate — a local vision model lists the fields it can see, and the user decides whether to send. `app_settings` is a singleton row holding every LLM prompt in the system, so prompts are edited in the UI rather than redeployed. The only non-LLM egress is the Treatment Explorer's product-URL import, which fetches a page the user explicitly pasted.

---

## LLM Orchestration & AI Pipeline

### Extraction Pipeline

Converts a lab report PDF or image into structured biomarker values. **LLM-first for every input** — the deterministic parser is a fallback, not a first pass:

```
Any input (PDF, image, or pasted text) → lib/extractDocument.ts extractStructured()

Pasted text / text PDF
  └─► Stage 1: Cloud LLM  (Gemini → Claude)
        PII scrubbed from the text before send (lib/piiScrubber.ts).
        ↓ (fallback: LLM threw, unparseable, or returned 0 rows)
  └─► Stage 2: Deterministic regex parser (lib/pdfParser.ts)
        Zero cost, zero LLM calls. Handles Eurofins-format reports.
        This is the ONLY path on which the regex parser runs.

Scanned PDF / Image
  └─► Consent gate FIRST (lib/piiVisionScan.ts, local Ollama vision)
        Lists the PII it can see, or warns generically if it can't verify.
        User decides whether to proceed. No silent cloud send.
        ↓ (on consent)
  └─► Cloud LLM vision on the ORIGINAL bytes  (Gemini → Claude)
        No OCR anywhere in the pipeline — the model reads the pixels.
        Regex parser is never reached; images have no text layer to parse.

No cloud provider configured at all
  └─► Local Ollama (llama3.2 / llama3.2-vision) — nothing leaves the machine.
```

### AI Insights Pipeline

After results are saved, a 6-stage orchestration synthesizes clinical insights. Entry point: `lib/insights.ts`. See [docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md) for full detail.

The harness is built around three rules: **the model narrates, it never detects** (candidate patterns come from deterministic code); **failure degrades, it doesn't cascade** (only two stages are fatal — everything downstream is best-effort and ships a partial result rather than nothing); and **confidence only ever goes down** (the critic and the judge can lower a claim's confidence, never raise it above what the detector's `baseStrength` allows).

```mermaid
flowchart TB
    trigger["POST /api/reports — a report is saved"]

    subgraph pre["Pre-flight — deterministic, zero LLM calls"]
        direction LR
        ctx["buildClinicalContext — lib/patterns.ts<br/>results · ranges · cycle phase · symptoms<br/>profile · chapters · active treatments"]
        det["<b>detectPatterns → N candidates</b><br/>detectGuardrails · computeActiveAxes<br/>spineConflictHints ← interactionEngine"]
        ctx --> det
    end

    subgraph insights["Tier-1 Insights — lib/insights.ts · synchronous"]
        s1["<b>Stage 1 · Per-pattern narrator</b><br/>N PARALLEL calls — one per pattern<br/>narrates the pattern it was handed; cannot invent one<br/><i>fail-soft — a failed call drops only that pattern</i>"]
        s2a["<b>Stage 2A · Cross-system synthesizer</b><br/>1 call — reasons across the whole pattern set<br/><b>FATAL — no output without it</b>"]
        s3["<b>Stage 3 · Action planner</b><br/>1 call — doNow / discuss / recheck / avoid<br/><b>FATAL</b>"]
        s2b["<b>Stage 2B · Mechanical readouts</b><br/>1 call — correlations · guardrails · nav<br/><i>fail-soft → EMPTY_DERIVED</i>"]
        asm["assembleInsightOutput"]
        s4["<b>Stage 4 · Clinical critic</b><br/>1 call — <i>best-effort</i><br/>returns CORRECTIONS ONLY, never new prose<br/>violations → insights_critic_log"]
        s5["<b>Stage 5 · mergeByTheme</b><br/><b>DETERMINISTIC — zero LLM</b><br/>route to themes · dedup · rank · take top 6"]
        s6["<b>Stage 6 · LLM judge</b><br/>1 call — <i>best-effort</i><br/>rubric + per-insight confidence chip<br/><b>DOWN-ONLY — never raises confidence</b>"]

        s1 --> s2a
        s2a --> s3
        s2a --> s2b
        s3 --> asm
        s2b --> asm
        asm --> s4 --> s5 --> s6
    end

    subgraph tier2["Tier-2 Discovery — lib/discovery/* · async"]
        lenses["<b>MAP — parallel fan-out, NOT a ReAct loop</b><br/>4–5 research lenses · 1 grounded call each<br/>treatment↔biomarker · symptom↔chapter<br/>cross-system · safety · protective<br/>no scratchpad, no iteration, no tool loop"]
        reduce["<b>REDUCE — 4 deterministic layers</b><br/>1 · suppressByTier1 — drop what patterns know<br/>2 · evaluateProposals — 1 LLM gate:<br/>grounded? register? value?<br/>3 · dedupByPair &nbsp; 4 · dedupSemantic<br/><i>every proposal gets one terminal decision</i>"]
        lenses --> reduce
    end

    provider["<b>lib/aiProvider.ts — every LLM call above goes through here</b><br/>Gemini → Claude fallback · JSON schema enforced on both<br/>onMetrics fires on every single call"]
    traces[("llm_stage_traces + llm_trace_inputs<br/>prompt · response · tokens · latency<br/>cost · provider · generationId")]
    out[("report_insights")]
    expl[("exploratory_insights<br/>+ bridged interaction_rules")]

    trigger --> ctx
    trigger -.->|"fireDiscovery — non-blocking"| lenses
    det -->|"N = 0 → empty output, exit clean"| out
    det --> s1
    s6 --> out
    reduce --> expl
    expl -.->|"blendExploratory at READ time —<br/>'Worth exploring' band, never a severity"| out

    insights -.-> provider
    tier2 -.-> provider
    provider --> traces
```

Two things the diagram is deliberately blunt about. **Tier-2 discovery is a parallel fan-out, not an agentic loop** — each lens makes exactly one search-grounded call with no scratchpad, no iteration counter, and no termination condition; the intelligence lives in the deterministic 4-layer reduce that follows, where an ungrounded or diagnosis-flavoured proposal is dropped rather than softened. And **Stage 5 is where the LLM stops** — theme merge, ranking, and the top-6 cut are plain code, so the shape of what a user finally reads is not a model decision.

Every prompt in both pipelines is CMS-editable (`resolve*Prompt()` reads an `app_settings` override, falling back to the built-in default), and the same prompts, responses, and token counts are readable back in Settings → Data & AI → Traces.

The load-bearing design choice is that **the LLM never decides what's true — only how to say it:**

- A **deterministic pattern detector** — not a model — decides which clinical patterns are present in your data. The LLM is handed a pattern and asked to narrate it. It cannot invent one, and its confidence is clamped so it can never exceed the detector's own.
- A **cross-system synthesizer** reasons across the full pattern set for connections a single-panel read would miss (insulin resistance suppressing SHBG, amplifying androgen effect), against a map of biological axes and a temporal-compatibility matrix.
- An **action planner** builds a prioritized ladder — do now, discuss with your doctor, recheck, avoid, escalate if — sweeping your life events so it never recommends something you're already taking.
- A **clinical critic** scans the assembled output for guardrail violations: diagnosis verbs ("you have X"), root-cause language, confidence inflation, invented patterns. Violations are corrected programmatically — no new model text enters the final output.
- A **judge** scores the result against a rubric and sets the per-insight confidence chip. It is only ever permitted to downgrade.

Full stage-by-stage contracts, prompt shapes, and guardrail rules: **[docs/AI_PIPELINE.md](./docs/AI_PIPELINE.md)**.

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
- ✅ **Treatment Explorer** — pre-start safety research for candidate treatments. Instant rule-based checks plus a background research → evaluator AI pipeline (grounded citations, per-item confidence, an independent review pass that drops unsupported claims). Explored candidates are kept structurally separate from the health record, with a one-click path to add one once you've decided.
- ✅ **Personalized dosage engine** — predicate-based dose guidelines matched against your live clinical context, a dose number-line chart, and an explicitly tracked coverage map of what it does and doesn't yet personalize.
- ✅ **Medication & Procedure libraries** — a drug library (indications, drug–drug interactions, boxed warnings, renal/hepatic dosing) and a procedure/therapy library, both behind the AI-drafts → human-approves review gate.

### Up Next

- **Apple Health integration** — cross-reference wearable data (HRV, resting HR, sleep stages, steps) with lab trends to find correlations
- **Baseline-aware dosing** — close the highest-value gap in the coverage map above: use your own tracked nutrient levels to tell a repletion dose apart from a maintenance one
- **Agentic research assistant** — user-approved tool calls that look up a biomarker in PubMed, retrieve relevant abstracts, and generate a cited intervention summary. Architecture: Claude Agent SDK + MCP tools. *(Exploratory Discovery tier is shipped; live PubMed retrieval is the remaining piece.)*
- **Eval dashboard** — extraction accuracy metrics by lab format (Eurofins, Quest, LabCorp), confidence calibration over time, CSV audit export. *(Traces tab is shipped; structured accuracy benchmarking is next.)*
- **Scheduled backups** — on-demand backup and automatic pre-migration snapshots ship today; unattended periodic backup is not yet wired.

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

---

*Not a medical device. Reference ranges are calibrated from published guidelines — consult a clinician for interpretation.*
