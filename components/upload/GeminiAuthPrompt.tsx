"use client";

/**
 * Shared "Gemini credentials expired" prompt used by every upload/extraction surface.
 * Presentational only — state + handlers come from useDocumentExtraction.
 *
 * Do not copy this block into a surface; render this component instead. See the
 * "Adding a document/image upload surface" contract in CLAUDE.md.
 */
export default function GeminiAuthPrompt({
  claudeAvailable,
  reauthing,
  busy,
  onReauth,
  onUseClaude,
  note,
  busyLabel = "Extracting…",
}: {
  claudeAvailable: boolean;
  reauthing: boolean;
  busy: boolean;
  onReauth: () => void;
  onUseClaude: () => void;
  /** Optional override of the body copy (e.g. cycle-created context). */
  note?: string;
  /** Label on the "Use Claude" button while working (e.g. "Generating…"). */
  busyLabel?: string;
}) {
  return (
    <div style={{ marginTop: 8, padding: "10px 14px", background: "var(--surface-2, #f8f8f8)", borderRadius: 8, borderLeft: "3px solid var(--c-borderline)", display: "flex", flexDirection: "column", gap: 6 }}>
      <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>🔑 Gemini credentials expired</p>
      <p style={{ margin: 0, fontSize: 11, color: "var(--ink-3)" }}>
        {note ?? "Re-authenticate to keep using Gemini, or extract with Claude instead."}
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="pill-btn" onClick={onReauth} disabled={reauthing || busy} style={{ fontSize: 11 }}>
          {reauthing ? "Opening browser…" : "Re-authenticate Gemini"}
        </button>
        {claudeAvailable && (
          <button type="button" className="pill-btn ghost" onClick={onUseClaude} disabled={busy || reauthing} style={{ fontSize: 11 }}>
            {busy ? busyLabel : "Use Claude Instead"}
          </button>
        )}
      </div>
    </div>
  );
}
