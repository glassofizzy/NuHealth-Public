"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import type { InsightOutput, BiomarkerTile } from "@/lib/insights";
import SystemNav from "./SystemNav";
import GuardrailList from "./GuardrailList";
import BriefingHeader from "./BriefingHeader";
import UnifiedInsightCard from "./UnifiedInsightCard";
import NegativeFindingsBand from "./NegativeFindingsBand";
import ExploratoryBand from "./ExploratoryBand";
import StageProgressIndicator from "./StageProgressIndicator";
import GeminiAuthPrompt from "./upload/GeminiAuthPrompt";

interface Props {
  reportId: string;
  biomarkerId?: string; // if set, only show items referencing this biomarker (Trend Detail)
}

type ApiResponse = {
  insights: InsightOutput | null;
  biomarkerMap?: Record<string, BiomarkerTile>;
  generatedAt?: string | null;
  error?: string;
  failureStage?: "preflight" | "stage1" | "stage2" | "stage3";
  failureReason?: string;
  geminiAuthError?: boolean;
  claudeAvailable?: boolean;
};

const STAGE_LABELS: Record<NonNullable<ApiResponse["failureStage"]>, string> = {
  preflight: "Preflight",
  stage1:    "Per-pattern narration",
  stage2:    "Cross-system synthesis",
  stage3:    "Action planning",
};

