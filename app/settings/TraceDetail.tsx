"use client";

import { useEffect, useMemo, useState } from "react";
import StageWaterfall, { type WaterfallRow, isBestEffortCall } from "@/components/charts/StageWaterfall";

// Mirrors TraceDetailRow from app/api/traces/[generationId]/route.ts (kept local to
// avoid importing a server module — that route pulls in lib/db).
interface DetailRow {
  id: string;
  generation_id: string;
  report_id: string | null;
  stage: number;
  pattern_id: string | null;
  model_used: string | null;
  resolved_model: string | null;
  prompt_hash: string;
  prompt_version: number | null;
  max_tokens: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  total_tokens: number | null;
  reasoning_tokens: number | null;
  latency_ms: number;
  finish_reason: string | null;
  request_id: string | null;
  refusal_safety: string | null;
  fallback_from: string | null;
  fallback_reason: string | null;
  success: number;
  error_message: string | null;
  response: string | null;
  created_at: string;
  system_prompt: string | null;
  user_message: string | null;
  est_cost_usd: number | null;
}

const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`);
const cost = (v: number | null) => (v == null ? "—" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(3)}`);
const num = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString());

function codeBlockStyle(): React.CSSProperties {
  return {
    fontFamily: "var(--font-mono)", fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-word",
    background: "var(--surface-2)", border: "1px solid var(--hair)", borderRadius: "var(--rad-sm)",
    padding: 10, maxHeight: 320, overflow: "auto", margin: "6px 0 0", color: "var(--ink-2)",
  };
}

function Row({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: 8, padding: "3px 0", fontSize: 12 }}>
      <span style={{ color: "var(--ink-3)" }}>{k}</span>
      <span className={mono ? undefined : "num"} style={mono ? { fontFamily: "var(--font-mono)", wordBreak: "break-all" } : undefined}>{v}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details open className="card" style={{ padding: 14 }}>
      <summary className="label" style={{ cursor: "pointer", listStyle: "none" }}>{title}</summary>
      <div style={{ marginTop: 10 }}>{children}</div>
    </details>
  );
}

