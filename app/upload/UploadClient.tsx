"use client";
import { useRef, useState, useEffect, useCallback, useId } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { ExtractionResponse } from "@/lib/ollama";
import type { Biomarker, Category } from "@/lib/db";
import { useDocumentExtraction } from "@/hooks/useDocumentExtraction";
import { UPLOAD_ACCEPT, isExtractableFileType } from "@/lib/uploadAccept";
import GeminiAuthPrompt from "@/components/upload/GeminiAuthPrompt";
import PiiConsentGate from "@/components/upload/PiiConsentGate";

const CYCLE_PHASES = [
  "Menstruation", "Follicular", "Mid-cycle", "Luteal", "IVF stim",
  "Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester",
];

type UploadTab = "upload" | "paste" | "manual";
type UploadState = "idle" | "uploading" | "extracting" | "error";

export default function UploadClient() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<UploadTab>("upload");
  const [state, setState] = useState<UploadState>("idle");
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);

  // Current extraction request mode — read by the shared hook's request closure.
  const modeRef = useRef<{ kind: "file"; reportId: string } | { kind: "paste"; text: string } | null>(null);

  const request = useCallback((flags: { forceClaude?: boolean; consent?: boolean }) => {
    const m = modeRef.current!;
    const body = m.kind === "file"
      ? { reportId: m.reportId, forceClaude: flags.forceClaude, consent: flags.consent }
      : { text: m.text, forceClaude: flags.forceClaude, consent: flags.consent };
    return fetch("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }, []);

  const ext = useDocumentExtraction<ExtractionResponse & { reportId?: string }>({
    request,
    onResult: data => {
      const m = modeRef.current;
      const reportId = data.reportId ?? (m?.kind === "file" ? m.reportId : "");
      if (!data.results?.length && !data.cultureFindings?.length && !data.scanFindings?.length) {
        setState("error");
        setError("No biomarkers were extracted. The AI may have had trouble reading the report — try a clearer scan or a different file.");
        return;
      }
      const { reportId: _omit, ...extraction } = data;
      void _omit;
      sessionStorage.setItem(`extraction_${reportId}`, JSON.stringify(extraction));
      router.push(`/upload/review?reportId=${reportId}`);
    },
    onError: msg => { setState("error"); setError(msg); },
  });

  // ── Paste text tab state ────────────────────────────────────────────────
  const [pasteText, setPasteText] = useState("");

  // ── Manual entry tab state ──────────────────────────────────────────────
  const [biomarkers, setBiomarkers] = useState<(Biomarker & { categoryName: string })[]>([]);
  const [selectedBioId, setSelectedBioId] = useState("");
  const [bioSearch, setBioSearch] = useState("");
  const [bioOpen, setBioOpen] = useState(false);
  const bioComboRef = useRef<HTMLDivElement>(null);
  const bioInputId = useId();
  const [manualValue, setManualValue] = useState("");
  const [manualUnit, setManualUnit] = useState("");
  const [manualDate, setManualDate] = useState(new Date().toISOString().slice(0, 10));
  const [manualPhase, setManualPhase] = useState("");

  useEffect(() => {
    // Load biomarkers + categories for the manual entry tab
    fetch("/api/biomarkers")
      .then(r => r.json())
      .then((d: { biomarkers: Biomarker[]; categories: Category[] }) => {
        const catMap = Object.fromEntries(d.categories.map(c => [c.id, c.name]));
        setBiomarkers(d.biomarkers.map(b => ({ ...b, categoryName: catMap[b.category_id] ?? "Other" })));
      })
      .catch(() => null);
  }, []);

  // When a biomarker is selected, pre-fill unit from its canonical unit
  const selectedBio = biomarkers.find(b => b.id === selectedBioId);
  useEffect(() => {
    if (selectedBio?.unit) setManualUnit(selectedBio.unit);
  }, [selectedBioId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close biomarker dropdown on outside click
  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (bioComboRef.current && !bioComboRef.current.contains(e.target as Node)) {
        setBioOpen(false);
      }
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  // ── Clipboard paste support ─────────────────────────────────────────────
  useEffect(() => {
    if (tab !== "upload") return;
    function onPaste(e: ClipboardEvent) {
      if (state === "uploading" || ext.busy) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const fileItem = items.find(i => i.kind === "file" && isExtractableFileType(i.type));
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
  }, [tab, state, ext.busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── File upload flow ────────────────────────────────────────────────────
  async function handleFiles(files: FileList | null) {
    if (!files?.length) return;
    const file = files[0];
    setState("uploading");
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const upRes = await fetch("/api/upload", { method: "POST", body: form });
      if (!upRes.ok) throw new Error(await upRes.text());
      const { reportId } = await upRes.json() as { reportId: string; duplicate: boolean };
      modeRef.current = { kind: "file", reportId };
      setState("idle");
      await ext.start();
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }

  // ── Paste text flow ─────────────────────────────────────────────────────
  async function handlePaste() {
    const text = pasteText.trim();
    if (text.length < 50) {
      setError("Please paste at least 50 characters of lab report text.");
      setState("error");
      return;
    }
    setError("");
    modeRef.current = { kind: "paste", text };
    await ext.start();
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
      // Carry the cycle phase to the review page
      if (manualPhase) {
        sessionStorage.setItem(`meta_${reportId}`, JSON.stringify({ cyclePhase: manualPhase }));
      }
      router.push(`/upload/review?reportId=${reportId}`);
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }

  const busy = state === "uploading" || ext.busy;

  return (
    <>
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
      {ext.geminiAuthError && (
        <GeminiAuthPrompt
          claudeAvailable={ext.claudeAvailable}
          reauthing={ext.reauthing}
          busy={ext.busy}
          onReauth={ext.reauth}
          onUseClaude={ext.useClaude}
        />
      )}

      {/* Pre-cloud PII consent gate */}
      {ext.needsConsent && (
        <PiiConsentGate
          piiFields={ext.piiFields}
          busy={ext.busy}
          onProceed={ext.consentAndContinue}
          onCancel={() => { ext.cancelConsent(); setState("idle"); }}
        />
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
          {ext.busy && (
            <>
              <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" style={{ color: "var(--ink-3)", animation: "pulse 1.2s ease-in-out infinite" }}>
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <div className="dropzone-title">Extracting biomarkers…</div>
              <div className="dropzone-sub">Reading your lab report. This may take up to 60 seconds.</div>
            </>
          )}
          <input ref={fileRef} type="file" accept={UPLOAD_ACCEPT} style={{ display: "none" }}
            onChange={(e) => handleFiles(e.target.files)} />
        </div>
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
              {ext.busy ? "Extracting…" : "Extract biomarkers"}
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

            {/* Biomarker — searchable combobox */}
            <div className="form-field" style={{ gridColumn: "1 / -1" }} ref={bioComboRef}>
              <label className="form-label" htmlFor={bioInputId}>Biomarker <span style={{ color: "var(--c-atrisk)" }}>*</span></label>
              <div style={{ position: "relative" }}>
                <input
                  id={bioInputId}
                  className="form-input"
                  type="text"
                  autoComplete="off"
                  disabled={busy}
                  placeholder={selectedBio ? `${selectedBio.name} (${selectedBio.categoryName})` : "Search biomarkers…"}
                  value={bioSearch}
                  onFocus={() => setBioOpen(true)}
                  onChange={e => { setBioSearch(e.target.value); setSelectedBioId(""); setBioOpen(true); }}
                  style={{ paddingRight: 32 }}
                />
                {/* chevron / clear */}
                {selectedBioId ? (
                  <button
                    type="button"
                    aria-label="Clear selection"
                    disabled={busy}
                    onClick={() => { setSelectedBioId(""); setBioSearch(""); setBioOpen(true); }}
                    style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: 16, lineHeight: 1, padding: "0 2px" }}
                  >×</button>
                ) : (
                  <span style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", pointerEvents: "none", color: "var(--ink-3)", fontSize: 12 }}>▾</span>
                )}

                {/* dropdown list */}
                {bioOpen && !busy && (() => {
                  const q = bioSearch.trim().toLowerCase();
                  const filtered = q
                    ? biomarkers.filter(b => b.name.toLowerCase().includes(q) || b.categoryName.toLowerCase().includes(q))
                    : biomarkers;
                  return filtered.length === 0 ? null : (
                    <ul
                      role="listbox"
                      style={{
                        position: "absolute", zIndex: 50, top: "calc(100% + 4px)", left: 0, right: 0,
                        background: "var(--surface-1, #fff)", border: "1px solid var(--ink-5, #ddd)",
                        borderRadius: 6, boxShadow: "0 4px 16px rgba(0,0,0,.08)",
                        maxHeight: 240, overflowY: "auto", margin: 0, padding: "4px 0", listStyle: "none",
                      }}
                    >
                      {filtered.map(b => (
                        <li
                          key={b.id}
                          role="option"
                          aria-selected={b.id === selectedBioId}
                          onMouseDown={e => {
                            e.preventDefault();
                            setSelectedBioId(b.id);
                            setBioSearch("");
                            setBioOpen(false);
                          }}
                          style={{
                            padding: "8px 12px", cursor: "pointer", fontSize: 14,
                            background: b.id === selectedBioId ? "var(--ink-6, #f3f3f0)" : "transparent",
                          }}
                          onMouseEnter={e => (e.currentTarget.style.background = "var(--ink-6, #f3f3f0)")}
                          onMouseLeave={e => (e.currentTarget.style.background = b.id === selectedBioId ? "var(--ink-6, #f3f3f0)" : "transparent")}
                        >
                          <span>{b.name}</span>
                          <span style={{ marginLeft: 6, fontSize: 12, color: "var(--ink-3)" }}>({b.categoryName})</span>
                        </li>
                      ))}
                    </ul>
                  );
                })()}
              </div>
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
    </>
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
