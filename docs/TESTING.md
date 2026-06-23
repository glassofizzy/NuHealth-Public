# NüHealth — Test Cases

Manual QA checklist. Run after any change to extraction, status computation, charts, or data integrity flows.

---

## Upload & Extraction

| # | Test | Steps | Expected |
|---|---|---|---|
| U1 | PDF upload | Upload any lab report PDF | `data/uploads/{hash}.txt` created; reportId returned |
| U2 | Duplicate detection | Upload the same PDF twice | Second response: `duplicate: true`, same reportId |
| U3 | Deterministic parser | Upload Eurofins-format PDF | `parseLabReport()` returns results without LLM fallback |
| U4 | LLM fallback | Upload non-Eurofins PDF | LLM invoked; results populated on review screen |
| U5 | No provider configured | Upload with no LLM configured | HTTP 503 returned |
| U6 | Image upload | Upload a JPG lab report | EXIF stripped, saved as `{hash}.png`, vision model used |
| U7 | Review edit | Change a value on review screen | Corrected value saved to `test_results` |
| U8 | Zero results guard | Upload a blank PDF | Error shown; user not redirected to empty review screen |

---

## Reference Ranges & Status

| # | Test | Steps | Expected |
|---|---|---|---|
| R1 | Optimal status | Save result within optimal range | `status = "optimal"` in DB |
| R2 | Borderline status | Value in ref but outside optimal | `status = "borderline"` |
| R3 | Atrisk status | Value outside ref range | `status = "atrisk"` |
| R4 | Phase-dependent range | Save hormone with cyclePhase = "Luteal" | Phase-specific row used from reference_ranges |
| R5 | Migration safety | Bump SCHEMA_VERSION, restart | `PRAGMA user_version` = new value; test_results unchanged |
| R6 | Range update | Add migration changing ref_max | Future computeStatus uses new value; old test_results untouched |

---

## Charts & Visualisation

| # | Test | Steps | Expected |
|---|---|---|---|
| C1 | 4-zone chart renders | Open any biomarker with history | Green/yellow/red/dark-red bands visible on trend chart |
| C2 | Range bar needle | Open biomarker detail | Needle at correct % position; colour matches status |
| C3 | Life event bracket | Add event overlapping date range | Bracket with label appears at top; dashed drop lines through chart |
| C4 | Phase-dependent bands | View hormone with multiple phases | Zone bands shift per reading |
| C5 | Hover tooltip | Hover a data point | Dark tooltip shows date, value + unit, status, cycle phase |
| C6 | Date range presets | Click 3M / 1Y / All | X-axis re-ranges; correct data shown |
| C7 | Stepped chart style | Biomarker with `chartStyle="stepped"` | Horizontal steps between readings |
| C8 | High-risk zone | Value far outside ref (> 60% span beyond) | Dark red band visible on chart and range bar |

---

## Data Integrity

| # | Test | Steps | Expected |
|---|---|---|---|
| D1 | On-demand backup | POST /api/backup | New `.db` in `data/backups/`; size > 0 |
| D2 | Monthly auto-backup | Restart dev server | `biomarkers-YYYY-MM.db` created (once per month) |
| D3 | JSON export | GET /api/export | Downloads valid JSON with 6 tables, correct schemaVersion |
| D4 | Delete result | DELETE /api/results `{ id }` | Row removed; sparkline updates |
| D5 | Backup rotation | Let 25 monthly backups accumulate | Oldest file pruned; only 24 kept |

---

## Biomarker Card Freshness — Next.js App

Run the dev server (`npm run dev`) and open `/biomarkers`.