export default function TraceDetail({ generationId }: { generationId: string }) {
  const [rows, setRows] = useState<DetailRow[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/traces/${generationId}`)
      .then(r => r.json())
      .then((data: DetailRow[]) => {
        setRows(data);
        setSelectedId(data[0]?.id ?? null);
      })
      .catch(() => setRows([]));
  }, [generationId]);

  const totals = useMemo(() => {
    if (!rows) return null;
    return {
      tokens: rows.reduce((s, r) => s + (r.total_tokens ?? (r.input_tokens ?? 0) + (r.output_tokens ?? 0)), 0),
      costNull: rows.some(r => r.est_cost_usd == null),
      cost: rows.reduce((s, r) => s + (r.est_cost_usd ?? 0), 0),
      latency: rows.reduce((s, r) => s + r.latency_ms, 0),
    };
  }, [rows]);

  if (!rows) return <div style={{ fontSize: 12, color: "var(--ink-3)", padding: 8 }}>Loading run…</div>;
  if (rows.length === 0) return <div style={{ fontSize: 12, color: "var(--ink-3)", padding: 8 }}>No calls for this run.</div>;

  const sel = rows.find(r => r.id === selectedId) ?? rows[0];
  const failed = rows.filter(r => r.success === 0);
  // A failure is only a "stop" if it's on the critical path — best-effort calls
  // (critic / judge / Stage-2 derived readouts) are tolerated; the run continues.
  const criticalFailed = failed.filter(r => !isBestEffortCall(r.stage, r.pattern_id));
  const degradedOnly = criticalFailed.length === 0 && failed.length > 0;
  const stagesPresent = new Set(rows.map(r => r.stage));
  // The "missing late stages" hint only applies to numeric insights runs, not
  // string-labelled calls (e.g. "vaccine_extraction") that are standalone.
  const isInsightRun = rows.some(r => typeof r.stage === "number");
  const missingLate = isInsightRun ? [3, 4].filter(s => !stagesPresent.has(s)) : [];
  const fellBack = rows.filter(r => r.fallback_from);
  const reportId = rows[0]?.report_id;
  const refusal = sel.refusal_safety;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
      {/* Header */}
      <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <div style={{ fontSize: 13 }}>
          <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>{generationId.slice(0, 8)}</span>
          <span style={{ color: "var(--ink-3)", marginLeft: 10 }}>{rows[0].created_at.slice(0, 19).replace("T", " ")}</span>
          {reportId && <span style={{ color: "var(--ink-3)", marginLeft: 10 }}>report {reportId.slice(0, 8)}</span>}
        </div>
        <div style={{ display: "flex", gap: 14, alignItems: "baseline" }}>
          <span className="num" style={{ fontSize: 12, color: "var(--ink-3)" }}>
            {totals!.tokens.toLocaleString()} tokens · {totals!.costNull ? "~" : ""}{cost(totals!.cost)} · {ms(totals!.latency)} · {rows.length} calls
          </span>
          <button className="pill-btn ghost" style={{ fontSize: 12 }}
                  onClick={() => navigator.clipboard?.writeText(JSON.stringify(rows, null, 2))}>Copy JSON</button>
        </div>
      </div>

      {/* Abort banner — only a critical-path failure or missing late stage is fatal. */}
      {(criticalFailed.length > 0 || missingLate.length > 0) && (
        <div className="card" style={{ background: "var(--c-atrisk-soft)", border: "1px solid var(--c-atrisk)", fontSize: 12 }}>
          {criticalFailed.length > 0 ? (
            <span><strong>Stopped at {(() => {
              const nums = criticalFailed.map(f => f.stage).filter((s): s is number => typeof s === "number");
              return nums.length ? `Stage ${Math.min(...nums)}` : String(criticalFailed[0].stage);
            })()}.</strong> {criticalFailed[0].error_message ?? "Call failed."}</span>
          ) : (
            <span><strong>Incomplete run.</strong> Missing {missingLate.map(s => `S${s}`).join(", ")} — the pipeline did not reach the later stages.</span>
          )}
        </div>
      )}

      {/* Degraded banner — a best-effort call failed but the report still generated. */}
      {degradedOnly && missingLate.length === 0 && (
        <div className="card" style={{ background: "var(--c-borderline-soft)", border: "1px solid var(--c-borderline)", fontSize: 12 }}>
          <strong>Report generated with a degraded section.</strong>{" "}
          A best-effort call failed ({failed.map(f => typeof f.stage === "number" ? `S${f.stage}` : f.stage).join(", ")}) — the rest of the pipeline completed.
        </div>
      )}

      {/* Fallback summary */}
      {fellBack.length > 0 && (
        <div className="card" style={{ background: "var(--c-borderline-soft)", border: "1px solid var(--c-borderline)", fontSize: 12 }}>
          <strong>Provider fallback on {fellBack.length} call{fellBack.length > 1 ? "s" : ""}.</strong>{" "}
          <span style={{ fontFamily: "var(--font-mono)" }}>{fellBack[0].fallback_from} → {fellBack[0].model_used}</span>
          {fellBack[0].fallback_reason ? ` (${fellBack[0].fallback_reason})` : ""}
        </div>
      )}

      {/* Waterfall */}
      <Section title="Stage waterfall">
        <StageWaterfall rows={rows as WaterfallRow[]} selectedId={selectedId} onSelect={setSelectedId} />
      </Section>

      {/* Selected call */}
      <div className="label" style={{ marginTop: 4 }}>
        Call detail — {typeof sel.stage === "number" ? `S${sel.stage}` : sel.stage}{sel.pattern_id ? ` · ${sel.pattern_id}` : ""}
      </div>

      <Section title="LLM request">
        <Row k="requested model" v={sel.model_used ?? "—"} />
        <Row k="resolved model" v={sel.resolved_model ?? "—"} mono />
        <Row k="prompt version" v={sel.prompt_version != null ? `v${sel.prompt_version}` : "—"} />
        <Row k="prompt hash" v={sel.prompt_hash} mono />
        <Row k="max tokens" v={num(sel.max_tokens)} />
        {sel.system_prompt != null
          ? <details style={{ marginTop: 8 }}><summary style={{ cursor: "pointer", fontSize: 12, color: "var(--ink-3)" }}>system prompt</summary><pre style={codeBlockStyle()}>{sel.system_prompt}</pre></details>
          : <div style={{ fontSize: 11, color: "var(--ink-4)", marginTop: 8 }}>System prompt not captured (Insight tracing was off for this run).</div>}
        {sel.user_message != null && (
          <details style={{ marginTop: 6 }}><summary style={{ cursor: "pointer", fontSize: 12, color: "var(--ink-3)" }}>user payload</summary><pre style={codeBlockStyle()}>{sel.user_message}</pre></details>
        )}
      </Section>

      <Section title="Usage & params">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 24px" }}>
          <div>
            <div className="label" style={{ fontSize: 9, marginBottom: 2 }}>Usage</div>
            <Row k="input tokens" v={num(sel.input_tokens)} />
            <Row k="output tokens" v={num(sel.output_tokens)} />
            <Row k="reasoning tokens" v={num(sel.reasoning_tokens)} />
            <Row k="cache read / write" v={`${num(sel.cache_read_tokens)} / ${num(sel.cache_write_tokens)}`} />
            <Row k="total tokens" v={num(sel.total_tokens)} />
            <Row k="est. cost" v={cost(sel.est_cost_usd)} />
            <Row k="latency" v={ms(sel.latency_ms)} />
          </div>
          <div>
            <div className="label" style={{ fontSize: 9, marginBottom: 2 }}>Model / quality</div>
            <Row k="finish reason" v={sel.finish_reason ?? "—"} />
            <Row k="status" v={sel.success === 1
              ? <span style={{ color: "var(--c-optimal)" }}>✓ ok</span>
              : <span style={{ color: "var(--c-atrisk)" }}>✗ {sel.error_message ?? "failed"}</span>} />
            <Row k="request id" v={sel.request_id ?? "—"} mono />
            <Row k="fallback" v={sel.fallback_from ? `${sel.fallback_from} → ${sel.model_used}` : "—"} mono />
            {refusal && (
              <details style={{ marginTop: 4 }}><summary style={{ cursor: "pointer", fontSize: 12, color: "var(--c-borderline)" }}>refusal / safety</summary><pre style={codeBlockStyle()}>{refusal}</pre></details>
            )}
          </div>
        </div>
      </Section>

      <Section title="Output">
        <div style={{ fontSize: 11, color: "var(--ink-3)", marginBottom: 4 }}>
          {sel.success === 1 ? "Parsed OK" : "Malformed / truncated — flagged as failed"}
        </div>
        {sel.response != null
          ? <pre style={codeBlockStyle()}>{sel.response}</pre>
          : <div style={{ fontSize: 11, color: "var(--ink-4)" }}>No response stored (the call failed before returning).</div>}
      </Section>
    </div>
  );
}
