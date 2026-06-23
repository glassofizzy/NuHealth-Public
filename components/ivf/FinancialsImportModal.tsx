"use client";

import { useState, useRef, useEffect } from "react";
import type { IvfExpenseItem, IvfCoverageEntry, ExpenseCategory, CoverageType } from "@/lib/db";
import type { FinancialExtractResult } from "@/app/api/ivf/cycles/[id]/expenses/extract/route";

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
  const [extracting, setExtracting] = useState(false);
  const [result, setResult] = useState<FinancialExtractResult | null>(null);
  const [selectedExpenses, setSelectedExpenses] = useState<boolean[]>([]);
  const [selectedCoverage, setSelectedCoverage] = useState<boolean[]>([]);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleExtract = async (opts?: { forceClaude?: boolean }) => {
    setError(null);
    setGeminiAuthError(false);
    setExtracting(true);
    try {
      let res: Response;
      if (tab === "text") {
        if (!text.trim()) { setError("Paste some text first."); setExtracting(false); return; }
        res = await fetch(`/api/ivf/cycles/${cycleId}/expenses/extract`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, forceClaude: opts?.forceClaude }),
        });
      } else {
        if (!file) { setError("Choose a file first."); setExtracting(false); return; }
        const fd = new FormData();
        fd.append("file", file);
        if (opts?.forceClaude) fd.append("forceClaude", "true");
        res = await fetch(`/api/ivf/cycles/${cycleId}/expenses/extract`, {
          method: "POST",
          body: fd,
        });
      }

      const j = await res.json().catch(() => ({})) as FinancialExtractResult & { geminiAuthError?: boolean; claudeAvailable?: boolean; error?: string };

      if (j.geminiAuthError) {
        setGeminiAuthError(true);
        setClaudeAvailable(j.claudeAvailable ?? false);
        setExtracting(false);
        return;
      }

      if (!res.ok) {
        setError(j.error ?? "Extraction failed");
        setExtracting(false);
        return;
      }

      const merged = { ...j, expenses: mergeMedications(j.expenses) };
      setResult(merged);
      setSelectedExpenses(merged.expenses.map(() => true));
      setSelectedCoverage(merged.coverage.map(() => true));
      setStep("review");
    } catch (err) {
      setError(String(err));
    } finally {
      setExtracting(false);
    }
  };

  async function reauth() {
    setReauthing(true);
    setGeminiAuthError(false);
    try {
      const res = await fetch("/api/auth/gemini-reauth", { method: "POST" });
      const data = await res.json() as { ok: boolean; error?: string };
      if (data.ok) await handleExtract();
      else setError(data.error ?? "Re-authentication failed — try again.");
    } catch {
      setError("Could not reach gcloud. Is the Google Cloud SDK installed?");
    }
    setReauthing(false);
  }

  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (extracting || step !== "input") return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const fileItem = items.find(
        i => i.kind === "file" && (i.type.startsWith("image/") || i.type === "application/pdf")
      );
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
  }, [extracting, step]); // eslint-disable-line react-hooks/exhaustive-deps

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
                    accept=".jpg,.jpeg,.png,.heic,.heif,.pdf"
                    style={{ display: "none" }}
                    onChange={e => setFile(e.target.files?.[0] ?? null)}
                  />
                </div>
              )}

              {geminiAuthError && (
                <div style={{ marginTop: "10px", padding: "10px 14px", background: "var(--surface-2, #f8f8f8)", borderRadius: 8, borderLeft: "3px solid var(--c-borderline)", display: "flex", flexDirection: "column", gap: 6 }}>
                  <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>🔑 Gemini credentials expired</p>
                  <p style={{ margin: 0, fontSize: 11, color: "var(--ink-3)" }}>Re-authenticate to keep using Gemini, or extract with Claude instead.</p>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button className="pill-btn" onClick={reauth} disabled={reauthing || extracting} style={{ fontSize: 11 }}>
                      {reauthing ? "Opening browser…" : "Re-authenticate Gemini"}
                    </button>
                    {claudeAvailable && (
                      <button className="pill-btn ghost" onClick={() => handleExtract({ forceClaude: true })} disabled={extracting || reauthing} style={{ fontSize: 11 }}>
                        {extracting ? "Extracting…" : "Use Claude Instead"}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {error && (
                <p style={{ color: "var(--c-atrisk)", fontSize: "12px", marginTop: "8px" }}>{error}</p>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "16px" }}>
                <button onClick={onClose} style={cancelBtnStyle}>Cancel</button>
                <button
                  onClick={() => handleExtract()}
                  disabled={extracting || reauthing}
                  style={{
                    ...primaryBtnStyle,
                    opacity: (extracting || reauthing) ? 0.6 : 1,
                    cursor: (extracting || reauthing) ? "default" : "pointer",
                  }}
                >
                  {extracting ? "Extracting…" : "Extract costs"}
                </button>
              </div>
            </>
          )}

          {step === "review" && result && (
            <>
              {result.piiDetected && (
                <div style={{
                  background: "oklch(0.96 0.04 85 / 0.5)",
                  border: "1px solid var(--c-borderline)",
                  borderRadius: "var(--rad-sm)",
                  padding: "8px 12px",
                  fontSize: "12px",
                  marginBottom: "12px",
                }}>
                  ⚠ Possible identifiers detected ({result.piiFields?.join(", ")}). Review carefully before saving.
                </div>
              )}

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