| # | Test | Steps | Expected |
|---|---|---|---|
| F1 | Freshness text renders | Open `/biomarkers` | Every card with data shows `"{age} · {label}"` bottom-right (e.g. "3 mo ago · Current") |
| F2 | No data card | Card with no result | No freshness text and no stamp rendered |
| F3 | Timeless marker | Find Lipoprotein (a) card (`stable_genetic`) | Shows "… · Timeless"; no RECHECK stamp regardless of age |
| F4 | RECHECK stamp — stale | Find a fast-volatility marker (inflammation, glycemic, liver_enzyme) whose result is past the `currentMaxDays` window | Amber "Recheck" stamp appears rotated –7° at card top-right |
| F5 | Outdated stamp | Find a marker whose result age exceeds 2× `recentMaxDays` | Stamp reads "Outdated" instead of "Recheck" |
| F6 | No sparkline | Inspect any card | No sparkline SVG; right column shows only status pill + freshness text |
| F7 | Lipid within window | Find Total Cholesterol — result within 12 months | "Current", no stamp |
| F8 | Null volatility_class | Find a marker with no class set in DB (`volatility_class IS NULL`) | Falls back to `nutrient` window (12 mo); labels correctly |
| F9 | Phase-dependent label | Find a hormone card with `cycle_phase` set | Phase label still renders below value; freshness text below status pill |

## Design Canvas Prototype — Biomarker Card Freshness

Open `Insights Card/index.html` in a browser (no server needed — loads via CDN scripts).

| # | Test | Steps | Expected |
|---|---|---|---|
| P1 | Freshness text renders | Open Biomarkers tab | Every card shows `"{age} · {label}"` bottom-right (e.g. "3 mo ago · Current") |
| P2 | Timeless marker | Find Lipoprotein(a) card (date 2024-04-18, `stable_genetic`) | Shows "2.2 yr ago · Timeless"; no RECHECK stamp |
| P3 | RECHECK stamp — stale | Find hs-CRP or ESR card (inflammation class, 56-day window) | "Slight drift" label + amber RECHECK stamp rotated –7° |
| P4 | Outdated stamp | Find a marker whose last reading exceeds 2× the `rec` window | Shows "Outdated" stamp instead of "Recheck" |
| P5 | No sparkline | Inspect any biomarker card | No sparkline SVG; only status pill + freshness text on the right |
| P6 | Lipid class — annual markers | Find Total Cholesterol (lipid, 365-day window; latest reading 2026-03-15) | "3 mo ago · Current" — within window, no stamp |
| P7 | Glycemic class | Find HbA1c (glycemic, 90-day window; latest reading 2026-03-15) | ~100 days → recent; shows "Stable" |
| P8 | Stable_genetic never stamps | Verify Lp(a) has no stamp | No stamp even at 2+ years old |
| P9 | Reproductive hormones | Find FSH / LH / Estradiol (180-day window, last read 2026-03-15) | ~100 days → "Current", no stamp |

**Threshold reference** — `lib/freshness.ts` `DEFAULT_FRESHNESS_WINDOWS`, mirrored in `Insights Card/freshness-cards.jsx`:

| Class | Current ≤ | Recent ≤ | Stale after |
|---|---|---|---|
| `stable_genetic` | timeless | timeless | never |
| `lipid` | 365 d | 540 d | 1080 d |
| `glycemic` / `liver_enzyme` | 90 d | 180 d | 360 d |
| `ovarian_reserve` / `nutrient` | 365 d | 730 d | 1460 d |
| `inflammation` | 56 d | 90 d | 180 d |
| `reproductive_hormone` | 180 d | 365 d | 730 d |
| `structural_imaging` | 730 d | 1825 d | 3650 d |
| `urine` | 28 d | 60 d | 120 d |

---

## Manual Entry & Life Events

| # | Test | Steps | Expected |
|---|---|---|---|
| E1 | Add life event | Settings → Events → Add | Event on timeline; bracket on trend chart |
| E2 | Edit life event | PATCH /api/life-events | Label/dates updated |
| E3 | Nested event | Add event with parentId | Shown nested under parent in detail view |
| E4 | Ongoing event | Omit end_date | Bracket line dashed; shown as "ongoing" |
| E5 | Add child supplement | parentId = IVF event | Dose chip shown under parent in life events panel |
