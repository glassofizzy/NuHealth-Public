"use client";

import { useState, useRef, useEffect } from "react";
import type { IvfCycle } from "@/lib/db";
import type { StimExtractResult } from "@/lib/ivfExtract";

const PROTOCOLS = [
  "Antagonist",
  "Long agonist",
  "Microdose flare",
  "Estrogen priming",
  "Mini-stim",
  "Unknown",
];

interface Props {
  onClose: () => void;
  onCreated: (cycle: IvfCycle, extracted?: StimExtractResult) => void;
}

export default function CycleCreateModal({ onClose, onCreated }: Props) {
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [status, setStatus] = useState("planned");
  const [protocol, setProtocol] = useState("");
  const [clinicName, setClinicName] = useState("");
  const [doctorName, setDoctorName] = useState("");
  const [retrievalDate, setRetrievalDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingStage, setSavingStage] = useState<"cycle" | "extracting">("cycle");
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const [createdCycleId, setCreatedCycleId] = useState<string | null>(null);

  const today = new Date().toISOString().slice(0, 10);

  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (saving) return;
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
      if (file) setFile(file);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [saving]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runExtraction(cycleId: string, f: File, opts?: { forceClaude?: boolean }) {
    setSaving(true);
    setSavingStage("extracting");
    setGeminiAuthError(false);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", f);
      fd.append("cycleId", cycleId);
      if (opts?.forceClaude) fd.append("forceClaude", "true");
      const extRes = await fetch("/api/ivf/extract", { method: "POST", body: fd });
      const extData = await extRes.json();
      if (extData.geminiAuthError) {
        setGeminiAuthError(true);
        setClaudeAvailable(extData.claudeAvailable ?? false);
        setCreatedCycleId(cycleId);
      } else if (extRes.ok) {
        // Retrieve the cycle object to pass to onCreated
        const cycleRes = await fetch(`/api/ivf/cycles/${cycleId}`);
        const cycle: IvfCycle = cycleRes.ok ? await cycleRes.json() : { id: cycleId } as IvfCycle;
        onCreated(cycle, extData as StimExtractResult);
      } else {
        setError(`Cycle created, but extraction failed: ${extData.error ?? extRes.status}`);
      }
    } catch {
      setError("Cycle created, but the report upload failed. You can upload it from the cycle view.");
    } finally {
      setSaving(false);
      setSavingStage("cycle");
    }
  }

  async function reauth() {
    setReauthing(true);
    setGeminiAuthError(false);
    try {
      const res = await fetch("/api/auth/gemini-reauth", { method: "POST" });
      const data = await res.json() as { ok: boolean; error?: string };
      if (data.ok && createdCycleId && file) await runExtraction(createdCycleId, file);
      else setError(data.error ?? "Re-authentication failed — try again.");
    } catch {
      setError("Could not reach gcloud. Is the Google Cloud SDK installed?");
    }
    setReauthing(false);
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) { setError("Cycle name is required"); return; }
    if (!startDate) { setError("Start date is required"); return; }

    setSaving(true);
    setSavingStage("cycle");
    try {
      const res = await fetch("/api/ivf/cycles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          start_date: startDate,
          status,
          protocol: protocol || null,
          clinic_name: clinicName.trim() || null,
          doctor_name: doctorName.trim() || null,
          retrieval_date: retrievalDate || null,
          notes: notes.trim() || null,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Failed to create cycle");
      }

      const cycle: IvfCycle = await res.json();

      if (file) {
        await runExtraction(cycle.id, file);
        return;
      }

      onCreated(cycle);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create cycle");
    } finally {
      setSaving(false);
      setSavingStage("cycle");
    }
  };

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxHeight: "90vh", overflowY: "auto" }}>
        <h2 className="modal-title">New IVF Cycle</h2>

        <form onSubmit={handleSubmit}>
          <div style={{ display: "grid", gap: "var(--space-4)" }}>

            {/* Name */}
            <div className="form-field">
              <label className="form-label">Cycle name *</label>
              <input
                className="form-input"
                type="text"
                placeholder="e.g. ER #1 May 2026"
                value={name}
                onChange={e => setName(e.target.value)}
                autoFocus
                required
              />
            </div>

            {/* Start date + Retrieval date */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
              <div className="form-field">
                <label className="form-label">Start date (Day 1) *</label>
                <input
                  className="form-input"
                  type="date"
                  value={startDate}
                  max={today}
                  onChange={e => setStartDate(e.target.value)}
                  required
                />
              </div>
              <div className="form-field">
                <label className="form-label">Expected retrieval date</label>
                <input
                  className="form-input"
                  type="date"
                  value={retrievalDate}
                  min={startDate}
                  onChange={e => setRetrievalDate(e.target.value)}
                />
              </div>
            </div>

            {/* Status + Protocol */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
              <div className="form-field">
                <label className="form-label">Status</label>
                <select
                  className="form-select"
                  value={status}
                  onChange={e => setStatus(e.target.value)}
                >
                  <option value="planned">Planned</option>
                  <option value="active">Active</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
              <div className="form-field">
                <label className="form-label">Protocol</label>
                <select
                  className="form-select"
                  value={protocol}
                  onChange={e => setProtocol(e.target.value)}
                >
                  <option value="">Select protocol…</option>
                  {PROTOCOLS.map(p => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Clinic + Doctor */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
              <div className="form-field">
                <label className="form-label">Clinic name</label>
                <input
                  className="form-input"
                  type="text"
                  placeholder="Pacific Fertility Centre"
                  value={clinicName}
                  onChange={e => setClinicName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label className="form-label">Doctor</label>
                <input
                  className="form-input"
                  type="text"
                  placeholder="Dr. Lee"
                  value={doctorName}
                  onChange={e => setDoctorName(e.target.value)}
                />
              </div>
            </div>

            {/* Notes */}
            <div className="form-field">
              <label className="form-label">Notes</label>
              <textarea
                className="form-input"
                rows={3}
                placeholder="Any additional notes…"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                style={{ resize: "vertical" }}
              />
            </div>

            {/* Clinic report upload */}
            <div className="form-field">
              <label className="form-label">Upload clinic report (optional)</label>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                <button
                  type="button"
                  className="pill-btn ghost"
                  onClick={() => fileRef.current?.click()}
                  style={{ fontSize: 13 }}
                >
                  {file ? "Change file" : "Choose file…"}
                </button>
                {file && (
                  <>
                    <span style={{ fontSize: 13, color: "var(--ink-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 220 }}>
                      {file.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => { setFile(null); if (fileRef.current) fileRef.current.value = ""; }}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: 18, lineHeight: 1 }}
                      aria-label="Remove file"
                    >×</button>
                  </>
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.heic"
                style={{ display: "none" }}
                onChange={e => setFile(e.target.files?.[0] ?? null)}
              />
              {file ? (
                <p style={{ fontSize: 12, color: "var(--ink-3)", marginTop: "var(--space-2)" }}>
                  AI will extract stim data from this report after the cycle is created.
                </p>
              ) : (
                <p style={{ fontSize: 12, color: "var(--ink-4)", marginTop: "var(--space-2)" }}>
                  or paste a file (⌘V)
                </p>
              )}
            </div>

          </div>

          {/* Gemini auth error prompt */}
          {geminiAuthError && (
            <div style={{ marginTop: "var(--space-3)", padding: "10px 14px", background: "var(--surface-2, #f8f8f8)", borderRadius: 8, borderLeft: "3px solid var(--c-borderline)", display: "flex", flexDirection: "column", gap: 6 }}>
              <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>🔑 Gemini credentials expired</p>
              <p style={{ margin: 0, fontSize: 11, color: "var(--ink-3)" }}>Cycle was created. Re-authenticate to extract the report, or use Claude instead.</p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="pill-btn" onClick={reauth} disabled={reauthing || saving} style={{ fontSize: 11 }}>
                  {reauthing ? "Opening browser…" : "Re-authenticate Gemini"}
                </button>
                {claudeAvailable && (
                  <button type="button" className="pill-btn ghost" onClick={() => createdCycleId && file && runExtraction(createdCycleId, file, { forceClaude: true })} disabled={saving || reauthing} style={{ fontSize: 11 }}>
                    {saving ? "Extracting…" : "Use Claude Instead"}
                  </button>
                )}
                <button type="button" className="pill-btn ghost" onClick={onClose} disabled={saving || reauthing} style={{ fontSize: 11 }}>
                  Skip extraction
                </button>
              </div>
            </div>
          )}

          {/* Error */}
          {error && (
            <p style={{ color: "var(--c-atrisk)", fontSize: "var(--text-sm)",
                        marginTop: "var(--space-3)" }}>
              {error}
            </p>
          )}

          {/* Actions */}
          {!geminiAuthError && (
            <div style={{ display: "flex", gap: "var(--space-3)", justifyContent: "flex-end",
                          marginTop: "var(--space-6)" }}>
              <button type="button" className="pill-btn ghost" onClick={onClose} disabled={saving}>
                Cancel
              </button>
              <button type="submit" className="pill-btn" disabled={saving}>
                {saving
                  ? savingStage === "extracting" ? "Extracting report…" : "Creating…"
                  : "Create cycle"}
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
