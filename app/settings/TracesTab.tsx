"use client";

import { useEffect, useState } from "react";
import TraceDetail from "./TraceDetail";
import { isBestEffortCall } from "@/components/charts/StageWaterfall";

// Mirrors TraceListRow from app/api/traces/route.ts (kept local — that route pulls in lib/db).
interface ListRow {
  id: string;
  generation_id: string;
  report_id: string | null;
  stage: number;
  pattern_id: string | null;
  model_used: string | null;
  prompt_hash: string;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number;
  success: number;
  error_message: string | null;
  finish_reason: string | null;
  fallback_from: string | null;
  est_cost_usd: number | null;
  created_at: string;
}

function ms(v: number) {
  return v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`;
}
function cost(v: number) {
  return v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(3)}`;
}
function tokens(input: number | null, output: number | null) {
  if (input == null && output == null) return "—";
  return `${input ?? 0}↑ ${output ?? 0}↓`;
}
function isTruncated(r: ListRow) {
  return r.finish_reason === "max_tokens" || r.finish_reason === "MAX_TOKENS";
}

export default function TracesTab() {
  const [traces, setTraces] = useState<ListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/traces")
      .then(r => r.json())
      .then((rows: ListRow[]) => { setTraces(rows); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  if (loading) return <div className="card" style={{ maxWidth: 920 }}>Loading…</div>;
  if (traces.length === 0) {
    return (
      <div className="card" style={{ maxWidth: 920, fontSize: 13, color: "var(--ink-3)" }}>
        No traces yet. Generate insights for a report to see LLM call metrics here.
      </div>
    );
  }

  // Group by generation_id, preserving insertion order
  const genOrder: string[] = [];
  const byGen: Record<string, ListRow[]> = {};
  for (const t of traces) {
    if (!(t.generation_id in byGen)) {
      genOrder.push(t.generation_id);
      byGen[t.generation_id] = [];
    }
    byGen[t.generation_id].push(t);
  }

  return (
    <div style={{ maxWidth: 920, display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card" style={{ fontSize: 13, color: "var(--ink-3)" }}>
        Most recent {traces.length} LLM calls — grouped by generation run. Click <strong>View full trace</strong> for
        per-stage inputs, outputs, usage, cost, and fallback detail. Enable <strong>Insight tracing</strong> on the
        AI tab to also capture full prompts and inputs.
      </div>

      {genOrder.map(genId => {
        const rows = byGen[genId];
        const firstTs = rows[rows.length - 1]?.created_at ?? "";
        const reportId = rows[0]?.report_id;
        const totalTokens = rows.reduce((s, r) => s + (r.input_tokens ?? 0) + (r.output_tokens ?? 0), 0);
        const totalMs = rows.reduce((s, r) => s + r.latency_ms, 0);
        const costNull = rows.some(r => r.est_cost_usd == null);
        const totalCost = rows.reduce((s, r) => s + (r.est_cost_usd ?? 0), 0);
        // A run is "failed" only if a critical-path call failed; a tolerated
        // best-effort failure (critic / judge / Stage-2 derived) is "degraded".
        const anyFailed = rows.some(r => r.success === 0 && !isBestEffortCall(r.stage, r.pattern_id));
        const degradedOnly = !anyFailed && rows.some(r => r.success === 0);
        const anyFallback = rows.some(r => r.fallback_from);
        const isOpen = expanded === genId;
        return (
          <div key={genId} className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 13, gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontWeight: 600, display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                {firstTs.slice(0, 19).replace("T", " ")}
                {reportId && <span style={{ color: "var(--ink-3)", fontWeight: 400 }}>report {reportId.slice(0, 8)}</span>}
                {anyFailed && <span style={{ fontSize: 11, color: "var(--c-atrisk)", fontWeight: 600 }}>● failed</span>}
                {degradedOnly && <span style={{ fontSize: 11, color: "var(--c-borderline)", fontWeight: 600 }} title="A best-effort call failed; the report still generated">● degraded</span>}
                {!anyFailed && !degradedOnly && anyFallback && <span style={{ fontSize: 11, color: "var(--c-borderline)", fontWeight: 600 }}>● fallback</span>}
              </span>
              <span style={{ display: "flex", gap: 12, alignItems: "baseline" }}>
                <span style={{ color: "var(--ink-3)", fontSize: 12 }}>
                  {totalTokens.toLocaleString()} tokens · {costNull ? "~" : ""}{cost(totalCost)} · {ms(totalMs)} · {rows.length} calls
                </span>
                <button className="pill-btn ghost" style={{ fontSize: 12 }}
                        onClick={() => setExpanded(isOpen ? null : genId)}>
                  {isOpen ? "Hide" : "View full trace ›"}
                </button>
              </span>
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ color: "var(--ink-3)", textAlign: "left" }}>
                  <th style={{ padding: "4px 8px 4px 0" }}>Stage</th>
                  <th style={{ padding: "4px 8px" }}>Pattern</th>
                  <th style={{ padding: "4px 8px" }}>Model</th>
                  <th style={{ padding: "4px 8px" }}>Tokens in/out</th>
                  <th style={{ padding: "4px 8px" }}>Latency</th>
                  <th style={{ padding: "4px 8px" }}>Cost</th>
                  <th style={{ padding: "4px 8px" }}>Prompt</th>
                  <th style={{ padding: "4px 8px" }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} style={{ borderTop: "1px solid var(--c-border, #e5e7eb)" }}>
                    <td style={{ padding: "4px 8px 4px 0", fontWeight: 500 }}>{typeof r.stage === "number" ? `S${r.stage}` : r.stage}</td>
                    <td style={{ padding: "4px 8px", color: "var(--ink-3)" }}>{r.pattern_id ?? "—"}</td>
                    <td style={{ padding: "4px 8px", color: "var(--ink-3)" }}>{r.model_used?.split("/").pop() ?? "—"}</td>
                    <td style={{ padding: "4px 8px" }}>{tokens(r.input_tokens, r.output_tokens)}</td>
                    <td style={{ padding: "4px 8px" }}>{ms(r.latency_ms)}</td>
                    <td style={{ padding: "4px 8px", color: "var(--ink-3)" }}>{r.est_cost_usd == null ? "—" : cost(r.est_cost_usd)}</td>
                    <td style={{ padding: "4px 8px", fontFamily: "var(--font-mono)", color: "var(--ink-3)" }}>{r.prompt_hash.slice(0, 8)}</td>
                    <td style={{ padding: "4px 8px" }}>
                      {r.success === 1
                        ? (r.fallback_from
                            ? <span style={{ color: "var(--c-borderline)" }} title={`fell back from ${r.fallback_from}`}>✓⚠</span>
                            : <span style={{ color: "var(--c-optimal, #16a34a)" }}>✓</span>)
                        : <span style={{ color: "var(--c-atrisk, #dc2626)" }} title={r.error_message ?? ""}>{isTruncated(r) ? "✗ truncated" : "✗"}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {isOpen && <TraceDetail generationId={genId} />}
          </div>
        );
      })}
    </div>
  );
}
