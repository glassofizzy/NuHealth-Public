"use client";
import { useRef, useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { ExtractionResponse } from "@/lib/ollama";
import type { Biomarker, Category, LifeEvent } from "@/lib/db";

const CYCLE_PHASES = [
  "Menstruation", "Follicular", "Mid-cycle", "Luteal", "IVF stim",
  "Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester",
];

type UploadTab = "upload" | "paste" | "manual";
type UploadState = "idle" | "uploading" | "extracting" | "error";

export default function UploadPage() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<UploadTab>("upload");
  const [state, setState] = useState<UploadState>("idle");
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const [useAI, setUseAI] = useState(false);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const [pendingReportId, setPendingReportId] = useState<string | null>(null);

  // ── Paste text tab state ────────────────────────────────────────────────
  const [pasteText, setPasteText] = useState("");

  // ── Manual entry tab state ──────────────────────────────────────────────
  const [biomarkers, setBiomarkers] = useState<(Biomarker & { categoryName: string })[]>([]);
  const [lifeEvents, setLifeEvents] = useState<(LifeEvent & { children: LifeEvent[] })[]>([]);
  const [selectedBioId, setSelectedBioId] = useState("");
  const [manualValue, setManualValue] = useState("");
  const [manualUnit, setManualUnit] = useState("");
  const [manualDate, setManualDate] = useState(new Date().toISOString().slice(0, 10));
  const [manualPhase, setManualPhase] = useState("");
  const [manualEventId, setManualEventId] = useState("");

  useEffect(() => {
    // Load biomarkers + categories for the manual entry tab
    fetch("/api/biomarkers")
      .then(r => r.json())
      .then((d: { biomarkers: Biomarker[]; categories: Category[] }) => {
        const catMap = Object.fromEntries(d.categories.map(c => [c.id, c.name]));
        setBiomarkers(d.biomarkers.map(b => ({ ...b, categoryName: catMap[b.category_id] ?? "Other" })));
      })
      .catch(() => null);

    // Load life events for the optional association picker
    fetch("/api/life-events")
      .then(r => r.json())
      .then((evs: (LifeEvent & { children: LifeEvent[] })[]) => setLifeEvents(evs))
      .catch(() => null);
  }, []);

  // When a biomarker is selected, pre-fill unit from its canonical unit
  const selectedBio = biomarkers.find(b => b.id === selectedBioId);
  useEffect(() => {
    if (selectedBio?.unit) setManualUnit(selectedBio.unit);
  }, [selectedBioId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Clipboard paste support ─────────────────────────────────────────────
  useEffect(() => {
    if (tab !== "upload") return;
    function onPaste(e: ClipboardEvent) {
      if (state === "uploading" || state === "extracting") return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const fileItem = items.find(
        i => i.kind === "file" && (i.type.startsWith("image/") || i.type === "application/pdf")
      );
      if (!fileItem) return;
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement ||
          (active instanceof HTMLInputElement && !["checkbox", "radio", "file"].includes(active.type))) return;
      e.preventDefault();
      const file = fileItem.getAsFile();
      if (!file) return;
      const dt = new DataTransfer();
      dt.items.add(file);
      handleFiles(dt.files);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [tab, state, useAI]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── File upload flow ────────────────────────────────────────────────────
  async function runExtraction(reportId: string, opts?: { forceClaude?: boolean }) {
    setState("extracting");
    setError("");
    setGeminiAuthError(false);
    try {
      const extRes = await fetch("/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportId, forceAI: useAI, ...opts }),
      });
      const extData = await extRes.json() as ExtractionResponse & { geminiAuthError?: boolean; claudeAvailable?: boolean; error?: string };
      if (extData.geminiAuthError) {
        setState("idle");
        setGeminiAuthError(true);
        setClaudeAvailable(extData.claudeAvailable ?? false);
        return;
      }
      if (!extRes.ok) throw new Error(extData.error ?? `Server error (${extRes.status})`);
      if (!extData.results?.length && !extData.cultureFindings?.length && !extData.scanFindings?.length) {
        setState("error");
        setError("No biomarkers were extracted. The AI may have had trouble reading the report — try a clearer scan or a different file.");
        return;
      }
      sessionStorage.setItem(`extraction_${reportId}`, JSON.stringify(extData));
      router.push(`/upload/review?reportId=${reportId}`);
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length) return;
    const file = files[0];
    setState("uploading");
    setError("");
    setGeminiAuthError(false);

    try {
      const form = new FormData();
      form.append("file", file);
      const upRes = await fetch("/api/upload", { method: "POST", body: form });
      if (!upRes.ok) throw new Error(await upRes.text());
      const { reportId } = await upRes.json() as { reportId: string; duplicate: boolean };
      setPendingReportId(reportId);
      await runExtraction(reportId);
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }

  async function reauth() {
    setReauthing(true);
    setGeminiAuthError(false);
    try {
      const res = await fetch("/api/auth/gemini-reauth", { method: "POST" });
      const data = await res.json() as { ok: boolean; error?: string };
      if (data.ok && pendingReportId) {
        await runExtraction(pendingReportId);
      } else {
        setState("error");
        setError(data.error ?? "Re-authentication failed — try again.");
      }
    } catch {
      setState("error");
      setError("Could not reach gcloud. Is the Google Cloud SDK installed?");
    }
    setReauthing(false);
  }

  // ── Paste text flow ─────────────────────────────────────────────────────
  async function handlePaste() {
    const text = pasteText.trim();
    if (text.length < 50) {
      setError("Please paste at least 50 characters of lab report text.");
      setState("error");
      return;
    }
    setState("extracting");
    setError("");
    setGeminiAuthError(false);

    try {
      const extRes = await fetch("/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // forceAI: pasted text can come from any source/format, always use LLM
        body: JSON.stringify({ text, forceAI: true }),
      });
      const result = await extRes.json() as ExtractionResponse & {
        reportId?: string; geminiAuthError?: boolean; claudeAvailable?: boolean; error?: string;
      };
      if (result.geminiAuthError) {
        setState("idle");
        setPendingReportId(result.reportId ?? "");
        setGeminiAuthError(true);
        setClaudeAvailable(result.claudeAvailable ?? false);
        return;
      }
      if (!extRes.ok) throw new Error(result.error ?? `Server error (${extRes.status})`);
      if (!result.results?.length && !result.cultureFindings?.length && !result.scanFindings?.length) {
        setState("error");
        setError("No biomarkers were found in the pasted text. Make sure you've copied the full results section of your lab report.");
        return;
      }
      const { reportId, ...extraction } = result;
      sessionStorage.setItem(`extraction_${reportId}`, JSON.stringify(extraction));
      router.push(`/upload/review?reportId=${reportId}`);
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }

  // ── Manual single-value flow ────────────────────────────────────────────
  async function handleManual() {
    if (!selectedBioId || !manualValue || !manualDate) {
      setError("Please fill in the biomarker, value, and date fields.");
      setState("error");
      return;
    }
    const value = parseFloat(manualValue);
    if (isNaN(value) || value < 0) {
      setError("Value must be a positive number.");
      setState("error");
      return;
    }

    setState("uploading"); // re-use "uploading" spinner for the brief API call
    setError("");

    try {
      const newRes = await fetch("/api/reports/new", { method: "POST" });
      if (!newRes.ok) throw new Error(await newRes.text());
      const { reportId } = await newRes.json() as { reportId: string };

      const extraction: ExtractionResponse = {
        reportDate: manualDate,
        labName: null,
        results: [{
          biomarkerName: selectedBio!.name,
          category: selectedBio!.categoryName,
          value,
          unit: manualUnit || selectedBio!.unit || "",
          referenceMin: null,
          referenceMax: null,
          referenceText: null,
          status: null,
        }],
      };
      sessionStorage.setItem(`extraction_${reportId}`, JSON.stringify(extraction));
      // Carry cycle phase + life event association to the review page
      if (manualPhase || manualEventId) {
        sessionStorage.setItem(`meta_${reportId}`, JSON.stringify({
          cyclePhase: manualPhase || null,
          lifeEventId: manualEventId || null,
        }));
      }
      router.push(`/upload/review?reportId=${reportId}`);
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }

  const busy = state === "uploading" || state === "extracting";

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Documents</h1>
          <p className="page-sub">
            Upload, paste, or manually enter your lab results. Everything is processed on this machine.
          </p>
        </div>
      </div>

      {/* Tab switcher */}
      <div style={{ display: "flex", gap: 4, marginBottom: 20, borderBottom: "1px solid var(--border)", paddingBottom: 0 }}>
        {(["upload", "paste", "manual"] as UploadTab[]).map(t => (
          <button
            key={t}
            onClick={() => { setTab(t); setState("idle"); setError(""); }}
            style={{
              padding: "8px 16px",
              fontSize: 14,
              fontWeight: tab === t ? 600 : 400,
              color: tab === t ? "var(--ink-1)" : "var(--ink-3)",
              background: "none",
              border: "none",
              borderBottom: tab === t ? "2px solid var(--ink-1)" : "2px solid transparent",
              cursor: "pointer",
              marginBottom: -1,
              whiteSpace: "nowrap",
            }}
          >
            {t === "upload" ? "Upload file" : t === "paste" ? "Paste text" : "Enter value"}
          </button>
        ))}
      </div>

      {/* Gemini auth error prompt */}
      {geminiAuthError && (
        <div style={{ marginBottom: 20, padding: "14px 18px", background: "var(--surface-2, #f8f8f8)", borderRadius: "var(--rad)", borderLeft: "3px solid var(--c-borderline)", display: "flex", flexDirection: "column", gap: 8 }}>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>🔑 Gemini credentials expired</p>
          <p style={{ margin: 0, fontSize: 12, color: "var(--ink-3)" }}>Re-authenticate to keep using Gemini, or extract with Claude instead.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="pill-btn" onClick={reauth} disabled={reauthing || busy} style={{ fontSize: 12 }}>
              {reauthing ? "Opening browser…" : "Re-authenticate Gemini"}
            </button>
            {claudeAvailable && (
              <button className="pill-btn ghost" onClick={() => pendingReportId && runExtraction(pendingReportId, { forceClaude: true })} disabled={busy || reauthing} style={{ fontSize: 12 }}>
                {busy ? "Extracting…" : "Use Claude Instead"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Error banner */}
      {state === "error" && (
        <div style={{ marginBottom: 20, padding: "14px 18px", background: "var(--c-atrisk-soft)", border: "1px solid var(--c-atrisk)", borderRadius: "var(--rad)", color: "var(--c-atrisk)", fontSize: 14 }}>
          <strong>Error:</strong> {error}
          {error.includes("Ollama") && (
            <div style={{ marginTop: 8, fontSize: 13, opacity: 0.9 }}>
              Install Ollama from <strong>ollama.com</strong>, then run:{" "}
              <code style={{ background: "var(--bg-2)", padding: "2px 6px", borderRadius: 4 }}>ollama pull llama3.2-vision</code>
            </div>
          )}
          <button onClick={() => setState("idle")} style={{ marginTop: 10, fontSize: 12, textDecoration: "underline" }}>Try again</button>
        </div>
      )}

      {/* ── Tab: Upload file ──────────────────────────────────────────────── */}
      {tab === "upload" && (
        <>
        <div
          className={`dropzone ${over ? "over" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); handleFiles(e.dataTransfer.files); }}
          onClick={() => !busy && fileRef.current?.click()}
          style={{ opacity: busy ? 0.7 : 1, pointerEvents: busy ? "none" : undefined }}
        >
          {!busy && (
            <>
              <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" style={{ color: "var(--ink-3)" }}>
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <div className="dropzone-title">Drop a lab report</div>
              <div className="dropzone-sub">PDF, JPG, or PNG — or paste (⌘V). EXIF and identifying metadata are stripped before storage.</div>
              <div className="dropzone-cta">Choose a file</div>
            </>
          )}
          {state === "uploading" && (
            <>
              <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" style={{ color: "var(--ink-3)", animation: "pulse 1.2s ease-in-out infinite" }}>
                <polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" />
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              </svg>
              <div className="dropzone-title">Uploading & scrubbing…</div>
              <div className="dropzone-sub">Stripping EXIF metadata and converting to a clean image.</div>
            </>
          )}
          {state === "extracting" && (
            <>
              <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" style={{ color: "var(--ink-3)", animation: "pulse 1.2s ease-in-out infinite" }}>
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <div className="dropzone-title">Extracting biomarkers…</div>
              <div className="dropzone-sub">Reading your lab report. This may take up to 60 seconds.</div>
            </>
          )}
          <input ref={fileRef} type="file" accept=".pdf,image/*" style={{ display: "none" }}
            onChange={(e) => handleFiles(e.target.files)} />
        </div>
        <label style={{
          display: "flex", alignItems: "center", gap: 8,
          marginTop: 12, fontSize: 13, color: "var(--ink-3)", cursor: "pointer",
          userSelect: "none",
        }}>
          <input
            type="checkbox"
            checked={useAI}
            onChange={e => setUseAI(e.target.checked)}
            style={{ accentColor: "var(--ink-1)", width: 14, height: 14, cursor: "pointer" }}
          />
          Use AI extraction
          <span style={{ color: "var(--ink-4)" }}>— recommended for bilingual or complex reports</span>
        </label>
        </>
      )}

      {/* ── Tab: Paste text ───────────────────────────────────────────────── */}
      {tab === "paste" && (
        <div className="card" style={{ padding: 24 }}>
          <p style={{ fontSize: 14, color: "var(--ink-3)", marginBottom: 16 }}>
            Copy the results section of your lab report and paste it below. The AI will extract all biomarkers, values, and reference ranges.
          </p>
          <textarea
            value={pasteText}
            onChange={e => setPasteText(e.target.value)}
            placeholder={"Paste your lab report text here…\n\nExample:\nTest Name    Result    Reference Range\nGlucose      5.1       3.9 - 5.5 mmol/L\nHbA1c        5.6 %     < 5.7"}
            style={{
              width: "100%", minHeight: 220, fontFamily: "var(--font-mono, monospace)",
              fontSize: 13, padding: "12px 14px", borderRadius: "var(--rad)",
              border: "1px solid var(--border)", background: "var(--bg-2)",
              color: "var(--ink-1)", resize: "vertical", boxSizing: "border-box",
            }}
            disabled={busy}
          />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12 }}>
            <span style={{ fontSize: 12, color: "var(--ink-4)" }}>
              {pasteText.length} characters{pasteText.length < 50 && pasteText.length > 0 ? " — paste more text" : ""}
            </span>
            <button
              className="pill-btn"
              onClick={handlePaste}
              disabled={busy || pasteText.trim().length < 50}
            >
              {state === "extracting" ? "Extracting…" : "Extract biomarkers"}
            </button>
          </div>
        </div>
      )}

      {/* ── Tab: Enter value ──────────────────────────────────────────────── */}
      {tab === "manual" && (
        <div className="card" style={{ padding: 24 }}>
          <p style={{ fontSize: 14, color: "var(--ink-3)", marginBottom: 20 }}>
            Enter a single biomarker result — useful for home monitor readings or a value from a patient portal.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}>

            {/* Biomarker */}
            <div className="form-field" style={{ gridColumn: "1 / -1" }}>
              <label className="form-label">Biomarker <span style={{ color: "var(--c-atrisk)" }}>*</span></label>
              <select className="form-select" value={selectedBioId} onChange={e => setSelectedBioId(e.target.value)} required disabled={busy}>
                <option value="">Select a biomarker…</option>
                {biomarkers.map(b => (
                  <option key={b.id} value={b.id}>{b.name} ({b.categoryName})</option>
                ))}
              </select>
            </div>

            {/* Value */}
            <div className="form-field">
              <label className="form-label">Result value <span style={{ color: "var(--c-atrisk)" }}>*</span></label>
              <input className="form-input num" type="number" step="any" min="0"
                value={manualValue} onChange={e => setManualValue(e.target.value)}
                placeholder="e.g. 5.1" required disabled={busy} />
            </div>

            {/* Unit */}
            <div className="form-field">
              <label className="form-label">Unit of measurement</label>
              <input className="form-input" type="text"
                value={manualUnit} onChange={e => setManualUnit(e.target.value)}
                placeholder={selectedBio?.unit ?? "e.g. mmol/L"} disabled={busy} />
              {selectedBio?.unit && manualUnit !== selectedBio.unit && (
                <p style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
                  Canonical unit: {selectedBio.unit}
                </p>
              )}
            </div>

            {/* Date of test */}
            <div className="form-field">
              <label className="form-label">Date of test <span style={{ color: "var(--c-atrisk)" }}>*</span></label>
              <input className="form-input" type="date" value={manualDate}
                onChange={e => setManualDate(e.target.value)} required disabled={busy} />
            </div>

            {/* Cycle phase */}
            <div className="form-field">
              <label className="form-label">Cycle phase</label>
              <select className="form-select" value={manualPhase} onChange={e => setManualPhase(e.target.value)} disabled={busy}>
                <option value="">Not applicable / unknown</option>
                {CYCLE_PHASES.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>

            {/* Life event (optional) */}
            {lifeEvents.length > 0 && (
              <div className="form-field">
                <label className="form-label">Life event (optional)</label>
                <select className="form-select" value={manualEventId} onChange={e => setManualEventId(e.target.value)} disabled={busy}>
                  <option value="">None</option>
                  {lifeEvents.map(ev => (
                    <option key={ev.id} value={ev.id}>
                      {ev.label} ({ev.start_date}{ev.end_date ? ` – ${ev.end_date}` : ""})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 24 }}>
            <button
              className="pill-btn"
              onClick={handleManual}
              disabled={busy || !selectedBioId || !manualValue || !manualDate}
            >
              {state === "uploading" ? "Adding…" : "Add to review"}
            </button>
          </div>
        </div>
      )}

      <ReportList />
    </div>
  );
}

function ReportList() {
  const [reports, setReports] = useState<{ id: string; report_date: string; lab_name: string | null; result_count: number }[] | null>(null);

  if (reports === null) {
    fetch("/api/reports").then(r => r.json()).then(setReports).catch(() => setReports([]));
    return null;
  }

  if (!reports.length) return <p style={{ color: "var(--ink-3)", marginTop: 32, fontSize: 14 }}>No reports yet — upload your first lab report above.</p>;

  return (
    <div className="doc-list">
      {reports.map(r => (
        <Link key={r.id} href={`/upload/review?reportId=${r.id}&readonly=1`} style={{ display: "contents" }}>
          <div className="doc-row">
            <div className="doc-icon">PDF</div>
            <div>
              <div className="doc-name">{r.lab_name || "Lab report"}</div>
              <div className="doc-meta">{new Date(r.report_date).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</div>
            </div>
            <div className="doc-count num">{r.result_count}</div>
            <div className="doc-status">Processed</div>
          </div>
        </Link>
      ))}
    </div>
  );
}
