# NüHealth — API Reference

All routes are Next.js App Router API handlers under `/app/api/`. The database is SQLite via `better-sqlite3` — all operations are synchronous. Unless noted otherwise, request/response bodies are JSON.

## Conventions

A few patterns recur across many routes below; they're documented once here instead of per-route.

- **LLM provider fallback.** Every LLM-calling route follows the same contract: if no provider is configured, it returns **503**. If Gemini's local ADC credentials have expired, it returns **200** with `{ geminiAuthError: true, claudeAvailable: boolean }` instead of an error status — the client is expected to show a reauth prompt or a "Use Claude Instead" CTA and retry with `forceClaude: true`.
- **Document/image extraction pipeline.** Routes that accept an uploaded file or pasted text for LLM extraction (`/api/extract`, `/api/ivf/extract`, `/api/ivf/cycles/[id]/expenses/extract`, `/api/vaccinations/extract`) share `lib/extractDocument.ts`'s `extractStructured()`: LLM-first (vision for images/PDFs, text otherwise), a pre-cloud PII consent gate for images/scanned PDFs (returns `{ needsConsent: true, piiFields: [...] }` if the user hasn't consented yet), and JSON parsing/coercion. Plain file-storage endpoints (`/api/upload`, `/api/vaccinations/certificate`) only scrub and store bytes — they don't run extraction or gate on consent themselves.
- **Enrichment / review gate.** The Drug, Procedure, and Supplement Library each follow the same three-step lifecycle: `POST .../[id]/enrich` (LLM search + JSON mode, writes `enrichment_source: "llm"`, `enrichment_reviewed: 0`), `POST .../[id]/review` (human curation step, flips `enrichment_reviewed` to `1`), and `POST .../backfill` (bulk-enrich all unenriched entries, or all entries with `force: true`). The treatment catalog (`/api/treatments/catalog/enrich` + `/review`) follows the same shape at the catalog level.
- **Error shapes are inconsistent.** Some routes return `{ error: String(err) }` (raw exception text), others a fixed friendly message. A few `DELETE` endpoints skip existence checks entirely and return `{ ok: true }` even if nothing was deleted. This reference calls out 404s only where the code actually checks.

## Table of Contents

