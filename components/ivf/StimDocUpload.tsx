"use client";
import { useRef, useState, useEffect } from "react";
import type { StimExtractResult } from "@/lib/ivfExtract";

interface Props {
  cycleId: string;
  onExtracted: (result: StimExtractResult) => void;
  onError: (msg: string) => void;
}

export default function StimDocUpload({ cycleId, onExtracted, onError }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const lastFileRef = useRef<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing] = useState(false);

  async function uploadFile(file: File, opts?: { forceClaude?: boolean }) {
    lastFileRef.current = file;
    setUploading(true);
    setGeminiAuthError(false);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("cycleId", cycleId);
      if (opts?.forceClaude) fd.append("forceClaude", "true");
      const res = await fetch("/api/ivf/extract", { method: "POST", body: fd });
      const data = await res.json();
      if (data.geminiAuthError) {
        setGeminiAuthError(true);
        setClaudeAvailable(data.claudeAvailable ?? false);
      } else if (!res.ok) {
        onError(data.error ?? `Extraction failed (${res.status})`);
      } else {
        onExtracted(data as StimExtractResult);
      }
    } catch (err) {
      onError("Network error during extraction");
      console.error("[StimDocUpload]", err);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadFile(file);
  }

  async function reauth() {
    setReauthing(true);
    setGeminiAuthError(false);
    try {
      const res = await fetch("/api/auth/gemini-reauth", { method: "POST" });
      const data = await res.json() as { ok: boolean; error?: string };
      if (data.ok && lastFileRef.current) await uploadFile(lastFileRef.current);
      else onError(data.error ?? "Re-authentication failed — try again.");
    } catch {
      onError("Could not reach gcloud. Is the Google Cloud SDK installed?");
    }
    setReauthing(false);
  }

  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (uploading) return;
      if (document.querySelector(".modal-backdrop")) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const fileItem = items.find(
        i => i.kind === "file" && (i.type.startsWith("image/") || i.type === "application/pdf")
      );
      if (!fileItem) return;
      e.preventDefault();
      const file = fileItem.getAsFile();
      if (file) uploadFile(file);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [uploading]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <button
        className="pill-btn ghost"
        onClick={() => fileRef.current?.click()}
        disabled={uploading || reauthing}
        style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}
      >
        {uploading ? (
          <>
            <span style={{
              display: "inline-block",
              width: 12,
              height: 12,
              border: "2px solid var(--ink-3)",
              borderTopColor: "transparent",
              borderRadius: "50%",
              animation: "spin 0.8s linear infinite",
            }} />
            Extracting…
          </>
        ) : (
          <>📎 Upload clinic report</>
        )}
      </button>
      {geminiAuthError && (
        <div style={{ marginTop: 8, padding: "10px 14px", background: "var(--surface-2, #f8f8f8)", borderRadius: 8, borderLeft: "3px solid var(--c-borderline)", display: "flex", flexDirection: "column", gap: 6 }}>
          <p style={{ margin: 0, fontSize: 12, fontWeight: 600 }}>🔑 Gemini credentials expired</p>
          <p style={{ margin: 0, fontSize: 11, color: "var(--ink-3)" }}>Re-authenticate to keep using Gemini, or extract with Claude instead.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="pill-btn" onClick={reauth} disabled={reauthing || uploading} style={{ fontSize: 11 }}>
              {reauthing ? "Opening browser…" : "Re-authenticate Gemini"}
            </button>
            {claudeAvailable && (
              <button className="pill-btn ghost" onClick={() => lastFileRef.current && uploadFile(lastFileRef.current, { forceClaude: true })} disabled={uploading || reauthing} style={{ fontSize: 11 }}>
                {uploading ? "Extracting…" : "Use Claude Instead"}
              </button>
            )}
          </div>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,.heic"
        style={{ display: "none" }}
        onChange={handleChange}
      />
    </>
  );
}