export default function InsightsPanel({ reportId, biomarkerId }: Props) {
  const [insights, setInsights]               = useState<InsightOutput | null>(null);
  const [biomarkerMap, setBiomarkerMap]       = useState<Record<string, BiomarkerTile>>({});
  const [generatedAt, setGeneratedAt]         = useState<string | null>(null);
  const [loading, setLoading]                 = useState(true);
  const [generating, setGenerating]           = useState(false);
  const [expanded, setExpanded]               = useState(true);
  const [genError, setGenError]               = useState<string | null>(null);
  const [geminiAuthError, setGeminiAuthError] = useState(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false);
  const [reauthing, setReauthing]             = useState(false);
  const [discovering, setDiscovering]         = useState(false);

  const fetchInsights = useCallback(async () => {
    const res  = await fetch(`/api/insights?reportId=${encodeURIComponent(reportId)}`);
    const data = await res.json() as ApiResponse;
    setInsights(data.insights);
    setBiomarkerMap(data.biomarkerMap ?? {});
    setGeneratedAt(data.generatedAt ?? null);
    setLoading(false);
  }, [reportId]);

  useEffect(() => { fetchInsights(); }, [fetchInsights]);

  async function generate(opts?: { forceClaude?: boolean }) {
    setGenerating(true);
    setGenError(null);
    setGeminiAuthError(false);
    try {
      const res  = await fetch("/api/insights", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportId, forceClaude: opts?.forceClaude }),
      });
      const data = await res.json() as ApiResponse;
      if (data.geminiAuthError) {
        setGeminiAuthError(true);
        setClaudeAvailable(data.claudeAvailable ?? false);
      } else if (!res.ok || data.error) {
        setGenError(data.error ?? `Server error (${res.status}) — try again.`);
      } else if (data.insights) {
        setInsights(data.insights);
        setBiomarkerMap(data.biomarkerMap ?? {});
        setGeneratedAt(data.generatedAt ?? null);
        setExpanded(true);
      } else if (data.failureStage && data.failureReason) {
        setGenError(`${STAGE_LABELS[data.failureStage]} failed — ${data.failureReason}`);
      } else {
        setGenError("Could not generate analysis — try again.");
      }
    } catch {
      setGenError("Network error — check your connection and try again.");
    }
    setGenerating(false);
  }

  async function reauth() {
    setReauthing(true);
    setGeminiAuthError(false);
    setGenError(null);
    try {
      const res  = await fetch("/api/auth/gemini-reauth", { method: "POST" });
      const data = await res.json() as { ok: boolean; error?: string };
      if (data.ok) await generate();
      else setGenError(data.error ?? "Re-authentication failed — try again.");
    } catch {
      setGenError("Could not reach gcloud. Is the Google Cloud SDK installed?");
    }
    setReauthing(false);
  }

  // Manual Tier-2 "deep research" pass (Workstream G, G2). Best-effort; re-fetch so the
  // read-time blend surfaces any new "Worth exploring" items.
  async function deepResearch() {
    setDiscovering(true);
    try {
      await fetch("/api/insights/discover", { method: "POST" });
      await fetchInsights();
    } catch { /* best-effort — nothing to surface */ }
    setDiscovering(false);
  }

  const bid          = biomarkerId;
  const correlations = insights ? (bid ? insights.correlations.filter(c => c.biomarkerIds.includes(bid)) : insights.correlations) : [];
  const guardrails   = insights ? (bid ? insights.guardrails.filter(g => g.biomarkerId === bid) : insights.guardrails) : [];
  const negativeFindings    = insights ? (bid ? insights.negativeFindings.filter(n => n.biomarkerIds.includes(bid)) : insights.negativeFindings) : [];
  const topRisks            = insights && !bid ? insights.topRisks : [];
  const topProtective       = insights && !bid ? insights.topProtectiveSignals : [];
  // Cached reports persisted before Sprint R have no `unifiedInsights` field —
  // default to `[]` so the panel still renders (the UI will be empty until the
  // user clicks Refresh to regenerate).
  const allUnified = insights?.unifiedInsights ?? [];
  const unifiedInsights = bid ? allUnified.filter(u => u.biomarkerIds.includes(bid)) : allUnified;
  const findingCount = unifiedInsights.length + correlations.length + guardrails.length + negativeFindings.length;

  const AuthPrompt = (
    <GeminiAuthPrompt
      claudeAvailable={claudeAvailable}
      reauthing={reauthing}
      busy={generating}
      onReauth={reauth}
      onUseClaude={() => generate({ forceClaude: true })}
      note="Re-authenticate to keep using Gemini, or generate with Claude instead."
      busyLabel="Generating…"
    />
  );

  if (loading) {
    return (
      <div className="card" style={{ padding: "16px 20px", color: "var(--ink-3)", fontSize: 13 }}>
        {generating ? <StageProgressIndicator active /> : "Loading analysis…"}
      </div>
    );
  }

  if (!insights) {
    if (bid) return null;
    return (
      <div className="card" style={{ padding: "16px 20px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ flex: 1, fontSize: 13, color: "var(--ink-3)" }}>No analysis yet. Generate a clinical read of your latest results.</div>
          {!geminiAuthError && (
            <button className="pill-btn" onClick={() => generate()} disabled={generating} style={{ fontSize: 12, flexShrink: 0 }}>
              {generating ? "Generating…" : "Generate Analysis"}
            </button>
          )}
        </div>
        {generating && <StageProgressIndicator active />}
        {geminiAuthError && AuthPrompt}
        {genError && <p style={{ margin: 0, fontSize: 11, color: "var(--c-atrisk, #c0392b)" }}>⚠ {genError}</p>}
      </div>
    );
  }

  if (bid && findingCount === 0) return null;

  return (
    <div className="card" style={{ overflow: "hidden" }}>
      <div
        style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 20px", cursor: "pointer", userSelect: "none", borderBottom: expanded ? "1px solid var(--hair)" : "none" }}
        onClick={() => setExpanded(e => !e)}
      >
        <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--ink-2)" }}>
          {bid ? "AI Analysis" : "Clinical Pattern Map"}
        </span>
        {unifiedInsights.length > 0 && (
          <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 7px", borderRadius: 99, background: "var(--c-atrisk-soft, #fff0f0)", color: "var(--c-atrisk)" }}>
            {unifiedInsights.length} {unifiedInsights.length === 1 ? "insight" : "insights"}
          </span>
        )}
        <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--ink-3)" }}>{expanded ? "▲" : "▼"}</span>
      </div>

      {expanded && (
        <div style={{ padding: "16px 20px", display: "flex", flexDirection: "column", gap: 18 }}>
          {!bid && (
            <BriefingHeader
              summary={insights.summary}
              topRisks={topRisks}
              topProtectiveSignals={topProtective}
            />
          )}

          {!bid && <SystemNav items={insights.systemNav} />}

          {unifiedInsights.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {unifiedInsights.map((u, i) => (
                <UnifiedInsightCard key={u.themeKey + i} insight={u} biomarkerMap={biomarkerMap} />
              ))}
            </div>
          )}

          <NegativeFindingsBand findings={negativeFindings} />

          {!bid && <ExploratoryBand items={insights.exploratoryInsights ?? []} />}

          {!bid && (
            <button className="pill-btn ghost" onClick={deepResearch} disabled={discovering}
              style={{ alignSelf: "flex-start", fontSize: 12 }}>
              {discovering ? "Researching…" : "🔍 Deep research"}
            </button>
          )}

          {correlations.length > 0 && (
            <div>
              <div className="pcard-section-label" style={{ marginBottom: 8 }}>Connections</div>
              {correlations.map((c, i) => (
                <div key={i} className="corr-insight">
                  <span className="corr-glyph">↔</span>
                  <span className="corr-insight-text">{c.observation}</span>
                </div>
              ))}
            </div>
          )}

          <GuardrailList guardrails={guardrails} />

          {!bid && insights.doctorQuestions.length > 0 && (
            <div>
              <div className="pcard-section-label" style={{ marginBottom: 8 }}>Questions for your doctor</div>
              <ol className="doc-q-list">
                {insights.doctorQuestions.map((q, i) => <li key={i}>{q}</li>)}
              </ol>
              <Link href="/insights/doctor-prep" className="pill-btn ghost no-print" style={{ fontSize: 11, padding: "5px 12px", marginTop: 12, display: "inline-block" }}>
                Doctor prep packet →
              </Link>
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 2 }}>
            {geminiAuthError && AuthPrompt}
            {genError && <p style={{ margin: 0, fontSize: 11, color: "var(--c-atrisk, #c0392b)" }}>⚠ {genError}</p>}
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <p style={{ margin: 0, fontSize: 11, color: "var(--ink-3)", flex: 1 }}>{insights.disclaimer}</p>
              {generatedAt && (
                <span style={{ fontSize: 11, color: "var(--ink-3)", flexShrink: 0, whiteSpace: "nowrap" }}>
                  Generated {new Date(generatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                </span>
              )}
              {!geminiAuthError && (
                <button className="pill-btn ghost no-print" onClick={e => { e.stopPropagation(); generate(); }} disabled={generating || reauthing} style={{ fontSize: 11, padding: "4px 10px", flexShrink: 0 }}>
                  {generating ? "Regenerating…" : "Force Refresh"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
