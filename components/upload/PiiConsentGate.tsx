"use client";

/**
 * Shared pre-cloud PII consent gate. Shown when the backend returns `{ needsConsent }`
 * before sending an image/scanned PDF to the cloud LLM — i.e. a local llama3.2-vision scan
 * detected personal info, or no local scan could run (Ollama down / PDF) so it can't be
 * verified. The user decides whether to proceed; this satisfies the PII handling rule in
 * CLAUDE.md ("never silently send raw image PII to cloud without user consent").
 *
 * Presentational only — state + handlers come from useDocumentExtraction.
 */
export default function PiiConsentGate({
  piiFields,
  busy,
  onProceed,
  onCancel,
}: {
  piiFields: string[];
  busy: boolean;
  /** `remember` persists consent so future uploads skip this gate. */
  onProceed: (remember: boolean) => void;
  onCancel: () => void;
}) {
  const detail = piiFields.length > 0
    ? `This document appears to contain: ${piiFields.join(", ")}.`
    : "This document may contain personal info (e.g. name, ID number, date of birth) that couldn't be verified locally.";

  return (
    <div style={{ marginTop: 8, padding: "12px 16px", background: "var(--surface-2, #f8f8f8)", borderRadius: 8, borderLeft: "3px solid var(--c-atrisk, #c0392b)", display: "flex", flexDirection: "column", gap: 8 }}>
      <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>🔒 Send to cloud AI?</p>
      <p style={{ margin: 0, fontSize: 11, color: "var(--ink-3)" }}>
        {detail} It will be sent to the cloud AI provider to extract the data. Proceed only if you’re comfortable with that.
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button type="button" className="pill-btn" onClick={() => onProceed(false)} disabled={busy} style={{ fontSize: 11 }}>
          {busy ? "Extracting…" : "Send to AI"}
        </button>
        <button type="button" className="pill-btn ghost" onClick={() => onProceed(true)} disabled={busy} style={{ fontSize: 11 }}>
          Send &amp; don’t ask again
        </button>
        <button type="button" className="pill-btn ghost" onClick={onCancel} disabled={busy} style={{ fontSize: 11 }}>
          Cancel
        </button>
      </div>
    </div>
  );
}
