"use client";
import { useEffect, useState, useRef, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import type { ExtractionResponse, ExtractedResult, ScanFindingExtraction, CultureFindingExtraction, CultureSensitivity } from "@/lib/ollama";
import { hasConversion, normalizeToCanonical } from "@/lib/units";
import { BIOMARKER_ALIASES } from "@/lib/biomarkerAliases";
import type { SuggestResult } from "@/app/api/biomarkers/suggest/route";
import { formatResultValue } from "@/lib/formatResultValue";
import { useDocumentExtraction } from "@/hooks/useDocumentExtraction";
import GeminiAuthPrompt from "@/components/upload/GeminiAuthPrompt";
import PiiConsentGate from "@/components/upload/PiiConsentGate";

const CYCLE_PHASES = [
  "Menstruation", "Follicular", "Mid-cycle", "Luteal", "IVF stim",
  "Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester",
];

// Extended result type with conversion tracking
interface RowWithConversion extends ExtractedResult {
  originalValue?: number;
  originalUnit?: string;
  conversionApplied?: boolean;
  conversionFactor?: number;
}

function ReviewContent() {
  const params = useSearchParams();
  const router = useRouter();
  const reportId = params.get("reportId") || "";
  const readonly = params.get("readonly") === "1";

  const [extraction, setExtraction] = useState<ExtractionResponse | null>(null);
  const [rows, setRows] = useState<RowWithConversion[]>([]);
  const [reportDate, setReportDate] = useState("");
  const [labName, setLabName] = useState("");
  const [cyclePhase, setCyclePhase] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [metadataDirty, setMetadataDirty] = useState(false);
  const [metadataSaving, setMetadataSaving] = useState(false);
  const [metadataSaved, setMetadataSaved] = useState(false);
  const [knownBiomarkers, setKnownBiomarkers] = useState<string[]>([]);
  const [biomarkerUnits, setBiomarkerUnits] = useState<Record<string, string | null>>({});
  const [biomarkerIds, setBiomarkerIds] = useState<Record<string, string>>({});
  const [aliasSuggestions, setAliasSuggestions] = useState<Record<string, string>>({});
  // Fuzzy suggestions from the API for "New" rows with no alias match.
  // Key: lower-cased biomarker name as extracted; value: top 3 suggestions.
  const [fuzzyMatches, setFuzzyMatches] = useState<Record<string, SuggestResult[]>>({});
  // Track which names we've already fetched so we don't re-fetch on every render.
  const fetchedRef = useRef<Set<string>>(new Set());
  const [scanFindings, setScanFindings] = useState<ScanFindingExtraction[]>([]);
  const [selectedFindings, setSelectedFindings] = useState<Set<string>>(new Set());

  // Culture / infection episode state (Migration 28)
  const [cultureFindings, setCultureFindings] = useState<CultureFindingExtraction[]>([]);
  // Editable fields for the first culture panel (one panel per report is typical)
  const [cultureOrganism, setCultureOrganism] = useState("");
  const [cultureCount, setCultureCount] = useState<string>("");
  const [cultureGrowth, setCultureGrowth] = useState<"No Growth" | "Organism Isolated">("No Growth");
  const [cultureSensitivities, setCultureSensitivities] = useState<CultureSensitivity[]>([]);
  const [episodeLabel, setEpisodeLabel] = useState("");
  const [episodeStartDate, setEpisodeStartDate] = useState("");
  const [episodeEndDate, setEpisodeEndDate] = useState("");
  const [episodeResolved, setEpisodeResolved] = useState(false);
  const [saveEpisode, setSaveEpisode] = useState(true);
  const [episodeSaving, setEpisodeSaving] = useState(false);
  const [episodeSaved, setEpisodeSaved] = useState(false);

  // Effect 1: load biomarker names + units ONCE — never resets rows
  useEffect(() => {
    fetch("/api/biomarkers")
      .then(r => r.json())
      .then((d: { biomarkers: { id: string; name: string; unit: string | null }[] }) => {
        setKnownBiomarkers(d.biomarkers.map(b => b.name.toLowerCase()));
        const unitMap: Record<string, string | null> = {};
        const idMap: Record<string, string> = {};
        for (const b of d.biomarkers) {
          unitMap[b.name.toLowerCase()] = b.unit || null;
          idMap[b.name.toLowerCase()] = b.id;
        }
        // Build alias → canonical display name map so "New" rows can suggest renaming
        // Also populate unitMap/idMap with aliases so Effect 3 can resolve short names
        // like "HDL" or "LDL" that Gemini returns instead of "HDL Cholesterol".
        const bioById: Record<string, string> = {};
        for (const b of d.biomarkers) bioById[b.id] = b.name;
        const suggestions: Record<string, string> = {};
        for (const [alias, bioId] of Object.entries(BIOMARKER_ALIASES)) {
          const canonicalName = bioById[bioId];
          if (canonicalName) suggestions[alias] = canonicalName;
          // Extend unit + id maps so alias lookups succeed in Effect 3
          const bio = d.biomarkers.find(b => b.id === bioId);
          if (bio) {
            if (!unitMap[alias]) unitMap[alias] = bio.unit || null;
            if (!idMap[alias])   idMap[alias]   = bio.id;
          }
        }
        setAliasSuggestions(suggestions);
        setBiomarkerUnits(unitMap);
        setBiomarkerIds(idMap);
      });
  }, []); // empty deps — only runs on mount

  // Effect 2: load rows from sessionStorage or DB — only on reportId change
  useEffect(() => {
    const cached = sessionStorage.getItem(`extraction_${reportId}`);
    if (cached) {
      const ext = JSON.parse(cached) as ExtractionResponse;
      setExtraction(ext);
      setRows(ext.results ?? []); // raw rows; conversions applied in effect 3
      setReportDate(ext.reportDate || new Date().toISOString().slice(0, 10));
      setLabName(ext.labName || "");
      const findings = ext.scanFindings ?? [];
      setScanFindings(findings);
      setSelectedFindings(new Set(findings.map(f => `${f.organ ?? f.finding_type ?? "finding"}-${f.side ?? "x"}-${f.finding_category ?? "x"}-${f.finding_num}`)));

      const cultures = ext.cultureFindings ?? [];
      setCultureFindings(cultures);
      if (cultures.length > 0) {
        const c = cultures[0];
        setCultureOrganism(c.organism ?? "");
        setCultureCount(c.viableCount != null ? String(c.viableCount) : "");
        setCultureGrowth(c.growthResult === "No Growth" ? "No Growth" : "Organism Isolated");
        setCultureSensitivities(c.sensitivities ?? []);
        setSaveEpisode(true);
        const dateStr = ext.reportDate ?? new Date().toISOString().slice(0, 10);
        setEpisodeStartDate(dateStr);
        setEpisodeLabel(`UTI ${dateStr}`);
      }

      // Read metadata set by manual-entry tab (cycle phase)
      const metaRaw = sessionStorage.getItem(`meta_${reportId}`);
      if (metaRaw) {
        const meta = JSON.parse(metaRaw) as { cyclePhase?: string | null };
        if (meta.cyclePhase) setCyclePhase(meta.cyclePhase);
        sessionStorage.removeItem(`meta_${reportId}`); // consume once
      }
    } else if (reportId) {
      // Load saved results (tr.* includes cycle_phase, value_operator, qualitative_result,
      // plus canonical_ref_min/canonical_ref_max joined from reference_ranges)
      const resultsPromise = fetch(`/api/results?reportId=${reportId}`)
        .then(r => r.json())
        .then((data: {
          value: number; biomarker_name: string; biomarker_unit: string | null;
          category_name: string; status: string | null;
          cycle_phase?: string | null;
          value_operator?: string | null;
          qualitative_result?: string | null;
          canonical_ref_min?: number | null;
          canonical_ref_max?: number | null;
        }[]) => {
          setRows(data.map(d => ({
            biomarkerName: d.biomarker_name,
            category: d.category_name,
            value: d.value,
            unit: d.biomarker_unit ?? "",
            referenceMin: d.canonical_ref_min ?? null,
            referenceMax: d.canonical_ref_max ?? null,
            referenceText: null,
            status: d.status === "atrisk" ? "high" : d.status === "optimal" ? "normal" : d.status === "borderline" ? "normal" : null,
            valueOperator: d.value_operator ?? null,
            qualitativeResult: d.qualitative_result ?? null,
          })));
          // Pre-populate cycle phase from first result that has one
          const firstPhase = data.find(d => d.cycle_phase)?.cycle_phase;
          if (firstPhase) setCyclePhase(firstPhase);
        });
      // Load report metadata: report_date + lab_name from the reports list
      const metaPromise = fetch("/api/reports")
        .then(r => r.json())
        .then((reports: { id: string; report_date: string; lab_name: string | null }[]) => {
          const report = reports.find(rpt => rpt.id === reportId);
          if (report) {
            setReportDate(report.report_date);
            setLabName(report.lab_name || "");
          }
        });
      Promise.all([resultsPromise, metaPromise]).catch(() => null);
    }
  }, [reportId]); // only re-runs when navigating to a different report

  // Effect 3: apply unit conversions once — fires when both rows and units are ready
  // Guard: rows that already have conversionApplied set were already processed
  useEffect(() => {
    if (Object.keys(biomarkerUnits).length === 0) return;
    if (Object.keys(biomarkerIds).length === 0) return; // need IDs for biomarker-specific overrides
    if (rows.length === 0) return;
    if (rows.some(r => "conversionApplied" in r)) return; // already processed

    setRows(prev => prev.map(r => {
      const dbUnit = biomarkerUnits[r.biomarkerName?.toLowerCase()];
      if (!dbUnit || !r.unit || r.unit === dbUnit) return { ...r, conversionApplied: false };
      if (hasConversion(r.unit, dbUnit)) {
        // Use normalizeToCanonical so biomarker-specific overrides are applied
        // (e.g. Glucose uses 0.05551, Triglycerides 0.01129, not the generic 0.02586)
        const biomarkerId = biomarkerIds[r.biomarkerName?.toLowerCase()] ?? undefined;
        const { value: converted, labUnit: labUnitRecorded } =
          normalizeToCanonical(r.value, r.unit, dbUnit, biomarkerId);
        // Derive factor for ref range scaling from the conversion ratio
        const factor = r.value !== 0 ? converted / r.value : 1;
        return {
          ...r,
          value: parseFloat(converted.toFixed(3)),
          unit: dbUnit,
          // Also scale the extracted reference range so it stays in the same unit as the value
          referenceMin: r.referenceMin != null ? parseFloat((r.referenceMin * factor).toFixed(3)) : null,
          referenceMax: r.referenceMax != null ? parseFloat((r.referenceMax * factor).toFixed(3)) : null,
          // referenceText was in the old unit — clear it if we had a numeric range to convert
          referenceText: r.referenceMin != null ? null : r.referenceText,
          originalValue: r.value,
          originalUnit: labUnitRecorded ?? r.unit,
          conversionApplied: true,
          conversionFactor: factor,
        };
      }
      return { ...r, conversionApplied: false };
    }));
  }, [biomarkerUnits, biomarkerIds, rows]);

  // Effect 4: fetch fuzzy suggestions for each "New" biomarker that has no alias match.
  // Fires whenever rows or knownBiomarkers change. Uses a ref to avoid duplicate fetches.
  useEffect(() => {
    if (knownBiomarkers.length === 0 || rows.length === 0 || readonly) return;
    const newNames = rows
      .map(r => r.biomarkerName.toLowerCase().trim())
      .filter(name => {
        const isNew = !knownBiomarkers.includes(name);
        const hasAlias = !!aliasSuggestions[name];
        const alreadyFetched = fetchedRef.current.has(name);
        return isNew && !hasAlias && !alreadyFetched;
      });
    if (newNames.length === 0) return;

    // Mark as fetched before async to prevent duplicate requests
    newNames.forEach(n => fetchedRef.current.add(n));

    newNames.forEach(name => {
      fetch(`/api/biomarkers/suggest?q=${encodeURIComponent(name)}`)
        .then(r => r.json())
        .then((data: { suggestions: SuggestResult[] }) => {
          if (data.suggestions.length > 0) {
            setFuzzyMatches(prev => ({ ...prev, [name]: data.suggestions }));
          }
        })
        .catch(() => null); // non-critical — silently ignore
    });
  }, [rows, knownBiomarkers, aliasSuggestions, readonly]);

  function updateRow(idx: number, key: keyof RowWithConversion, val: string | number | null) {
    setRows(prev => prev.map((r, i) => i === idx ? { ...r, [key]: val } : r));
  }

  function removeRow(idx: number) {
    setRows(prev => prev.filter((_, i) => i !== idx));
  }

  // Re-extract via the shared pipeline. Handles Gemini auth + the PII consent gate the
  // same way every upload surface does — and never wipes the table on an auth/consent
  // response (the previous bug: setRows(data.results ?? []) on a non-result payload).
  const reExtract = useDocumentExtraction<ExtractionResponse>({
    request: flags => fetch("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reportId, forceClaude: flags.forceClaude, consent: flags.consent }),
    }),
    onResult: data => {
      sessionStorage.setItem(`extraction_${reportId}`, JSON.stringify(data));
      setExtraction(data);
      setRows(data.results ?? []);
      if (data.reportDate) setReportDate(data.reportDate);
      if (data.labName) setLabName(data.labName);
      const findings = data.scanFindings ?? [];
      setScanFindings(findings);
      setSelectedFindings(new Set(findings.map(f => `${f.organ ?? f.finding_type ?? "finding"}-${f.side ?? "x"}-${f.finding_category ?? "x"}-${f.finding_num}`)));
    },
    onError: msg => alert(`Re-extract failed: ${msg}`),
  });

  async function save() {
    setSaving(true);
    try {
      await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reportId,
          reportDate,
          labName: labName || null,
          cyclePhase: cyclePhase || null,
          results: rows.map(r => ({
            biomarkerName: r.biomarkerName,
            categoryName: r.category,
            value: r.value,
            unit: r.unit,
            referenceMin: r.referenceMin,
            referenceMax: r.referenceMax,
            referenceText: r.referenceText ?? null,
            labFlag: r.status === "high" ? "H" : r.status === "low" ? "L" : null,
            labUnit: r.originalUnit ?? null,
            qualitativeResult: r.qualitativeResult ?? null,
            valueOperator: r.valueOperator ?? null,
          })),
          scanFindings: scanFindings.filter(f => selectedFindings.has(`${f.organ ?? f.finding_type ?? "finding"}-${f.side ?? "x"}-${f.finding_category ?? "x"}-${f.finding_num}`)),
        }),
      });
      sessionStorage.removeItem(`extraction_${reportId}`);
      setSaved(true);
      setTimeout(() => router.push("/"), 1200);
    } catch (e) {
      alert(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveInfectionEpisode() {
    setEpisodeSaving(true);
    try {
      await fetch("/api/infections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: episodeLabel || `UTI ${episodeStartDate}`,
          start_date: episodeStartDate,
          end_date: episodeResolved ? (episodeEndDate || episodeStartDate) : null,
          culture: {
            report_id: reportId || null,
            specimen_type: cultureFindings[0]?.specimenType ?? "urine",
            organism_name: cultureOrganism || null,
            viable_count: cultureCount ? Number(cultureCount) : null,
            viable_count_unit: cultureFindings[0]?.viableCountUnit ?? "CFU/mL",
            growth_result: cultureGrowth,
          },
          sensitivities: cultureSensitivities.map(s => ({
            antibiotic: s.antibiotic,
            sensitivity_class: s.sensitivityClass,
          })),
        }),
      });
      setEpisodeSaved(true);
    } catch (e) {
      alert(String(e));
    } finally {
      setEpisodeSaving(false);
    }
  }

  async function saveMetadata() {
    setMetadataSaving(true);
    try {
      await fetch("/api/reports", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reportId,
          reportDate,
          labName: labName || null,
          cyclePhase: cyclePhase || null,
        }),
      });
      setMetadataDirty(false);
      setMetadataSaved(true);
      setTimeout(() => setMetadataSaved(false), 2000);
    } catch (e) {
      alert(String(e));
    } finally {
      setMetadataSaving(false);
    }
  }

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Review & save</h1>
          <p className="page-sub">
            {readonly
              ? "Viewing saved results from this report."
              : (() => {
                  const rt = extraction?.reportType;
                  if (rt === "imaging")      return "Imaging report detected. Review the scan findings below, then save to your timeline.";
                  if (rt === "microbiology") return "Culture report detected. Review the organism and sensitivity panel below, then save as an infection episode.";
                  if (rt === "pathology")    return "Pathology report detected. Review the findings below, then save to your timeline.";
                  if (cultureFindings.length > 0 && rows.length === 0) return "Culture report detected. Review the organism and sensitivity panel below, then save as an infection episode.";
                  if (scanFindings.length > 0 && rows.length === 0)    return "Imaging report detected. Review the scan findings below, then save to your timeline.";
                  return "Review the extracted biomarkers, edit any values, then save to your timeline.";
                })()}
          </p>
        </div>
        {!readonly && (rows.length > 0 || selectedFindings.size > 0) && (
          <div style={{ display: "flex", gap: 10 }}>
            <button className="pill-btn ghost" onClick={() => router.back()}>Cancel</button>
            <button className="pill-btn" onClick={save} disabled={saving || saved}>
              {saved ? "Saved ✓" : saving ? "Saving…"
                : rows.length > 0
                  ? `Save ${rows.length} result${rows.length !== 1 ? "s" : ""}`
                  : `Save ${selectedFindings.size} finding${selectedFindings.size !== 1 ? "s" : ""}`}
            </button>
          </div>
        )}
        {readonly && (
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <span style={{ fontSize: 12, color: "var(--ink-3)" }}>Missing results? Re-run extraction with the latest improvements.</span>
            <button
              className="pill-btn ghost"
              onClick={async () => {
                try {
                  const res = await fetch("/api/extract", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ reportId }),
                  });
                  if (!res.ok) throw new Error(await res.text());
                  const data = await res.json();
                  sessionStorage.setItem(`extraction_${reportId}`, JSON.stringify(data));
                  // Remove readonly param so the page reloads in editable mode
                  router.replace(`/upload/review?reportId=${reportId}`);
                } catch (e) {
                  alert(`Re-extract failed: ${String(e)}`);
                }
              }}
            >
              Re-extract
            </button>
          </div>
        )}
      </div>

      {/* Report metadata */}
      <div className="card" style={{ marginBottom: 24 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 16 }}>
          <div className="form-field">
            <label className="form-label">Report date</label>
            <input className="form-input" type="date" value={reportDate} onChange={e => { setReportDate(e.target.value); setMetadataDirty(true); }} />
          </div>
          <div className="form-field">
            <label className="form-label">Lab / clinic</label>
            <input className="form-input" type="text" value={labName} placeholder="e.g. Quest Diagnostics" onChange={e => { setLabName(e.target.value); setMetadataDirty(true); }} />
          </div>
          <div className="form-field">
            <label className="form-label">Cycle phase (hormones)</label>
            <select className="form-select" value={cyclePhase} onChange={e => { setCyclePhase(e.target.value); setMetadataDirty(true); }}>
              <option value="">Not applicable / unknown</option>
              {CYCLE_PHASES.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
        </div>
        {readonly && metadataDirty && (
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
            <button
              className="pill-btn"
              style={{ fontSize: 12, padding: "6px 16px" }}
              disabled={metadataSaving || metadataSaved}
              onClick={saveMetadata}
            >
              {metadataSaved ? "Saved ✓" : metadataSaving ? "Saving…" : "Save changes"}
            </button>
          </div>
        )}
      </div>

      {!readonly && rows.length > 0 && rows.length < 5 && (
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          gap: 12, marginBottom: 16, padding: "12px 16px",
          background: "oklch(96% 0.03 80)", border: "1px solid oklch(88% 0.06 80)",
          borderRadius: 10,
        }}>
          <span style={{ fontSize: 14, color: "oklch(42% 0.08 60)" }}>
            ⚠️ Only {rows.length} result{rows.length === 1 ? "" : "s"} extracted — the layout may have confused the parser.
          </span>
          <button
            className="pill-btn ghost"
            style={{ whiteSpace: "nowrap", fontSize: 13 }}
            disabled={reExtract.busy || reExtract.reauthing}
            onClick={() => reExtract.start()}
          >
            {reExtract.busy ? "Re-extracting…" : "Re-extract with AI Vision"}
          </button>
        </div>
      )}

      {reExtract.geminiAuthError && (
        <div style={{ marginBottom: 16 }}>
          <GeminiAuthPrompt
            claudeAvailable={reExtract.claudeAvailable}
            reauthing={reExtract.reauthing}
            busy={reExtract.busy}
            onReauth={reExtract.reauth}
            onUseClaude={reExtract.useClaude}
            busyLabel="Re-extracting…"
          />
        </div>
      )}

      {reExtract.needsConsent && (
        <div style={{ marginBottom: 16 }}>
          <PiiConsentGate
            piiFields={reExtract.piiFields}
            busy={reExtract.busy}
            onProceed={reExtract.consentAndContinue}
            onCancel={reExtract.cancelConsent}
          />
        </div>
      )}

      {rows.length === 0 && scanFindings.length === 0 && !readonly && (
        <div className="empty-state">No results extracted yet.</div>
      )}

      {rows.length > 0 && (
        <div className="card flush">
          <table className="review-table">
            <thead>
              <tr>
                <th style={{ paddingLeft: 20, width: 200 }}>Biomarker</th>
                <th style={{ width: 160 }}>Category</th>
                <th style={{ width: 100 }}>Value</th>
                <th style={{ width: 80 }}>Unit</th>
                <th style={{ width: 80 }}>Ref min</th>
                <th style={{ width: 80 }}>Ref max</th>
                <th style={{ width: 90 }}>Status</th>
                {!readonly && <th style={{ width: 40 }}></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const nameLower = row.biomarkerName.toLowerCase().trim();
                const isNew = !knownBiomarkers.includes(nameLower);
                const suggestion = aliasSuggestions[nameLower];
                const suggestionDiffers = suggestion && suggestion.toLowerCase() !== nameLower;
                // Fuzzy matches from API — shown when no alias match and biomarker is "New"
                const fuzzy = isNew && !suggestionDiffers ? (fuzzyMatches[nameLower] ?? []) : [];
                return (
                  <tr key={i} className={row.needsReview ? "review-row-flagged" : undefined}>
                    <td style={{ paddingLeft: 20 }}>
                      {readonly ? row.biomarkerName : (
                        <input className="review-cell-input" value={row.biomarkerName}
                          onChange={e => updateRow(i, "biomarkerName", e.target.value)} />
                      )}
                      {isNew && !readonly && <span className="badge-new">New</span>}
                      {suggestionDiffers && !readonly && (
                        <button className="alias-suggest" onClick={() => updateRow(i, "biomarkerName", suggestion)}>
                          → {suggestion}
                        </button>
                      )}
                      {!readonly && fuzzy.length > 0 && (
                        <div style={{ marginTop: 6, fontSize: 12, color: "var(--ink-3)" }}>
                          <span>Did you mean: </span>
                          {fuzzy.map((s, si) => (
                            <span key={s.id}>
                              {si > 0 && <span style={{ margin: "0 4px" }}>·</span>}
                              <button
                                className="alias-suggest"
                                title={s.unit ? `Canonical unit: ${s.unit}` : undefined}
                                onClick={() => updateRow(i, "biomarkerName", s.name)}
                              >
                                {s.name}{s.unit ? ` (${s.unit})` : ""}
                              </button>
                            </span>
                          ))}
                          <span style={{ marginLeft: 6, opacity: 0.6 }}>or keep as new</span>
                        </div>
                      )}
                    </td>
                    <td>
                      {readonly ? row.category : (
                        <input className="review-cell-input" value={row.category}
                          onChange={e => updateRow(i, "category", e.target.value)} />
                      )}
                    </td>
                    <td>
                      {row.qualitativeResult
                        ? <span style={{ fontSize: 13 }}>{row.qualitativeResult}</span>
                        : readonly ? formatResultValue(row.value, row.valueOperator, null, null) : (
                          <div>
                            {row.needsReview && (
                              <span
                                title="Value format was unusual — please verify this result"
                                style={{ marginRight: 5, fontSize: 12, color: "var(--amber, #d97706)", fontWeight: 700, cursor: "help" }}
                              >⚠</span>
                            )}
                            {row.valueOperator && (
                              <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink)", marginRight: 2, fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)" }}>{row.valueOperator}</span>
                            )}
                            <input className="review-cell-input num" type="number" value={row.value}
                              onChange={e => updateRow(i, "value", parseFloat(e.target.value))} />
                            {row.conversionApplied && (
                              <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
                                {row.originalUnit && `from ${row.originalValue} ${row.originalUnit}`}
                              </div>
                            )}
                          </div>
                        )
                      }
                      {readonly && !row.qualitativeResult && row.conversionApplied && (
                        <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
                          {row.originalUnit && `from ${row.originalValue} ${row.originalUnit}`}
                        </div>
                      )}
                    </td>
                    <td>
                      {readonly ? row.unit : (
                        <input className="review-cell-input" value={row.unit}
                          onChange={e => updateRow(i, "unit", e.target.value)} />
                      )}
                    </td>
                    <td>
                      {readonly ? (row.referenceMin ?? "—") : (
                        <input className="review-cell-input num" type="number"
                          value={row.referenceMin ?? ""}
                          onChange={e => updateRow(i, "referenceMin", e.target.value ? parseFloat(e.target.value) : null)} />
                      )}
                    </td>
                    <td>
                      {readonly ? (row.referenceMax ?? "—") : (
                        <input className="review-cell-input num" type="number"
                          value={row.referenceMax ?? ""}
                          onChange={e => updateRow(i, "referenceMax", e.target.value ? parseFloat(e.target.value) : null)} />
                      )}
                    </td>
                    <td>
                      <span className={`status-pill status-${row.status === "low" || row.status === "high" ? "atrisk" : row.status === "normal" ? "optimal" : "borderline"}`}>
                        {row.status || "—"}
                      </span>
                    </td>
                    {!readonly && (
                      <td style={{ textAlign: "center" }}>
                        <button onClick={() => removeRow(i)} className="row-delete-btn" title="Remove row">
                          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
                            <path d="M1.75 3.5h10.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
                            <path d="M5.25 3.5V2.625C5.25 2.28 5.53 2 5.875 2h2.25C8.47 2 8.75 2.28 8.75 2.625V3.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
                            <path d="M2.625 3.5l.583 7.583A.875.875 0 0 0 4.08 12h5.84a.875.875 0 0 0 .872-.917L11.375 3.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
                            <path d="M5.25 6.5v3M8.75 6.5v3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
                          </svg>
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(() => {
        if (scanFindings.length === 0) return null;

        const findingKey = (f: ScanFindingExtraction) =>
          `${f.organ ?? f.finding_type ?? "finding"}-${f.side ?? "x"}-${f.finding_category ?? "x"}-${f.finding_num}`;

        // Group findings by organ (use organ field if available, fall back to finding_type)
        const groupOrder: string[] = [];
        const findingsByOrgan = new Map<string, ScanFindingExtraction[]>();
        for (const f of scanFindings) {
          const key = f.organ ?? f.finding_type ?? "other";
          if (!findingsByOrgan.has(key)) { findingsByOrgan.set(key, []); groupOrder.push(key); }
          findingsByOrgan.get(key)!.push(f);
        }

        const organLabel: Record<string, string> = {
          kidney: "Kidneys", liver: "Liver", uterus: "Uterus Dimensions",
          fibroid: "Fibroids", ovary: "Ovaries", thyroid: "Thyroid",
          breast: "Breast", joint: "Joints", lung: "Lungs", prostate: "Prostate",
          spleen: "Spleen", gallbladder: "Gallbladder", brain: "Brain",
          adrenal: "Adrenal Glands", pancreas: "Pancreas", bone: "Bone",
        };
        const toLabel = (key: string) =>
          organLabel[key] ?? key.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());

        const findingCategoryLabel: Record<string, string> = {
          measurement: "Dimension", cyst: "Cyst", complex_cyst: "Complex Cyst",
          nodule: "Nodule", mass: "Mass", lesion: "Lesion", fibroid: "Fibroid",
          steatosis: "Steatosis", fibrosis: "Fibrosis", calculus: "Calculus",
          polyp: "Polyp", thickening: "Thickening", hydronephrosis: "Hydronephrosis",
          effusion: "Effusion", stenosis: "Stenosis", osteoarthritis: "Osteoarthritis",
          white_matter_lesion: "White Matter Lesion",
        };
        const toCatLabel = (key: string | null | undefined) =>
          key ? (findingCategoryLabel[key] ?? key.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())) : "";

        return (
          <>
            {groupOrder.map(organKey => {
              const group = findingsByOrgan.get(organKey)!;
              const isFibroid = organKey === "fibroid";
              const isUterus  = organKey === "uterus";

              return (
                <div key={organKey} className="card" style={{ marginTop: 24 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                    <h2 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>
                      {toLabel(organKey)}
                      {isFibroid && (
                        <span style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-3)", marginLeft: 8 }}>
                          {group.length} fibroid{group.length !== 1 ? "s" : ""} extracted
                        </span>
                      )}
                    </h2>
                    {!readonly && (
                      <span style={{ fontSize: 12, color: "var(--ink-3)" }}>Uncheck to exclude from save</span>
                    )}
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {group.map(f => {
                      const key = findingKey(f);
                      const checked = selectedFindings.has(key);
                      const toggle = (on: boolean) => setSelectedFindings(prev => {
                        const next = new Set(prev);
                        if (on) next.add(key); else next.delete(key);
                        return next;
                      });

                      // Dimension string
                      const dimStr = f.dim_x != null
                        ? f.dim_y != null
                          ? `${f.dim_x} × ${f.dim_y}${f.dim_z != null ? ` × ${f.dim_z}` : ""} mm`
                          : `${f.dim_x} mm`
                        : null;

                      // Uterus uses labelled dimension parts
                      const uterusDims = isUterus ? [
                        f.dim_x != null ? `Length ${f.dim_x} mm` : null,
                        f.dim_y != null ? `AP ${f.dim_y} mm` : null,
                        f.dim_z != null ? `Transverse ${f.dim_z} mm` : null,
                      ].filter(Boolean) : null;

                      // Grade badge
                      const gradeBadge = f.grading_system && f.grade ? (
                        <span style={{
                          display: "inline-block",
                          fontSize: 11, fontWeight: 600,
                          padding: "1px 6px", borderRadius: 4,
                          background: "oklch(93% 0.04 240)",
                          color: "oklch(40% 0.1 240)",
                          marginLeft: 8,
                        }}>
                          {f.grading_system} {f.grade}
                        </span>
                      ) : null;

                      return (
                        <div
                          key={key}
                          style={{
                            display: "flex", alignItems: "flex-start", gap: 12,
                            padding: "10px 14px",
                            background: checked ? "var(--surface-2, oklch(97% 0.005 240))" : "var(--surface-1, #f8f8f8)",
                            borderRadius: 8,
                            border: "1px solid var(--border, oklch(92% 0.005 240))",
                            opacity: checked ? 1 : 0.5,
                          }}
                        >
                          {!readonly && (
                            <input
                              type="checkbox"
                              checked={checked}
                              style={{ marginTop: 3, flexShrink: 0 }}
                              onChange={e => toggle(e.target.checked)}
                            />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            {isFibroid ? (
                              <>
                                <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 2 }}>
                                  Fibroid #{f.finding_num}
                                  {dimStr && <span style={{ fontWeight: 400, marginLeft: 10, color: "var(--ink-2)" }}>{dimStr}</span>}
                                  {f.mean_mm != null && <span style={{ fontWeight: 400, marginLeft: 10, color: "var(--ink-2)" }}>Mean {f.mean_mm} mm</span>}
                                  {f.volume_cm3 != null && <span style={{ fontWeight: 400, marginLeft: 10, color: "var(--ink-2)" }}>{f.volume_cm3} cm³</span>}
                                </div>
                                {[f.subtype, f.figo_class, f.location].filter(Boolean).join("  ·  ") && (
                                  <div style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: f.notes ? 2 : 0 }}>
                                    {[f.subtype, f.figo_class, f.location].filter(Boolean).join("  ·  ")}
                                  </div>
                                )}
                              </>
                            ) : isUterus ? (
                              <div style={{ fontSize: 14, color: "var(--ink-2)" }}>
                                {uterusDims!.join("  ·  ")}
                              </div>
                            ) : (
                              <div style={{ fontSize: 14, color: "var(--ink-2)" }}>
                                {[
                                  f.side ? (f.side.charAt(0).toUpperCase() + f.side.slice(1)) : null,
                                  toCatLabel(f.finding_category),
                                  dimStr,
                                  f.mean_mm != null ? `Mean ${f.mean_mm} mm` : null,
                                  f.location,
                                ].filter(Boolean).join("  ·  ")}
                                {gradeBadge}
                              </div>
                            )}
                            {f.notes && <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>{f.notes}</div>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </>
        );
      })()}

      {/* Culture / Infection Episode Card (Migration 28) */}
      {cultureFindings.length > 0 && !readonly && (
        <div className="card" style={{ marginTop: 24 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
            <h2 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>
              Culture Result
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-3)", marginLeft: 8 }}>
                {cultureFindings[0]?.specimenType ?? "urine"} culture
              </span>
            </h2>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={saveEpisode}
                onChange={e => setSaveEpisode(e.target.checked)}
              />
              Save as infection episode
            </label>
          </div>

          {/* Organism + viable count */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
            <div className="form-field">
              <label className="form-label">Organism isolated</label>
              <input
                className="form-input"
                value={cultureOrganism}
                placeholder="e.g. Escherichia coli"
                onChange={e => {
                  setCultureOrganism(e.target.value);
                  setCultureGrowth(e.target.value.trim() ? "Organism Isolated" : "No Growth");
                }}
              />
            </div>
            <div className="form-field">
              <label className="form-label">Viable count (CFU/mL)</label>
              <input
                className="form-input"
                type="number"
                value={cultureCount}
                placeholder="e.g. 100000"
                onChange={e => setCultureCount(e.target.value)}
              />
            </div>
          </div>

          {/* Sensitivity panel */}
          {cultureSensitivities.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-2)", marginBottom: 8 }}>
                Antibiotic Sensitivity Panel
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {cultureSensitivities.map((s, i) => {
                  const colours: Record<string, { bg: string; color: string }> = {
                    S: { bg: "oklch(93% 0.08 145)", color: "oklch(35% 0.12 145)" },
                    I: { bg: "oklch(93% 0.08 80)",  color: "oklch(40% 0.12 80)" },
                    R: { bg: "oklch(93% 0.08 25)",  color: "oklch(38% 0.12 25)" },
                  };
                  const col = colours[s.sensitivityClass] ?? colours.S;
                  return (
                    <div
                      key={i}
                      style={{
                        display: "flex", alignItems: "center", gap: 6,
                        padding: "4px 10px",
                        borderRadius: 6,
                        background: col.bg,
                        fontSize: 13,
                      }}
                    >
                      <span style={{ color: "var(--ink-1)" }}>{s.antibiotic}</span>
                      <select
                        value={s.sensitivityClass}
                        style={{
                          border: "none", background: "transparent",
                          fontWeight: 700, fontSize: 13, color: col.color,
                          cursor: "pointer", padding: 0,
                        }}
                        onChange={e => {
                          const cls = e.target.value as "S" | "I" | "R";
                          setCultureSensitivities(prev =>
                            prev.map((x, j) => j === i ? { ...x, sensitivityClass: cls } : x)
                          );
                        }}
                      >
                        <option value="S">S</option>
                        <option value="I">I</option>
                        <option value="R">R</option>
                      </select>
                    </div>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 6 }}>
                S = Susceptible · I = Intermediate · R = Resistant.
                Resistance is a property of the bacteria in this episode — do not assume it applies to future infections.
              </div>
            </div>
          )}

          {/* Episode metadata */}
          {saveEpisode && (
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 16, marginTop: 4 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-2)", marginBottom: 10 }}>Episode details</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
                <div className="form-field">
                  <label className="form-label">Episode label</label>
                  <input
                    className="form-input"
                    value={episodeLabel}
                    onChange={e => setEpisodeLabel(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Start date</label>
                  <input
                    className="form-input"
                    type="date"
                    value={episodeStartDate}
                    onChange={e => setEpisodeStartDate(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      type="checkbox"
                      checked={episodeResolved}
                      onChange={e => setEpisodeResolved(e.target.checked)}
                    />
                    Resolved (inactive)
                  </label>
                  {episodeResolved && (
                    <input
                      className="form-input"
                      type="date"
                      value={episodeEndDate}
                      placeholder="End date (optional)"
                      onChange={e => setEpisodeEndDate(e.target.value)}
                      style={{ marginTop: 6 }}
                    />
                  )}
                </div>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  className="pill-btn"
                  onClick={saveInfectionEpisode}
                  disabled={episodeSaving || episodeSaved}
                >
                  {episodeSaved ? "Episode saved ✓" : episodeSaving ? "Saving…" : "Save episode"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!readonly && (rows.length > 0 || selectedFindings.size > 0) && (
        <div style={{ marginTop: 24, display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <button className="pill-btn ghost" onClick={() => router.back()}>Cancel</button>
          <button className="pill-btn" onClick={save} disabled={saving || saved}>
            {saved ? "Saved ✓" : saving ? "Saving…"
              : rows.length > 0
                ? `Save ${rows.length} result${rows.length !== 1 ? "s" : ""}`
                : `Save ${selectedFindings.size} finding${selectedFindings.size !== 1 ? "s" : ""}`}
          </button>
        </div>
      )}
    </div>
  );
}

export default function ReviewPage() {
  return (
    <Suspense fallback={<div className="view"><p style={{ color: "var(--ink-3)" }}>Loading…</p></div>}>
      <ReviewContent />
    </Suspense>
  );
}
