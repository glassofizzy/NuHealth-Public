"use client";

// Hand-rolled SVG latency waterfall for one insights generation run.
// One row per LLM call (S1×N → S2 → S3 → S4); bar width ∝ latency, colour by status.
// Truncated calls (hit max_tokens) get a diagonal hatch, echoing Sentry's error spans.

export interface WaterfallRow {
  id: string;
  stage: number;
  pattern_id: string | null;
  latency_ms: number;
  success: number;
  finish_reason: string | null;
  fallback_from: string | null;
}

function isTruncated(r: WaterfallRow): boolean {
  return r.finish_reason === "max_tokens" || r.finish_reason === "MAX_TOKENS";
}

/**
 * Best-effort calls the orchestrator tolerates — a failure here does NOT stop the
 * run; the report is still produced. Covers the Stage-4 critic, the Stage-6 judge,
 * and the Stage-2 mechanical-readouts call (Workstream D graceful degradation).
 * Used by the trace views so a tolerated failure isn't shown as a fatal run stop.
 */
export function isBestEffortCall(stage: number | string, patternId: string | null): boolean {
  return stage === "judge"
    || stage === 4
    || (stage === 2 && patternId === "cross_system_derived");
}

function fmtMs(v: number): string {
  return v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`;
}

export default function StageWaterfall({
  rows, selectedId, onSelect,
}: {
  rows: WaterfallRow[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  if (rows.length === 0) return null;

  const W = 760;
  const labelW = 168;
  const durW = 60;
  const rowH = 26;
  const barX = labelW;
  const barW = W - labelW - durW;
  const H = rows.length * rowH + 8;
  const maxLatency = Math.max(...rows.map(r => r.latency_ms), 1);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Stage latency waterfall"
         style={{ fontFamily: "var(--num-font)" }}>
      <defs>
        <pattern id="wf-hatch" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="6" height="6" fill="var(--c-highrisk-band)" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--c-highrisk)" strokeWidth="2" />
        </pattern>
      </defs>
      {rows.map((r, i) => {
        const y = i * rowH + 4;
        const w = Math.max(2, (r.latency_ms / maxLatency) * barW);
        const failed = r.success === 0;
        const trunc = isTruncated(r);
        const fill = trunc ? "url(#wf-hatch)" : failed ? "var(--c-atrisk-band)" : "var(--c-optimal-band)";
        const selected = selectedId === r.id;
        const stageLabel = typeof r.stage === "number" ? `S${r.stage}` : r.stage;
        const label = `${stageLabel}${r.pattern_id ? " · " + r.pattern_id : ""}`;
        return (
          <g key={r.id} style={{ cursor: onSelect ? "pointer" : "default" }}
             onClick={() => onSelect?.(r.id)}>
            {selected && (
              <rect x={0} y={y - 2} width={W} height={rowH - 2} rx={4} fill="var(--accent-soft)" />
            )}
            <text x={4} y={y + rowH / 2} dominantBaseline="middle"
                  fontSize={11} fill="var(--ink-2)" style={{ fontWeight: selected ? 600 : 400 }}>
              {label.length > 26 ? label.slice(0, 25) + "…" : label}
            </text>
            <rect x={barX} y={y + 4} width={w} height={rowH - 14} rx={3} fill={fill}
                  stroke={failed || trunc ? "var(--c-atrisk)" : "var(--c-optimal)"} strokeWidth={0.5} />
            {(failed || r.fallback_from) && (
              <text x={barX + w + 4} y={y + rowH / 2 - 6} dominantBaseline="middle"
                    fontSize={9} fill="var(--c-atrisk)">{trunc ? "truncated" : failed ? "failed" : "fallback"}</text>
            )}
            <text x={barX + w + 4} y={y + rowH / 2 + (failed || r.fallback_from ? 4 : 0)} dominantBaseline="middle"
                  fontSize={10} fill="var(--ink-3)">{fmtMs(r.latency_ms)}</text>
          </g>
        );
      })}
    </svg>
  );
}
