"use client";
import { useRef, useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useDocumentExtraction } from "@/hooks/useDocumentExtraction";
import { UPLOAD_ACCEPT, isExtractableFileType } from "@/lib/uploadAccept";
import GeminiAuthPrompt from "@/components/upload/GeminiAuthPrompt";
import PiiConsentGate from "@/components/upload/PiiConsentGate";

type UploadState = "idle" | "uploading" | "error";

export default function VaxUploadPage() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<UploadState>("idle");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileHashRef = useRef<string | null>(null);

  const request = useCallback((flags: { forceClaude?: boolean; consent?: boolean }) => {
    return fetch("/api/vaccinations/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileHash: fileHashRef.current, forceClaude: flags.forceClaude, consent: flags.consent }),
    });
  }, []);

  const ext = useDocumentExtraction<{ doses?: unknown[] }>({
    request,
    onResult: data => {
      const params = new URLSearchParams({ fileHash: fileHashRef.current ?? "", doses: JSON.stringify(data.doses ?? []) });
      router.push(`/treatments/immunizations/upload/review?${params}`);
    },
    onError: msg => { setState("error"); setError(msg); },
  });

  // ── Upload flow ───────────────────────────────────────────────────────────
  const handleFiles = useCallback(async (files: File[] | FileList) => {
    const file = files[0];
    if (!file) return;
    setState("uploading");
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const certRes = await fetch("/api/vaccinations/certificate", { method: "POST", body: form });
      if (!certRes.ok) throw new Error("Upload failed");
      const { fileHash } = await certRes.json() as { fileHash: string };
      fileHashRef.current = fileHash;
      setState("idle");
      await ext.start();
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }, [ext]);

  // ── Clipboard paste ───────────────────────────────────────────────────────
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (state === "uploading" || ext.busy) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLInputElement && !["checkbox", "radio", "file"].includes(active.type))
      ) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const fileItem = items.find(i => i.kind === "file" && isExtractableFileType(i.type));
      if (!fileItem) return;
      e.preventDefault();
      const file = fileItem.getAsFile();
      if (file) handleFiles([file]);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [state, ext.busy, handleFiles]);

  const busy = state === "uploading" || ext.busy;

  return (
    <div className="view">
      <div className="page-header" style={{ marginBottom: 32 }}>
        <h1 className="display page-title">Upload vaccine record</h1>
        <p className="page-sub">Drag a certificate PDF or image — or paste (Cmd+V)</p>
      </div>

      {/* Gemini auth error */}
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
          <button onClick={() => setState("idle")} style={{ marginTop: 10, display: "block", fontSize: 12, textDecoration: "underline" }}>Try again</button>
        </div>
      )}

      <div
        className={`dropzone${dragging ? " drag-over" : ""}`}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}
        onClick={() => !busy && inputRef.current?.click()}
        style={{ cursor: busy ? "not-allowed" : "pointer", textAlign: "center", padding: "60px 40px", opacity: busy ? 0.7 : 1, pointerEvents: busy ? "none" : undefined }}
      >
        {busy ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
            <div className="vax-spinner" />
            <p style={{ color: "var(--ink-3)", fontSize: 14 }}>
              {state === "uploading" ? "Uploading…" : "Extracting doses with AI…"}
            </p>
            {/* state==="uploading" → upload step; otherwise the shared hook is extracting */}
          </div>
        ) : (
          <>
            <p style={{ fontSize: 15, color: "var(--ink-2)", marginBottom: 6 }}>
              Drop your vaccination certificate here
            </p>
            <p style={{ fontSize: 13, color: "var(--ink-3)" }}>
              PDF, JPG, PNG, HEIC supported · or paste with Cmd+V
            </p>
          </>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={UPLOAD_ACCEPT}
        style={{ display: "none" }}
        onChange={e => e.target.files?.length && handleFiles(e.target.files)}
      />

      <div className="vax-or"><span>or</span></div>

      <div style={{ display: "flex", justifyContent: "center" }}>
        <button
          className="pill-btn ghost"
          onClick={() => router.push("/treatments/immunizations/upload/review?doses=[]")}
        >
          Enter doses manually
        </button>
      </div>
    </div>
  );
}
