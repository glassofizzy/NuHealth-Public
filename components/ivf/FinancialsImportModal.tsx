"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import type { IvfExpenseItem, IvfCoverageEntry, ExpenseCategory, CoverageType } from "@/lib/db";
import type { FinancialExtractResult } from "@/app/api/ivf/cycles/[id]/expenses/extract/route";
import { useDocumentExtraction } from "@/hooks/useDocumentExtraction";
import { UPLOAD_ACCEPT, isExtractableFileType } from "@/lib/uploadAccept";
import GeminiAuthPrompt from "@/components/upload/GeminiAuthPrompt";
import PiiConsentGate from "@/components/upload/PiiConsentGate";

interface Props {
  cycleId: string;
  onImported: (
    expenses: Omit<IvfExpenseItem, "id" | "cycle_id" | "created_at">[],
    coverage: Omit<IvfCoverageEntry, "id" | "cycle_id" | "created_at">[],
  ) => Promise<void>;
  onClose: () => void;
}

type Tab = "text" | "file";
type Step = "input" | "review" | "saving";

const EXPENSE_CATEGORY_LABELS: Record<string, string> = {
  medication: "Medication",
  monitoring: "Monitoring visit",
  retrieval: "Egg retrieval",
  embryology: "Embryology lab",
  pgt_a: "PGT-A testing",
  storage: "Embryo storage",
  other: "Other",
};

const COVERAGE_TYPE_LABELS: Record<string, string> = {
  medisave: "Medisave",
  insurance: "Insurance",
  grant: "Government grant",
  other: "Other",
};

function mergeMedications(
  expenses: FinancialExtractResult["expenses"],
): FinancialExtractResult["expenses"] {
  const out: typeof expenses = [];
  for (const e of expenses) {
    if (e.category !== "medication") {
      out.push(e);
      continue;
    }
    const key = e.name.trim().toLowerCase();
    const existing = out.find(
      m => m.category === "medication" && m.name.trim().toLowerCase() === key,
    );
    if (existing) {
      existing.total_amount += e.total_amount;
      if (existing.quantity != null && e.quantity != null) {
        existing.quantity += e.quantity;
        existing.cost_per_unit = existing.total_amount / existing.quantity;
      } else if (e.quantity != null) {
        existing.quantity = e.quantity;
      }
      if (!existing.unit && e.unit) existing.unit = e.unit;
    } else {
      out.push({ ...e });
    }
  }
  return out;
}