- [Upload & Extraction](#upload--extraction)
- [Biomarkers, Reports & Results](#biomarkers-reports--results)
- [CMS](#cms)
- [Treatments](#treatments)
- [Treatment Explorer](#treatment-explorer)
- [Drug Library](#drug-library)
- [Procedure Library](#procedure-library)
- [Supplement Library](#supplement-library)
- [Health Chapters & Related Records](#health-chapters--related-records)
- [IVF / Fertility](#ivf--fertility)
- [Vaccinations](#vaccinations)
- [Insights & Discovery](#insights--discovery)
- [Interaction Flags](#interaction-flags)
- [Traces & Observability](#traces--observability)
- [Settings, Profile, Export, Backup](#settings-profile-export-backup)
- [Admin](#admin)

---

## Upload & Extraction

### `POST /api/upload`

Store an uploaded lab-report file (PDF/image) for later extraction.

**Request:** `multipart/form-data`, field `file`.

**Response:**
```json
{ "reportId": "uuid", "filePath": "data/uploads/{hash}.txt", "duplicate": false }
```
If a file with the same content hash was already uploaded: `{ "reportId": "existing-uuid", "duplicate": true }`. **400** if no file present.

**Notes:** Calls `scrubAndStore` directly (not the full `extractStructured()` pipeline) — this route only stores and dedups by SHA-256 file hash; it does not extract or PII-gate. That happens downstream when the report is processed.

---

### `POST /api/extract`

Run biomarker extraction on a lab report — pasted text or a previously-uploaded file.

**Request:** either `{ "text": "...", "forceClaude"?: boolean, "consent"?: boolean }` (paste mode) or `{ "reportId": "uuid", "forceClaude"?: boolean, "consent"?: boolean }` (file mode).

**Response (success):**
```json
{
  "reportDate": "2024-11-15",
  "labName": "Example Lab",
  "results": [
    { "category": "Heart Health", "biomarkerName": "LDL Cholesterol", "value": 2.8, "unit": "mmol/L",
      "referenceMin": 0, "referenceMax": 3.0, "referenceText": null, "status": "normal" }
  ],
  "reportId": "uuid"
}
```
Other outcomes: `{ geminiAuthError: true, claudeAvailable }`; `{ needsConsent: true, piiFields, reportId }` (PII consent gate tripped on an image/PDF). **400** for empty text or missing `reportId`/`text`; **404** if the report/file isn't found; **503** if no LLM provider is configured (or Ollama isn't running locally); **500** otherwise.

**Notes:** `maxDuration = 300`. Text-mode also hashes/stores the pasted text and dedups against `lab_reports.file_hash`. Uses `lib/biomarkerExtract.ts`'s `extractBiomarkers` — LLM-first, with the deterministic PDF parser as a fallback only when the LLM fails or returns zero rows.

---

### `POST /api/vaccinations/certificate`

Store an uploaded vaccination certificate (image/PDF) prior to extraction.

**Request:** `multipart/form-data` field `file`, or a raw binary body with the filename in an `x-filename` header.

**Response:** `{ "fileHash": "...", "filePath": "data/uploads/..." }`. **400** `{ error: "No file" }` if nothing was provided.

**Notes:** Storage-only — calls `scrubAndStore` directly (EXIF strip, HEIC/HEIF→PNG, no OCR). No PII consent gate at this step; gating happens at extraction time (`POST /api/vaccinations/extract`).

---

### `POST /api/vaccinations/extract`

Extract structured vaccine dose data (date, brand, lot number, etc.) from a previously-stored certificate file.

**Request:** `{ "fileHash": "...", "forceClaude"?: boolean, "consent"?: boolean }`.

**Response:** `{ "doses": [...] }` on success. `{ geminiAuthError: true, claudeAvailable, doses: [] }` or `{ needsConsent: true, piiFields, doses: [] }` for those branches (still HTTP 200). **400** if `fileHash` missing; **404** if the hash doesn't resolve to a stored file; **503** if no LLM provider is configured; **500** on other failures.

**Notes:** Uses the shared `extractStructured()` pipeline (LLM-first vision, PII consent gate, Gemini→Claude fallback) with a vaccine-specific coercion step that cross-references existing vaccine catalog names. Tracing wired via `lib/insightTracer.ts` under stage `"vaccine_extraction"`.

---

### `POST /api/ivf/extract`

Extract structured IVF stimulation-cycle data (medications, labs, follicle counts, trigger shot) from an uploaded clinic document/image.

**Request:** `multipart/form-data`: `file` (required), `cycleId` (required), `forceClaude` (`"true"`/`"false"`), `consent` (`"true"`/`"false"`).

**Response:** the extracted stimulation-day fields on success. `{ geminiAuthError: true, claudeAvailable }` or `{ needsConsent: true, piiFields }` for those branches. **400** if `file`/`cycleId` missing; **404** if the cycle doesn't exist; **503** if no LLM provider configured; **500** on exception.

**Notes:** Uses the shared `extractStructured()` pipeline with a domain-specific prompt/coercion. `maxDuration = 300`.

---

### `POST /api/ivf/cycles/[id]/expenses/extract`

Extract expense/insurance-coverage line items from a pasted receipt/invoice or an uploaded file.

**Request:** either JSON `{ "text": "...", "forceClaude"?: boolean, "consent"?: boolean }`, or `multipart/form-data` with `file`, `forceClaude`, `consent` — branch chosen by `Content-Type`.

**Response:** `{ "expenses": [...], "coverage": [...] }` on success (each expense: category/name/quantity/unit/cost per unit/total amount/currency; each coverage: type/provider/amount/currency). `{ geminiAuthError: true, claudeAvailable }` or `{ needsConsent: true, piiFields }` for those branches. **404** if the cycle doesn't exist; **400** if `text`/`file` missing; **503** if no LLM provider configured; **500** `{ error: "Extraction failed", detail }` otherwise.

**Notes:** Shared `extractStructured()` pipeline. `maxDuration = 300`. Coercion drops zero/invalid amounts; currency defaults to SGD; category defaults to `"other"`.

---

## Biomarkers, Reports & Results

### `GET /api/biomarkers`

Lists all biomarkers and categories (for simple dropdowns).

**Response:** `{ biomarkers: Biomarker[], categories: Category[] }`.

### `POST /api/biomarkers`

Minimal biomarker creation (legacy path — see also the more validated `POST /api/cms/biomarkers`).

**Request:** `{ name: string, categoryId: string, unit?: string, description?: string }`.

**Response:** `{ id: "uuid" }`. No 400 validation beyond destructuring.

### `PATCH /api/biomarkers`

Partial update of name/unit/description/category by id.

**Request:** `{ id, name?, unit?, description?, categoryId? }`.

**Response:** `{ ok: true }` always — no existence check; falsy field values are skipped, not cleared.

---

### `GET /api/biomarkers/suggest`

Suggests up to 3 existing biomarkers matching a free-text name, to avoid creating duplicates during report review.

**Request:** query param `q` (required, non-empty after trim).

**Response:** `{ suggestions: [{ id, name, unit, distance, matchType: "exact"|"alias"|"fuzzy" }] }`. Empty array if nothing plausible matches.

**Notes:** Three-tier match: exact case-insensitive name → distance 0; DB/static alias lookup; fuzzy edit-distance match (top 3). Read-only.

---

### `GET /api/reports`

Lists all lab reports.

### `POST /api/reports`

Saves reviewed/extracted results for a report — the core save step after upload or manual entry.

**Request:**
```json
{
  "reportId": "uuid",
  "reportDate": "2024-11-15",
  "labName": "Example Lab",
  "cyclePhase": "Mid-cycle",
  "scanFindings": [],
  "results": [
    { "biomarkerName": "LDL Cholesterol", "categoryName": "Heart Health",
      "value": 2.8, "unit": "mmol/L", "referenceMin": 0, "referenceMax": 3.0,
      "labFlag": null, "cyclePhase": "Mid-cycle" }
  ]
}
```

**Response:** `{ ok: true }`.

**Notes:** Runs in a DB transaction. Re-savable/idempotent — deletes existing `test_results`/`report_insights` for the report before re-inserting. Resolves biomarkers via exact name → alias lookup → creates a new biomarker (queued for async LLM enrichment). Resolves categories via exact match → PDF-section-header heuristic (never creates a "ghost" category). Dedups same-report synonym collisions. Normalizes units, computes status from reference ranges. After the transaction (fire-and-forget, failures only logged): recomputes derived biomarkers, refreshes dosage/interaction alerts, saves scan findings, enriches any newly-created biomarkers via LLM, then generates report insights and runs Tier-2 discovery.

### `PATCH /api/reports`

Updates report metadata and/or bulk-sets cycle phase on its results.

**Request:** `{ reportId, reportDate?, labName?, cyclePhase? }`.

**Response:** `{ ok: true }`. No existence check on `reportId`.

---

### `POST /api/reports/new`

Creates a bare `lab_reports` row with no file, for the manual single-value lab-entry flow.

**Request:** none.

**Response:** `{ reportId }` (new uuid), `report_date` defaulted to today, no `file_path`/`file_hash`.

**Notes:** Not a document-extraction surface — exists only to give the manual-entry review page a `reportId` to attach results to.

---

### `GET /api/results`

| Query param | Returns |
|---|---|
| `?reportId=uuid` | All results for a report |
| `?biomarkerId=ldl` | Full history for one biomarker |
| *(none)* | Latest result per biomarker |

### `POST /api/results`

Manual single-result entry.

**Request:** `{ reportId, biomarkerId, value: number, cyclePhase?, cycleDay?, notes? }`.

**Response:** `{ id, status }` (`status` computed from the resolved reference range, or `null`).

**Notes:** After insert, refreshes dosage alerts and recomputes derived biomarkers (both best-effort, logged not thrown).

### `DELETE /api/results`

**Request:** `{ id: "uuid" }` (body, not query/path).

**Response:** `{ ok: true }`. Recomputes derived biomarkers afterward (a deleted reading can change which value is "latest").

---

### `POST /api/derived/recalculate`

Recomputes all derived biomarker values (e.g. BMI, WHtR, WHR, eAG) from their inputs.

**Request:** none. **Response:** `{ ok: true }`.

---

## CMS

Settings → Library CMS surface for editing biomarker metadata, categories, and panels. None of these validate a schema library (no zod) — validation is ad hoc presence checks; most mutation routes do **not** verify the referenced id exists before writing (silent no-op rather than 404). `deleteBiomarker` is the exception — it refuses (409) if the biomarker still has recorded `test_results`.

### `GET /api/cms/biomarkers`

Lists biomarkers for the CMS, optionally filtered, each annotated with `is_derived: boolean`.

**Request:** optional query param `categoryId`.

### `POST /api/cms/biomarkers`

Creates a biomarker (validated variant).

**Request:** requires `name` (non-empty) and `category_id`; other CMS fields (`unit`, `description`, `phase_dependent`, `gender_dependent`, `likely_changes`, `qualitative_expected`, etc.) optional.

**Response:** the created row, **201**. **400** if `name`/`category_id` missing, or on a `category_id` FK failure.

---

### `GET /api/cms/biomarkers/[id]`

Fetches one biomarker's full CMS record. **404** `{ error: "Not found" }` if missing.

### `PATCH /api/cms/biomarkers/[id]`

Updates whitelisted CMS fields: `name, unit, description, category_id, phase_dependent, gender_dependent, likely_changes, qualitative_expected, retest_interval_days, volatility_class`.

**Response:** `{ ok: true }`. Changing `category_id` resets `sort_order` to the end of the new category.

### `DELETE /api/cms/biomarkers/[id]`

**Response:** `{ ok: true }`. **409** if the biomarker still has recorded `test_results` (message includes the count).

---

### `GET /api/cms/biomarkers/order`

Not applicable — see `PATCH` below (no GET on this route).

### `PATCH /api/cms/biomarkers/order`

Bulk-reorders biomarkers within a category (drag-and-drop).

**Request:** `{ categoryId: string, biomarkerIds: string[] }` — must be the exact, deduplicated set of ids currently in that category.

**Response:** `{ ok: true }`. **400** with a specific message for: unknown category, wrong count, invalid/duplicate/unknown/missing biomarker id.

**Notes:** The one CMS route with thorough input validation.

---

### `GET` / `POST /api/cms/biomarkers/[id]/aliases`

`GET` lists alternate names for a biomarker (array of strings). `POST` `{ alias: string }` adds one — **201**, **400** if empty; `INSERT OR IGNORE` (duplicates are silent no-ops).

### `DELETE /api/cms/biomarkers/[id]/aliases`

`{ alias: string }` — removes the alias globally (not scoped by biomarker id, despite the path). **400** if missing. No error if the alias doesn't exist.

---

### `GET` / `POST` / `PATCH` / `DELETE /api/cms/biomarkers/[id]/correlations`

Manage "moves with"/"moves against" relationships between biomarkers.

- `GET`: array of `{ id, biomarker_id, related_id, related_name, direction: "positive"|"negative", note }`.
- `POST`: `{ relatedId, direction, note? }` — **201**, **400** if `relatedId`/`direction` missing or self-correlation. Inserts mirrored rows both directions (`INSERT OR IGNORE`).
- `PATCH`: `{ relatedId, note }` — updates the note on both mirrored rows.
- `DELETE`: `{ relatedId }` — removes both mirrored rows in a transaction.

---

### `GET` / `POST` / `DELETE /api/cms/biomarkers/[id]/panels`

Manage which test panels a biomarker belongs to.

- `GET`: array of `{ id, name, description, created_at }`.
- `POST`: `{ panelId }` — **201**, **400** if missing; `INSERT OR IGNORE`.
- `DELETE`: `{ panelId }` — **400** if missing.

---

### `GET` / `POST /api/cms/biomarkers/[id]/ranges`

Manage reference ranges (by sex, age band, cycle phase, ethnicity) for a biomarker.

- `GET`: array of range rows.
- `POST`: same fields, `id` optional (omitting always inserts a new row rather than replacing). **201**, **400** with `{ error }` on failure. Uses `INSERT OR REPLACE` under the hood.

### `PUT` / `DELETE /api/cms/biomarkers/[id]/ranges/[rangeId]`

- `PUT`: partial update from a whitelist (`ref_min, ref_max, optimal_min, optimal_max, ref_text, gender, age_min, age_max, cycle_phase, label, ref_min_inclusive, ref_max_inclusive, ethnicity`). No existence check — updating an unknown `rangeId` silently no-ops.
- `DELETE`: **`{ ok: true }`** always, no existence check.

---

### `GET /api/cms/biomarkers/[id]/vaccines`

Lists vaccine/immunization links associated with a biomarker (part of the serology engine). Read-only.

---

### `GET` / `POST /api/cms/categories`

`GET`: all categories. `POST`: `{ name, description? }` — **201**, **400** if `name` missing/blank.

### `PATCH` / `DELETE /api/cms/categories/[id]`

`PATCH`: `{ name?, description? }` → `{ ok: true }`. `DELETE`: `{ ok: true }`, **409** if `deleteCategory` throws (e.g. still referenced).

### `PATCH /api/cms/categories/order`

`{ categoryIds: string[] }` — reorders categories. **400** if not an array or on failure.

---

### `GET` / `POST /api/cms/panels`

`GET`: all panels. `POST`: `{ name, description? }` — **201**, **400** if `name` missing/blank.

---

## Treatments

### `GET /api/treatments`

Lists all treatments with computed derived data for the Treatments page.

**Response:** `{ treatments: [...], stacks: [...] }` — each treatment annotated with `links`, `logs`, `outcomes`/`recordedOutcomes`, and Tier-1 interaction `flags` (dismissed ones marked).

**Notes:** Side effects on read — auto-captures milestone outcome snapshots per treatment on every call, and recomputes interaction flags for the whole user each call.

### `POST /api/treatments`

Creates a new treatment record.

**Request:** `{ type, name, class?, status?, start_date?, end_date?, dose?, schedule?, indication?, provider?, notes?, group_id?, exploration_id? }`. `type` must be a valid non-`"vaccine"` treatment type; `name` required.

**Response:** `{ id, geminiAuthError?, claudeAvailable? }`.

**Notes:** If `exploration_id` references a live Treatment Explorer check, stamps provenance and marks it converted (status is always the user's explicit choice, never defaulted). Preflights Gemini ADC auth, then fires Tier-2 discovery as a background baseline generation for the new treatment (skipped, with `geminiAuthError` returned, if auth fails). Synchronously refreshes dosage/interaction alerts (a new drug can interact with active supplements) — best-effort, logged not thrown.

---

### `PATCH /api/treatments/[id]`

Updates a treatment record.

**Request:** arbitrary JSON — whitelisted scalar columns (`label, status, start_date, end_date, dose, schedule, indication, provider, location, notes, subtype, group_id`); an `attributes` object in the body is shallow-merged into the existing `attributes` JSON column instead.

**Response:** `{ ok: true, treatment: <full updated record> }`.

**Notes:** If `status` transitions into/out of `"paused"`, appends an entry to `attributes.pause_log` automatically.

### `DELETE /api/treatments/[id]`

**Response:** `{ ok: true }`. A DB trigger purges `entity_links` rows referencing this treatment.

---

### `GET` / `POST /api/treatments/[id]/dosage-insight`

Cached or freshly-generated AI dosage insight/alert narrative for a treatment.

**Response (both):** a discriminated union — `{ type: "insight", data }` | `{ type: "rx" }` | `{ type: "pending" }` | `{ type: "no_lm" }` | `{ type: "error", message }`.

**Notes:** The deterministic `dosage_alert` (level/reason/context hash) is always recomputed synchronously (no LLM) and persisted. The narrative is LLM-generated only when the cached insight's `context_hash` no longer matches — content-hash caching avoids redundant LLM calls. `POST` forces a fresh LLM call regardless of the cache.

---

### `POST /api/treatments/catalog/enrich`

LLM enrichment of the shared treatment catalog — single entry or full backfill.

**Request:** `{ catalogId }` (one) or `{ all: true, force? }` (backfill).

**Response:** single → `{ ok, catalogId, name, reason?, rules? }`; backfill → `{ enriched, total, results }`. **400** if neither `catalogId` nor `all` given.

**Notes:** Writes `default_side_effects/interactions/contraindications/flags` plus `enrichment_source: "llm"`, `enrichment_reviewed: 0`; re-generates prior unreviewed LLM interaction rules idempotently. Backfill skips demo/test-pattern names and `vaccine`-type entries by default.

### `GET` / `POST /api/treatments/catalog/review`

`GET`: `{ pending: [{ id, name, type, interactions, contraindications, flags, ruleCount }] }` — entries with unreviewed LLM enrichment.
`POST`: `{ catalogId }` → `{ ok: true, rules: number }` — approves the enrichment, making it live for the interaction engine. **400** if `catalogId` missing.

---

### `POST /api/treatments/import-product-url`

Imports supplement/product metadata by scraping a product URL (optionally with a product image URL).

**Request:** `{ url: string, imageUrl?: string }`. **400** if `url` missing.

**Response:** `{ data, source, needsVerify }`. **422** `{ error }` on a soft import failure; **500** on unexpected exception.

**Notes:** Delegates to `lib/supplementProductImport.ts` — a URL-scrape pipeline, architecturally separate from `lib/extractDocument.ts` since the input is a URL, not an uploaded file. No PII consent gate applies (no user document uploaded).

---

### `GET` / `POST /api/treatments/stacks`

`GET`: `{ stacks: [...] }`. `POST`: `{ label, type?, notes? }` → `{ id }`. **400** if `label` missing/blank; `type` falls back to `"stack"` if invalid.

### `PATCH /api/treatments/stacks/[id]`

Either an arbitrary patch, or `{ action: "end", end_date? }` to bulk-complete every current member plus the stack itself.

**Response:** `{ ok: true }`, or `{ ok: true, ended }` for the end action.

### `DELETE /api/treatments/stacks/[id]`

**Response:** `{ ok: true }`. Member treatments survive (`group_id` set null); links purged by a DB trigger.

---

## Treatment Explorer

A pre-commitment "check before you start" flow — evaluates a candidate treatment against the user's existing record without writing a treatment record.

### `GET` / `POST /api/treatments/explore`

`GET`: `{ explorations: [...], llmAvailable: boolean }`.

`POST`: Creates an exploration check.

**Request:** `{ type, name, class?, brand?, product_url?, dose?, schedule?, indication?, forceClaude? }`. `name` required; `type` must be a valid, non-`"vaccine"` treatment type (vaccines are managed under Immunizations).

**Response:** `{ explorationId, run_status: "running"|"error", ...deterministicResults, llmAvailable, geminiAuthError?, claudeAvailable? }`.

**Notes:** Find-or-creates a shared catalog entry, runs an instant deterministic pre-enrichment pass synchronously, then — after preflighting Gemini auth — fires the async LLM narrative pipeline in the background. Never writes `treatment_records`.

---

### `GET /api/treatments/explore/[id]`

`{ exploration: row }`. **404** if missing.

### `PATCH /api/treatments/explore/[id]`

Drives the exploration lifecycle.

**Request:** `{ action: "rerun" | "archive" | "unarchive", forceClaude? }`.

**Response:** rerun → `{ ok: true, run_status: "running" }` or `{ ok: false, run_status: "error", geminiAuthError: true, claudeAvailable }`; archive/unarchive → `{ ok: true }`. **404** if not found; **400** for an unknown action.

**Notes:** "rerun" generates a new `generation_id` while preserving prior LLM traces; client polls the `GET` route for completion.

### `DELETE /api/treatments/explore/[id]`

**Response:** `{ ok: true }`, or **404**. Removes the exploration row only — underlying LLM trace records are kept.

---

## Drug Library

### `GET` / `POST /api/drug-library`

`GET`: optional query param `catalogId` → `{ entry: <entry|null> }`; otherwise `{ entries: [...] }`.
`POST`: `{ generic_name: string }` → **201** `{ entry }`. **400** if missing/blank; **409** if an entry with that generic name already exists.

### `GET` / `PATCH` / `DELETE /api/drug-library/[id]`

`GET`: `{ entry }`, **404** if missing.
`PATCH`: arbitrary body, passed through to the lib layer's own validation → `{ ok: true }`, **404** if update fails.
`DELETE`: `{ ok: true }`, **404** if missing.

### `POST` / `DELETE /api/drug-library/[id]/brand-alerts`

`POST`: `{ brand, type, note, date?, source? }` (brand/type/note required) → `{ ok: true }`. Manual-only, no LLM.
`DELETE`: query param `idx` (index into the alerts array) → `{ ok: true }`. **400**/**404** for missing/invalid index.

### `POST /api/drug-library/[id]/enrich`

Triggers LLM enrichment. **404** if the entry doesn't exist. Resolves or creates a linked `treatment_catalog` row to enrich against (using a temporary stub row if none exists, deleted after use).

### `POST /api/drug-library/[id]/review`

Approves a pending enrichment (curation gate). `{ ok: true, geminiAuthError, claudeAvailable }`. **404** if not found.

### `POST /api/drug-library/backfill`

`{ force? }` → `{ ok: true, enriched, skipped, total, results }`. Bulk LLM enrichment of all outstanding (or, if forced, all) entries.

---

## Procedure Library

Mirrors the Drug Library shape.

### `GET` / `POST /api/procedure-library`

`GET`: optional `catalogId` → `{ entry }`; otherwise `{ entries: [...] }`.
`POST`: `{ name, category?: "procedure"|"therapy" }` → **201** `{ entry }`. **400** if `name` missing; **409** if it already exists.

### `GET` / `PATCH` / `DELETE /api/procedure-library/[id]`

Same shape as the drug library equivalent — `{ entry }` / `{ ok: true }`, **404** if missing.

### `POST /api/procedure-library/[id]/enrich`

Triggers LLM enrichment; resolves/creates a linked catalog row the same way as the drug library. **404** if entry missing.

### `POST /api/procedure-library/[id]/review`

`{ ok: true, geminiAuthError, claudeAvailable }`. **404** if not found.

### `POST /api/procedure-library/backfill`

`{ force? }` → `{ ok: true, enriched, skipped, total, results }`.

---

## Supplement Library

### `GET` / `POST /api/supplement-library`

`GET`: optional query params `catalogId` (→ `{ entry, matched_dosing }`, deterministic dosing guidance computed against a specific treatment record's attributes if `treatmentId` is also given) or none (→ `{ entries: [...] }`).
`POST`: `{ compound: string }` → **201** `{ entry }`. **400** if missing/blank; **409** if the compound already exists (case-insensitive).

### `GET` / `PATCH` / `DELETE /api/supplement-library/[id]`

`GET`: `{ entry }`, **404** if missing.
`PATCH`: whitelisted scalar fields (`compound, rda_display, ul_mg, ul_display, absorption_window_mg, form_recommendation, cms_notes`) plus JSON-serialized array fields (`dosing_guidelines, forms, use_cases, intake_guidance, synergies, antagonists, contraindications`) → `{ ok: true }`, **404** if update failed.
`DELETE`: nulls any `treatment_catalog.library_id` FK pointing at this entry, then deletes → `{ ok: true }`, **404** if nothing deleted.

### `POST` / `DELETE /api/supplement-library/[id]/brand-alerts`

Same shape as the drug library equivalent — manual-only, no LLM.

### `POST /api/supplement-library/[id]/enrich`

Triggers LLM enrichment (resolves/creates a linked catalog row the same way as drug/procedure library). **404** if entry missing.

### `POST /api/supplement-library/[id]/review`

Approves a pending enrichment. **Notes:** Also triggers further LLM-backed helpers that generate condition-indication patterns and write contraindication interaction rules (themselves unreviewed until separately approved). `{ ok: true, geminiAuthError, claudeAvailable }`. **404** if not found.

### `POST /api/supplement-library/backfill`

`{ force? }` → `{ ok: true, enriched, skipped, total, results }`. Skips entries that already have a `library_id` and non-empty `dosing_guidelines` unless `force: true`.

---

## Health Chapters & Related Records

### `GET /api/health-chapters`

Lists all health chapters (conditions, allergies, etc.), each enriched with linked entities, observation logs, Tier-1 interaction flags (dismissed ones marked), and biomarker tracks.

### `POST /api/health-chapters`

**Request:** `{ domain (must be a valid chapter domain), label (required), subtype?, status? ("active" default), start_date?, end_date?, severity?, provider?, notes?, parent_id?, allergen?, reaction_type? }`.

**Response:** `{ id }`. **400** if `label` missing or `domain` invalid.

**Notes:** Refreshes dosage alerts afterward (a new condition can affect supplement dosage recommendations) — best-effort.

### `PATCH` / `DELETE /api/health-chapters/[id]`

`PATCH`: arbitrary body (fields whitelisted inside the lib layer) → `{ ok: true, chapter }`. No 404 if id doesn't exist.
`DELETE`: `{ ok: true }` unconditionally.

---

### `GET` / `POST /api/observations`

Symptom / side-effect / free-text notes attached to a treatment record or health chapter.

`GET`: none documented at the collection level (see health-chapters/treatments responses, which embed `logs`).
`POST`: `{ subject_type: "treatment_record"|"health_chapter", subject_id, kind (must be a known observation kind), text, severity?, logged_at? (defaults today), duration? }` → `{ id }`. **400** for invalid `subject_type`/`kind`, missing `subject_id`/`text`, or invalid `severity`.

**Notes:** For `kind: "symptom"` or `"side_effect"`, fires Tier-2 exploratory discovery in the background after creation.

### `DELETE /api/observations/[id]`

`{ ok: true }` unconditionally.

---

### `GET` / `POST /api/scan-findings`

Imaging/scan findings (e.g. fibroid measurements) linked to a report.

`GET`: optional query params `reportId`, `type` → `{ findings: [...] }`, ordered by scan date then finding number.
`POST`: `{ scan_date (required), report_id?, finding_type?, finding_num? (default 1), dim_x/dim_y/dim_z?, mean_mm?, volume_cm3?, location?, subtype?, figo_class?, cavity_impact?, notes?, organ?, finding_category?, side?, grading_system?, grade? }` → **201** `{ finding }`. **400** if `scan_date` missing.

### `PATCH` / `DELETE /api/scan-findings/[id]`

`PATCH`: whitelisted subset of the same fields → `{ finding }`, **404** if not found.
`DELETE`: `{ ok: true }` unconditionally.

---

### `GET` / `POST /api/infections`

`GET`: array of infection episode records.
`POST`: `{ label (required), start_date (required), sensitivities: [{ antibiotic, sensitivity_class: "S"|"I"|"R" }] (required array), ...other fields }` → **201** created episode. **400** if `label`/`start_date` missing, `sensitivities` isn't an array, or an entry is missing an antibiotic / has an invalid sensitivity class.

### `GET` / `PATCH` / `DELETE /api/infections/[id]`

`GET`: the episode, **404** if missing.
`PATCH`: whitelisted fields (`label, start_date, end_date, notes, parent_id`) → updated episode, **404** if missing.
`DELETE`: **204** No Content on success, **404** `{ error }` if not found (existence checked first).

---

### `GET` / `POST` / `DELETE /api/symptoms`

`GET`: `{ symptoms: [...] }`.
`POST`: `{ symptom (required, must be on the known-symptom allow-list), severity?, onset?, active? (default active), notes? }` → `{ ok: true }` (upsert). **400** if missing or unknown.
`DELETE`: `{ symptom: string }` (body) → `{ ok: true }`. **400** if missing.

---

### `POST /api/links`

Creates an entity link (relationship) between two records, e.g. a treatment and a health chapter.

**Request:** `{ source_type, source_id, target_type, target_id, relation, role?, note? }`.

**Response:** `{ id }`. **400** if `source_type`/`target_type` aren't valid entity-link types or `relation` isn't a valid relation.

### `DELETE /api/links/[id]`

`{ ok: true }` unconditionally.

---

## IVF / Fertility

### `GET` / `POST /api/ivf/cycles`

`GET`: `{ cycles: [...] }`.
`POST`: `{ name (required, non-blank), start_date (required, non-blank), status? (default "planned"), retrieval_date?, protocol?, clinic_name?, doctor_name?, notes? }` → **201** created cycle. **400** if `name`/`start_date` missing/blank.

### `GET` / `PATCH` / `DELETE /api/ivf/cycles/[id]`

`GET`: the cycle, **404** if missing.
`PATCH`: any subset of `name, start_date, retrieval_date, status, protocol, clinic_name, doctor_name, notes` → updated cycle, **404** if missing.
`DELETE`: `{ ok: true }`, **404** if missing.

---

### `GET` / `POST /api/ivf/cycles/[id]/coverage`

Insurance/coverage entries for a cycle.

`GET`: `{ coverage: [...] }`.
`POST`: `{ coverage_type (required), amount (required), provider?, currency? }` → **201** `{ entry }`. **404** if the cycle doesn't exist; **400** if required fields missing.

### `PUT` / `DELETE /api/ivf/cycles/[id]/coverage/[covId]`

`PUT`: partial update → `{ entry }`, **404** if the coverage entry (not the cycle) doesn't exist. Note: lookup is scoped by `covId` only, not by the cycle `id` in the path.
`DELETE`: `{ ok: true }`, no existence check.

---

### `GET /api/ivf/cycles/[id]/days`

Lists stimulation days for a cycle. **404** if the cycle doesn't exist.

### `GET` / `POST /api/ivf/days`

`GET`/`POST` for stimulation days directly (not nested under a cycle path).
`POST`: body must include `cycle_id`, `date` (other stim-day fields optional) → **201** created/updated day (upsert). **400** if `cycle_id`/`date` missing; **404** if the cycle doesn't exist.

### `PATCH` / `DELETE /api/ivf/days/[id]`

`PATCH`: partial stim-day fields, merged onto the existing row (`cycle_id`/`date` preserved) → updated day, **404** if missing.
`DELETE`: `{ ok: true }`, **404** if missing.

---

### `GET` / `POST /api/ivf/cycles/[id]/expenses`

`GET`: `{ expenses: [...] }`.
`POST`: `{ category (required), name (required), total_amount (required), ... }` → **201** `{ item }`. **404** if the cycle doesn't exist; **400** if required fields missing.

### `PUT` / `DELETE /api/ivf/cycles/[id]/expenses/[expenseId]`

`PUT`: partial update → `{ item }`, **404** if the item doesn't exist (scoped by `expenseId` only, same caveat as coverage).
`DELETE`: `{ ok: true }`, no existence check.

---

### `POST /api/ivf/cycles/[id]/medications/range`

Bulk-applies a medication across a date range onto all stimulation days in that window.

**Request:** `{ medications: [{ name (required), fromDate (required), toDate (required, >= fromDate) }] }`.

**Response:** `{ ok: true }`. **404** if the cycle doesn't exist; **400** if `medications` isn't an array or any entry fails validation.

**Notes:** Merge semantics — only the `medications` column of existing day rows is touched.

---

### `GET` / `POST` / `PATCH /api/ivf/cycles/[id]/retrieval`

Egg retrieval outcome for a cycle.

`GET`: `{ outcome }` (`null` if none recorded).
`POST`/`PATCH`: partial outcome fields (`cycle_id` forced from the path) → upserted `{ outcome }` — **201** for POST, **200** for PATCH; both are functionally identical upserts.

---

## Vaccinations

### `GET /api/vaccinations`

Fetches the full Immunizations dataset: catalog, guidelines, doses, biomarker links, condition rules, active conditions, and serology-based immunity evidence.

**Response:** `{ vaccines, guidelines, schedules, doses, biomarkerLinks, conditionRules, activeConditions, biomarkerEvidence }` — `biomarkerEvidence` is a map keyed by vaccine then biomarker, derived only from `immunity`-role biomarker links (`optimal`→`immune`, `borderline`→`equivocal`, `atrisk`→`low`).

### `POST /api/vaccinations`

Adds a dose record or a new vaccine catalog entry, discriminated by `type`.

**Request:** `{ type: "dose", vaccine_id, date, dose_num?, brand?, ... }` or `{ type: "vaccine", name, abbr?, vaccine_type?, ..., guideline_id? }`.

**Response:** `{ id }`. **400** `{ error: "Unknown type" }` if `type` isn't `"dose"`/`"vaccine"`.

**Notes:** Creating a vaccine with `guideline_id` also inserts a linked `vaccine_schedules` row.

### `PATCH` / `DELETE /api/vaccinations/[id]`

`PATCH`: `{ type: "vaccine", ...whitelisted vaccine fields }` for catalog edits, or any other shape for a dose patch — `{ ok: true }`.
`DELETE`: query param `?type=vaccine` deletes a vaccine (cascades to schedules/links/doses); otherwise deletes a single dose — `{ ok: true }`.

---

### `POST` / `PATCH` / `DELETE /api/vaccinations/biomarker-links`

Links a biomarker to a vaccine as immunity evidence.

`POST`: `{ vaccine_id (required), biomarker_id (required), role? ("immunity" default; one of immunity/active/exposure/screening), note? }` → **201** `{ id }`. **400** if required fields missing.
`PATCH`: `{ id (required), role?, note? }` → `{ ok: true }`.
`DELETE`: `{ id (required) }` (body) → `{ ok: true }`.

---

### `POST` / `DELETE /api/vaccinations/condition-rules`

Rules that flag/contraindicate vaccines based on active life events/conditions.

`POST`: `{ life_event_kind?, label_pattern?, flags (required), description? }` → `{ id }`. **400** if `flags` missing.

### `DELETE /api/vaccinations/condition-rules/[id]`

`{ ok: true }` unconditionally.

---

### `POST` / `PATCH` / `DELETE /api/vaccinations/schedules`

Per-guideline dosing schedule for a vaccine.

`POST`: `{ vaccine_id (required), guideline_id (required), doses?, booster_months?, age_min?, age_max?, note? }` → **201** `{ id }`. **400** if required fields missing.
`PATCH`: `{ id (required), doses?, booster_months?, age_min?, age_max?, note? }` → `{ ok: true }`.
`DELETE`: `{ id (required) }` (body) → `{ ok: true }`.

**Notes:** Numeric fields are coerced defensively (empty/non-finite → `null`).

---

## Insights & Discovery

### `GET /api/insights`

Fetches cached insights for a report, blended at read-time with Tier-2 exploratory hypotheses.

**Request:** query param `reportId` (required).

**Response:** `{ insights, biomarkerMap, generatedAt }`. **400** if `reportId` missing. No LLM call on GET — purely reads cache; `biomarkerMap` is built from latest results, biomarker descriptions, and profile-derived context.

### `POST /api/insights`

Generates (or regenerates) LLM insights for a report.

**Request:** `{ reportId (required), forceClaude? }`.

**Response:** `{ insights, biomarkerMap, generatedAt }` on success; `{ insights: null, failureStage, failureReason, biomarkerMap }` on a handled pipeline failure. **400** if `reportId` missing; **503** if no LLM provider configured; `{ geminiAuthError: true, claudeAvailable, insights: null }` (200) on stale Gemini auth; **500** on unexpected exception.

---

### `GET /api/insights/correlations`

Computes cross-biomarker/lifestyle correlations. `{ entries: [...] }`. Pure computation, no LLM.

### `GET /api/insights/retest`

Computes suggested biomarker retest windows. `{ entries: [...] }`. Pure computation, no LLM.

### `POST /api/insights/discover`

Manual "deep research" pass — runs the full Tier-2 discovery pipeline (all lenses) at a heavier setting than the automatic baseline.

**Request:** optional `{ mode?: "baseline"|"deep" (default "deep"), forceClaude? }` — body itself is optional.

**Response:** the discovery result object. **503** if no LLM provider configured; `{ geminiAuthError: true, claudeAvailable }` (200) on stale Gemini auth; **500** `{ error: "Discovery failed" }` otherwise.

**Notes:** Caller is expected to re-fetch `GET /api/insights` afterward to see the blended "worth exploring" items.

---

## Interaction Flags

### `GET /api/interaction-flags`

Lists dismissed interaction flags (settings/audit view). `{ dismissed: [...] }`. Presentation-only — doesn't affect the underlying interaction-flag engine.

### `POST /api/interaction-flags`

Dismisses (or restores) a supplement/drug interaction flag.

**Request:** `{ flagId (required), ruleId?, reason?, action? }` — `action: "restore"` restores instead of dismissing.

**Response:** `{ ok: true }` (restore) or `{ ok: r.ok }` (dismiss). **400** if `flagId` missing/blank.

### `DELETE /api/interaction-flags`

Restores a flag via query param `flagId` (required). `{ ok: r.ok }`. **400** if missing.

---

## Traces & Observability

Read-only observability over the LLM call trace tables (`lib/insightTracer.ts`). No auth gate visible at the route level — intended for local/dev use.

### `GET /api/traces`

Lists up to the 300 most-recent LLM traces across all generations, each with an estimated cost (`est_cost_usd`, computed from model + token counts).

### `GET /api/traces/[generationId]`

Lists all traces for a single generation run (e.g. one insights-pipeline execution), same `est_cost_usd` field attached to each.

---

## Settings, Profile, Export, Backup

### `GET /api/settings`

Returns the current CMS-editable AI/prompt configuration.

**Response:** a flat object pairing each configurable prompt's current value (e.g. `insightsPrompt`, `enrichPrompt`, `criticPrompt`, `judgePrompt`, `discoveryResearchPrompt`, `discoveryEvaluatorPrompt`, `drugLibraryPrompt`, `procedureLibraryPrompt`, and more) with its shipped default constant, plus `retestTemplates`/`correlationTemplates` (+ defaults), `llmEnabled`, `traceEnabled`.

**Notes:** Every LLM prompt in the app is an `app_settings` column, editable via Settings → Data & AI, with a default shown alongside for reset-to-default in the UI.

### `PATCH /api/settings`

Updates one or more prompt/template/flag settings — only present keys are written. `{ ok: true }`. No schema validation beyond presence; `null` clears a field back to its default.

---

### `GET` / `POST /api/profile`

`GET`: `{ profile, resolvedLifeStage, lifeStageDerivedFrom, lifeStageDerivationEventLabel }` — life stage is resolved from the raw profile field plus derived clinical events (e.g. an active IVF cycle).
`POST`: partial upsert over a fixed whitelist (`sex, birth_year, ethnicity, country_code, latitude_band, life_stage, fertility_goal, contraception, cycle_regularity, cycle_length_days, period_heaviness, family_history`) — omitted fields keep their existing value. `{ ok: true }`.

---

### `GET /api/export`

Downloads a full JSON snapshot of the database: `exportDate`, `schemaVersion` (SQLite `user_version`), and full dumps of categories, biomarkers, reference ranges, lab reports, test results, the frozen life-events archive, biomarker panels/panel members/correlations/aliases. Served with `Content-Disposition: attachment`.

**Note:** no auth/consent gate — intended for local/authenticated use, not a public data endpoint.

---

### `GET` / `POST /api/backup`

`GET`: `{ backups: [{ name, sizeBytes, createdAt }], dir }` — lists existing SQLite backup files on disk.
`POST`: `{ ok: true, file, sizeBytes }` — creates an on-demand full backup via `better-sqlite3`'s native `db.backup()`.

---

## Admin

Dev/test tooling, not meant for general API consumers.

### `GET` / `POST /api/admin/biomarkers`

Review queue for pending (LLM-proposed) biomarker enrichments.

`GET`: `{ items: [...] }` — all pending proposals.
`POST`: `{ id (required), action: "approve"|"reject"|"merge", mergeIntoId? }` — runs in a transaction. **404** if not found; **409** if already actioned; **400** for invalid merge/approve input; **500** on transaction failure.

**Notes:** `merge` re-points test results to the canonical biomarker and deletes the duplicate; `approve` resolves category/duplicate-name conflicts, inserts reference ranges/aliases/correlations from the proposal, and marks the proposal approved.

### `POST /api/admin/biomarkers/re-enrich`

`{ biomarkerId }` → `{ ok: true }`. **404** if not found. Fires LLM re-enrichment in the background (fire-and-forget; failures only logged).

### `POST /api/admin/process-file`

Runs a file already present on the server's own filesystem through the full extract-and-save pipeline, bypassing the upload UI (dev/test only).

**Request:** `{ filePath: string }` — an absolute path on the server.

**Response:** `{ reportId, extracted, saved, newBiomarkers, labName, reportDate }`, or `{ reportId, duplicate: true }`, or `{ reportId, extracted: 0, message: "No results extracted" }`. **400** if the file doesn't exist; **401** if Gemini auth is required; **409** if the pipeline unexpectedly asks for PII consent; **500** on other failure.

**Notes:** Explicitly bypasses the PII consent gate (`consent: true`) — safe only because it operates on server-local files, not user uploads. After success, fires biomarker enrichment and report-insight generation in the background.

### `POST /api/auth/gemini-reauth`

Re-runs the local Google ADC OAuth login flow for local dev when Gemini auth has expired.

**Request:** none. **Response:** `{ ok: true }`, or **500** `{ ok: false, error }` if `gcloud auth application-default login` fails or isn't installed.

**Notes:** Opens a browser OAuth flow (can take 30-120s); on success, resets the cached Vertex AI client so subsequent LLM calls pick up fresh credentials. Local-dev only.
