# NüHealth — API Reference

All routes are Next.js App Router API handlers under `/app/api/`. The database is SQLite via `better-sqlite3` — all operations are synchronous.

---

## `POST /api/upload`

Receive a file, scrub it, store by SHA-256 hash.

**Request:** `multipart/form-data`, field `file`

**Response:**
```json
{ "reportId": "uuid", "filePath": "data/uploads/{hash}.txt", "duplicate": false }
```
If duplicate: `{ "reportId": "existing-uuid", "duplicate": true }`

---

## `POST /api/extract`

Run AI extraction on a stored file. Timeout: 300s.

**Request:** `{ "reportId": "uuid" }`

**Response:**
```json
{
  "reportDate": "2024-11-15",
  "labName": "Eurofins",
  "results": [
    {
      "category": "Heart Health",
      "biomarkerName": "LDL Cholesterol",
      "value": 2.8,
      "unit": "mmol/L",
      "referenceMin": 0,
      "referenceMax": 3.0,
      "referenceText": null,
      "status": "normal"
    }
  ]
}
```
**503** if no LLM provider is configured.

---

## `GET /api/reports`

All lab reports ordered by date.

## `POST /api/reports`

Save reviewed results to DB. Upserts categories + biomarkers, computes status.

**Request:**
```json
{
  "reportId": "uuid",
  "reportDate": "2024-11-15",
  "labName": "Eurofins",
  "cyclePhase": "Mid-cycle",
  "results": [
    { "biomarkerName": "LDL Cholesterol", "categoryName": "Heart Health",
      "value": 2.8, "unit": "mmol/L", "referenceMin": 0, "referenceMax": 3.0 }
  ]
}
```

---

## `GET /api/results`

| Query param | Returns |
|---|---|
| `?biomarkerId=ldl` | Full history for one marker |
| `?reportId=uuid` | All results for a report |
| *(none)* | Latest result per biomarker |

## `POST /api/results`

Manual result entry. Computes status automatically.
```json
{ "reportId": "uuid", "biomarkerId": "ldl", "value": 2.8, "cyclePhase": "Follicular" }
```

## `DELETE /api/results`

`{ "id": "uuid" }`

---

## `GET /api/biomarkers`

Returns `{ biomarkers: Biomarker[], categories: Category[] }`.

## `POST /api/biomarkers`

`{ name, categoryId, unit?, description? }`

## `PATCH /api/biomarkers`

`{ id, name?, unit?, description?, categoryId? }`

---

## `GET /api/life-events`

All top-level events with children nested.

## `POST /api/life-events`

`{ label, startDate, endDate?, kind, parentId?, dose?, notes? }`
`kind`: `fertility | surgery | medication | supplement | condition`

## `PATCH /api/life-events`

`{ id, label?, startDate?, endDate?, kind?, dose?, notes? }`
Pass `endDate: null` to mark as ongoing.

## `DELETE /api/life-events`

`{ "id": "uuid" }`

---

## `GET /api/backup`

```json
{ "backups": [{ "name": "biomarkers-2025-05.db", "sizeBytes": 204800, "createdAt": "..." }] }
```

## `POST /api/backup`

Triggers immediate backup. Returns `{ ok, file, sizeBytes }`.

---

## `GET /api/export`

Downloads `nuhealth-YYYY-MM-DD.json` with all 6 tables + schemaVersion.