function fmt(amount: number, currency: string): string {
  const sym = currency === "SGD" ? "S$" : currency === "GBP" ? "£" : currency === "EUR" ? "€" : "$";
  return `${sym}${amount.toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function FinancialsImportModal({ cycleId, onImported, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("text");
  const [step, setStep] = useState<Step>("input");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FinancialExtractResult | null>(null);
  const [selectedExpenses, setSelectedExpenses] = useState<boolean[]>([]);
  const [selectedCoverage, setSelectedCoverage] = useState<boolean[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Keep the latest tab/text/file available to the request closure without re-creating it.
  const inputRef = useRef({ tab, text, file });
  inputRef.current = { tab, text, file };

  const request = useCallback((flags: { forceClaude?: boolean; consent?: boolean }) => {
    const { tab: t, text: txt, file: f } = inputRef.current;
    if (t === "text") {
      return fetch(`/api/ivf/cycles/${cycleId}/expenses/extract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: txt, forceClaude: flags.forceClaude, consent: flags.consent }),
      });
    }
    const fd = new FormData();
    fd.append("file", f!);
    if (flags.forceClaude) fd.append("forceClaude", "true");
    if (flags.consent) fd.append("consent", "true");
    return fetch(`/api/ivf/cycles/${cycleId}/expenses/extract`, { method: "POST", body: fd });
  }, [cycleId]);

  const ext = useDocumentExtraction<FinancialExtractResult>({
    request,
    onResult: j => {
      const merged = { ...j, expenses: mergeMedications(j.expenses) };
      setResult(merged);
      setSelectedExpenses(merged.expenses.map(() => true));
      setSelectedCoverage(merged.coverage.map(() => true));
      setStep("review");
    },
    onError: setError,
  });

  const startExtract = () => {
    setError(null);
    if (tab === "text" && !text.trim()) { setError("Paste some text first."); return; }
    if (tab === "file" && !file) { setError("Choose a file first."); return; }
    ext.start();
  };

  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (ext.busy || step !== "input") return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const fileItem = items.find(i => i.kind === "file" && isExtractableFileType(i.type));
      if (!fileItem) return;
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement ||
          (active instanceof HTMLInputElement && !["checkbox", "radio", "file"].includes(active.type))) return;
      e.preventDefault();
      const pasted = fileItem.getAsFile();
      if (pasted) { setFile(pasted); setTab("file"); }
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [ext.busy, step]);

  const handleConfirm = async () => {
    if (!result) return;
    setStep("saving");
    const expenses = result.expenses
      .filter((_, i) => selectedExpenses[i])
      .map(e => ({
        category: e.category as ExpenseCategory,
        name: e.name,
        quantity: e.quantity,
        unit: e.unit,
        cost_per_unit: e.cost_per_unit,
        total_amount: e.total_amount,
        currency: e.currency,
        notes: null,
      }));
    const coverage = result.coverage
      .filter((_, i) => selectedCoverage[i])
      .map(c => ({
        coverage_type: c.coverage_type as CoverageType,
        provider_name: c.provider_name,
        amount: c.amount,
        currency: c.currency,
        notes: null,
      }));
    await onImported(expenses, coverage);
  };

  const overlayStyle: React.CSSProperties = {
    position: "fixed", inset: 0,
    background: "rgba(0,0,0,0.5)",
    display: "flex", alignItems: "center", justifyContent: "center",
    zIndex: 1000,
    padding: "24px",
  };

  const modalStyle: React.CSSProperties = {
    background: "var(--surface)",
    borderRadius: "var(--rad-lg)",
    width: "100%",
    maxWidth: "520px",
    maxHeight: "80vh",
    display: "flex",
    flexDirection: "column",
    boxShadow: "0 24px 64px rgba(0,0,0,0.2)",
  };

  const headerStyle: React.CSSProperties = {
    padding: "20px 24px 0",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  };

  const bodyStyle: React.CSSProperties = {
    padding: "16px 24px 24px",
    overflowY: "auto",
    flex: 1,
  };

  return (
    <div style={overlayStyle} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={modalStyle}>
        <div style={headerStyle}>
          <h3 style={{ margin: 0, fontSize: "15px", fontWeight: "600" }}>Import from receipt</h3>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: "20px", color: "var(--ink-3)", lineHeight: 1 }}>×</button>
        </div>

        <div style={bodyStyle}>
          {step === "input" && (
            <>
              {/* PII note */}
              <p style={{ fontSize: "12px", color: "var(--ink-3)", marginBottom: "12px" }}>
                For image/PDF uploads, a local PII scan runs before any cloud processing. You can review extracted items before saving.
              </p>

              {/* Tab toggle */}
              <div style={{ display: "flex", gap: "4px", marginBottom: "16px" }}>
                {(["text", "file"] as Tab[]).map(t => (
                  <button
                    key={t}
                    onClick={() => setTab(t)}
                    style={{
                      padding: "6px 14px",
                      borderRadius: "999px",
                      border: "1px solid var(--hair)",
                      background: tab === t ? "var(--ink)" : "var(--surface)",
                      color: tab === t ? "var(--bg)" : "var(--ink)",
                      fontSize: "12px",
                      cursor: "pointer",
                      fontWeight: tab === t ? "500" : "400",
                    }}
                  >
                    {t === "text" ? "Paste text" : "Upload file"}
                  </button>
                ))}
              </div>

              {tab === "text" ? (
                <textarea
                  value={text}
                  onChange={e => setText(e.target.value)}
                  placeholder="Paste a pharmacy price list, clinic invoice, insurance statement, or any cost-related text…"
                  rows={9}
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--hair)",
                    fontSize: "13px",
                    resize: "vertical",
                    background: "var(--surface-2)",
                    color: "var(--ink)",
                    fontFamily: "inherit",
                    outline: "none",
                  }}
                />
              ) : (
                <div>
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    style={{
                      border: "1.5px dashed var(--hair)",
                      borderRadius: "10px",
                      padding: "32px 24px",
                      textAlign: "center",
                      cursor: "pointer",
                      color: "var(--ink-3)",
                      fontSize: "13px",
                    }}
                  >
                    {file ? (
                      <span style={{ color: "var(--ink)" }}>{file.name}</span>
                    ) : (
                      <>Click to choose a receipt image or invoice PDF<br />
                        <span style={{ fontSize: "11px", opacity: 0.7 }}>JPG, PNG, HEIC, PDF — or paste (⌘V)</span>
                      </>
                    )}
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={UPLOAD_ACCEPT}
                    style={{ display: "none" }}
                    onChange={e => setFile(e.target.files?.[0] ?? null)}
                  />
                </div>
              )}

              {ext.geminiAuthError && (
                <GeminiAuthPrompt
                  claudeAvailable={ext.claudeAvailable}
                  reauthing={ext.reauthing}
                  busy={ext.busy}
                  onReauth={ext.reauth}
                  onUseClaude={ext.useClaude}
                />
              )}

              {ext.needsConsent && (
                <PiiConsentGate
                  piiFields={ext.piiFields}
                  busy={ext.busy}
                  onProceed={ext.consentAndContinue}
                  onCancel={ext.cancelConsent}
                />
              )}

              {error && (
                <p style={{ color: "var(--c-atrisk)", fontSize: "12px", marginTop: "8px" }}>{error}</p>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "16px" }}>
                <button onClick={onClose} style={cancelBtnStyle}>Cancel</button>
                <button
                  onClick={startExtract}
                  disabled={ext.busy || ext.reauthing}
                  style={{
                    ...primaryBtnStyle,
                    opacity: (ext.busy || ext.reauthing) ? 0.6 : 1,
                    cursor: (ext.busy || ext.reauthing) ? "default" : "pointer",
                  }}
                >
                  {ext.busy ? "Extracting…" : "Extract costs"}
                </button>
              </div>
            </>
          )}

          {step === "review" && result && (
            <>
              {result.expenses.length === 0 && result.coverage.length === 0 ? (
                <p style={{ color: "var(--ink-3)", fontSize: "13px", textAlign: "center", padding: "24px 0" }}>
                  No cost items could be extracted. Try pasting more detailed text or a clearer image.
                </p>
              ) : (
                <>
                  {result.expenses.length > 0 && (
                    <div style={{ marginBottom: "16px" }}>
                      <p style={reviewSubhead}>Expenses ({result.expenses.length})</p>
                      {result.expenses.map((e, i) => (
                        <label key={i} style={reviewRow}>
                          <input
                            type="checkbox"
                            checked={selectedExpenses[i] ?? true}
                            onChange={ev => setSelectedExpenses(prev => prev.map((v, j) => j === i ? ev.target.checked : v))}
                            style={{ marginRight: "10px", flexShrink: 0 }}
                          />
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ fontWeight: "500" }}>{e.name}</span>
                            <span style={{ color: "var(--ink-3)", fontSize: "11px", marginLeft: "6px" }}>
                              {EXPENSE_CATEGORY_LABELS[e.category] ?? e.category}
                              {e.quantity != null && e.unit ? ` · ${e.quantity} ${e.unit}` : ""}
                              {e.cost_per_unit != null ? ` · ${fmt(e.cost_per_unit, e.currency)}/unit` : ""}
                            </span>
                          </span>
                          <span style={{ fontWeight: "600", flexShrink: 0, marginLeft: "12px" }}>
                            {fmt(e.total_amount, e.currency)}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}

                  {result.coverage.length > 0 && (
                    <div style={{ marginBottom: "16px" }}>
                      <p style={reviewSubhead}>Coverage ({result.coverage.length})</p>
                      {result.coverage.map((c, i) => (
                        <label key={i} style={reviewRow}>
                          <input
                            type="checkbox"
                            checked={selectedCoverage[i] ?? true}
                            onChange={ev => setSelectedCoverage(prev => prev.map((v, j) => j === i ? ev.target.checked : v))}
                            style={{ marginRight: "10px", flexShrink: 0 }}
                          />
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ fontWeight: "500" }}>{COVERAGE_TYPE_LABELS[c.coverage_type] ?? c.coverage_type}</span>
                            {c.provider_name && (
                              <span style={{ color: "var(--ink-3)", fontSize: "11px", marginLeft: "6px" }}>
                                {c.provider_name}
                              </span>
                            )}
                          </span>
                          <span style={{ fontWeight: "600", flexShrink: 0, marginLeft: "12px", color: "var(--c-optimal)" }}>
                            {fmt(c.amount, c.currency)}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </>
              )}

              <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", marginTop: "8px" }}>
                <button onClick={() => setStep("input")} style={cancelBtnStyle}>← Back</button>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button onClick={onClose} style={cancelBtnStyle}>Cancel</button>
                  <button
                    onClick={handleConfirm}
                    disabled={
                      selectedExpenses.every(v => !v) && selectedCoverage.every(v => !v)
                    }
                    style={{
                      ...primaryBtnStyle,
                      opacity: (selectedExpenses.some(Boolean) || selectedCoverage.some(Boolean)) ? 1 : 0.5,
                    }}
                  >
                    Save selected
                  </button>
                </div>
              </div>
            </>
          )}

          {step === "saving" && (
            <div style={{ textAlign: "center", padding: "32px 0", color: "var(--ink-3)", fontSize: "13px" }}>
              Saving…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const primaryBtnStyle: React.CSSProperties = {
  padding: "8px 18px",
  borderRadius: "8px",
  border: "none",
  background: "var(--ink)",
  color: "var(--bg)",
  fontSize: "13px",
  fontWeight: "500",
  cursor: "pointer",
};

const cancelBtnStyle: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: "8px",
  border: "1px solid var(--hair)",
  background: "none",
  color: "var(--ink)",
  fontSize: "13px",
  cursor: "pointer",
};

const reviewSubhead: React.CSSProperties = {
  fontSize: "11px",
  fontWeight: "600",
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "var(--ink-3)",
  marginBottom: "6px",
};

const reviewRow: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  padding: "8px 10px",
  borderRadius: "6px",
  cursor: "pointer",
  marginBottom: "2px",
  fontSize: "13px",
};
