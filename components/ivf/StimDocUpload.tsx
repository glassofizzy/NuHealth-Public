"use client";
import { useRef, useEffect, useCallback } from "react";
import type { StimExtractResult } from "@/lib/ivfExtract";
import { useDocumentExtraction } from "@/hooks/useDocumentExtraction";
import { UPLOAD_ACCEPT, isExtractableFileType } from "@/lib/uploadAccept";
import GeminiAuthPrompt from "@/components/upload/GeminiAuthPrompt";
import PiiConsentGate from "@/components/upload/PiiConsentGate";

interface Props {
  cycleId: string;
  onExtracted: (result: StimExtractResult) => void;
  onError: (msg: string) => void;
}

export default function StimDocUpload({ cycleId, onExtracted, onError }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const lastFileRef = useRef<File | null>(null);

  const request = useCallback((flags: { forceClaude?: boolean; consent?: boolean }) => {
    const fd = new FormData();
    fd.append("file", lastFileRef.current!);
    fd.append("cycleId", cycleId);
    if (flags.forceClaude) fd.append("forceClaude", "true");
    if (flags.consent) fd.append("consent", "true");
    return fetch("/api/ivf/extract", { method: "POST", body: fd });
  }, [cycleId]);

  const ext = useDocumentExtraction<StimExtractResult>({
    request,
    onResult: result => { onExtracted(result); if (fileRef.current) fileRef.current.value = ""; },
    onError,
  });

  const pickFile = useCallback((file: File) => {
    lastFileRef.current = file;
    ext.start();
  }, [ext]);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) pickFile(file);
  }

  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      if (ext.busy) return;
      // Let an open modal (e.g. CycleCreateModal) own its own paste handler.
      if (document.querySelector(".modal-backdrop")) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const fileItem = items.find(i => i.kind === "file" && isExtractableFileType(i.type));
      if (!fileItem) return;
      e.preventDefault();
      const file = fileItem.getAsFile();
      if (file) pickFile(file);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [ext.busy, pickFile]);

  const working = ext.busy || ext.reauthing;

  return (
    <>
      <button
        className="pill-btn ghost"
        onClick={() => fileRef.current?.click()}
        disabled={working}
        style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}
      >
        {ext.busy ? (
          <>
            <span style={{ display: "inline-block", width: 12, height: 12, border: "2px solid var(--ink-3)", borderTopColor: "transparent", borderRadius: "50%", animation: "spin 0.8s linear infinite" }} />
            Extracting…
          </>
        ) : (
          <>📎 Upload clinic report</>
        )}
      </button>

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
          onCancel={() => { ext.cancelConsent(); if (fileRef.current) fileRef.current.value = ""; }}
        />
      )}

      <input
        ref={fileRef}
        type="file"
        accept={UPLOAD_ACCEPT}
        style={{ display: "none" }}
        onChange={handleChange}
      />
    </>
  );
}
