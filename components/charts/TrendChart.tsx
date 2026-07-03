"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { LifeEvent } from "@/lib/db";
import { formatBioValue } from "@/lib/formatResultValue";

export interface Reading {
  value: number;
  date: string;
  status: "optimal" | "borderline" | "atrisk";
  cyclePhase?: string | null;
  /** IVF cycle ID — present when this reading was entered via the IVF stim modal. */
  cycleId?: string | null;
  ranges: { ref: [number, number]; optimal: [number, number] };
  /** Detection-limit operator (e.g. "<" for "<3 cells/µL") — for display only */
  valueOperator?: string | null;
  /** Non-numeric qualitative result text (e.g. "Negative", "Trace") — for display only */
  qualitativeResult?: string | null;
}

interface Props {
  readings: Reading[];
  unit: string;
  phaseDependent?: boolean;
  chartStyle?: "line" | "stepped";
  dateRange: { start: string; end: string };
  lifeEvents?: LifeEvent[];
}

const fmtShort = (s: string) =>
  new Date(s).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
const fmtFull = (s: string) =>
  new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const toMs = (s: string) => new Date(s).getTime();

export default function TrendChart({
  readings, unit, phaseDependent, chartStyle = "line", dateRange, lifeEvents = [],
}: Props) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const router = useRouter();

  const filtered = readings.filter(r => r.date >= dateRange.start && r.date <= dateRange.end);
  if (filtered.length === 0) return <div className="chart-empty">No readings in this range.</div>;

  // ── Split into numeric (plottable) and qualitative (annotation) tracks ──
  const numericFiltered = filtered.filter(r => !r.qualitativeResult);
  const qualFiltered    = filtered.filter(r =>  r.qualitativeResult);

  const W = 1000, H = 220;
  const M = { t: 52, r: 28, b: 56, l: 72 }; // extra top margin for event brackets
  const innerW = W - M.l - M.r, innerH = H - M.t - M.b;

  const x0 = toMs(dateRange.start), x1 = toMs(dateRange.end);
  const xScale = (ms: number) => M.l + ((ms - x0) / Math.max(1, x1 - x0)) * innerW;

  // Pure qualitative biomarker — render a simple timeline list, no SVG chart
  if (numericFiltered.length === 0) {
    return (
      <div className="trend-chart-wrap">
        <div className="qual-timeline">
          {qualFiltered.map((r, i) => (
            <div key={i} className={`qual-timeline-entry status-${r.status}`}>
              <span className="qual-tl-date">{fmtShort(r.date)}</span>
              <span className="qual-tl-label">{r.qualitativeResult}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Y-scale is built only from numeric readings — qualitative sentinel 0 never contaminates the axis
  const ys: number[] = [];
  numericFiltered.forEach(r => {
    ys.push(r.value);
    if (isFinite(r.ranges.ref[0]))     ys.push(r.ranges.ref[0]);
    if (isFinite(r.ranges.ref[1]))     ys.push(r.ranges.ref[1]);
    if (isFinite(r.ranges.optimal[0])) ys.push(r.ranges.optimal[0]);
    if (isFinite(r.ranges.optimal[1])) ys.push(r.ranges.optimal[1]);
  });
  let yMin = Math.min(...ys), yMax = Math.max(...ys);
  const span = Math.max(0.001, yMax - yMin);
  yMin -= span * 0.18; yMax += span * 0.18;
  if (yMin < 0 && Math.min(...ys) >= 0) yMin = 0;
  const yScale = (v: number) => M.t + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

  // Representative ranges from latest *numeric* reading
  const rep = numericFiltered[numericFiltered.length - 1];
  const [rLo, rHi] = rep.ranges.ref;
  const [oLo, oHi] = rep.ranges.optimal;
  // High-risk thresholds: 60% of ref span beyond each ref boundary
  const refSpan = Math.max(0.001, rHi - rLo);
  const hrHi = rHi + refSpan * 0.6;
  const hrLo = rLo - refSpan * 0.6;

  // Clamped rect helper — lo/hi in data-space
  const zoneRect = (lo: number, hi: number, cls: string, key: string) => {
    const yTop = Math.max(M.t, yScale(Math.min(yMax, hi)));
    const yBot = Math.min(M.t + innerH, yScale(Math.max(yMin, lo)));
    const h = yBot - yTop;
    if (h <= 0) return null;
    return <rect key={key} x={M.l} y={yTop} width={innerW} height={h} className={cls} />;
  };

  // Phase-dependent path bands (follow per-reading ranges) — numeric readings only
  const buildBandPath = (which: "ref" | "optimal") => {
    const pts = numericFiltered.map(r => ({ ...r, x: xScale(toMs(r.date)) }));
    if (pts.length === 0) return "";
    const topPts: [number, number][] = [], botPts: [number, number][] = [];
    pts.forEach((p, i) => {
      const xL = i === 0 ? M.l : (p.x + pts[i - 1].x) / 2;
      const xR = i === pts.length - 1 ? M.l + innerW : (p.x + pts[i + 1].x) / 2;
      const hi = isFinite(p.ranges[which][1]) ? yScale(p.ranges[which][1]) : M.t;
      const lo = isFinite(p.ranges[which][0]) ? yScale(p.ranges[which][0]) : M.t + innerH;
      topPts.push([xL, hi], [xR, hi]);
      botPts.push([xL, lo], [xR, lo]);
    });
    return (
      "M" + topPts.map(p => p.join(",")).join(" L ") +
      " L " + [...botPts].reverse().map(p => p.join(",")).join(" L ") + " Z"
    );
  };

  // points = numeric readings only; qualPoints = qualitative annotation markers
  const points    = numericFiltered.map(r => ({ ...r, x: xScale(toMs(r.date)) }));
  const qualPoints = qualFiltered.map(r => ({ ...r, x: xScale(toMs(r.date)) }));

  const yTicks = Array.from({ length: 6 }, (_, i) => yMin + (yMax - yMin) * (i / 5));

  const xTicks = (() => {
    const start = new Date(dateRange.start), end = new Date(dateRange.end);
    const spanMs = end.getTime() - start.getTime();
    const stepM = spanMs > 18 * 30 * 86400000 ? 6 : spanMs > 6 * 30 * 86400000 ? 3 : 1;
    const out: Date[] = [];
    let d = new Date(start.getFullYear(), start.getMonth(), 1);
    while (d <= end) {
      if (d >= start) out.push(new Date(d));
      d = new Date(d.getFullYear(), d.getMonth() + stepM, 1);
    }
    return out;
  })();

  // Life event bracket data. Nearby events get stacked into lanes so their
  // labels never overlap (e.g. two IVF cycles a month apart); the SVG viewBox
  // grows upward by the extra lanes so nothing clips.
  const BRACKET_LANE_H = 16;
  const bracketLaneEnds: number[] = [];
  const eventBrackets = lifeEvents
    .filter(e => toMs(e.end_date || dateRange.end) >= x0 && toMs(e.start_date) <= x1)
    .map(e => {
      const sx = xScale(Math.max(x0, toMs(e.start_date)));
      const ex = xScale(Math.min(x1, toMs(e.end_date || dateRange.end)));
      // Visual footprint = bracket span ∪ centred label (~10px uppercase ≈ 7px/char),
      // with the label x clamped so text near the edges stays inside the canvas.
      const halfLabel = e.label.length * 3.6;
      const labelX = Math.min(Math.max((sx + ex) / 2, halfLabel + 4), W - halfLabel - 4);
      const lx0 = Math.min(sx, labelX - halfLabel);
      const lx1 = Math.max(ex, labelX + halfLabel);
      return { ...e, sx, ex, labelX, lx0, lx1, isOngoing: !e.end_date, isPoint: Math.abs(ex - sx) < 4, lane: 0 };
    })
    .sort((a, b) => a.lx0 - b.lx0)
    .map(e => {
      let lane = bracketLaneEnds.findIndex(end => end + 10 <= e.lx0);
      if (lane === -1) { lane = bracketLaneEnds.length; bracketLaneEnds.push(e.lx1); }
      else bracketLaneEnds[lane] = e.lx1;
      return { ...e, lane };
    });
  const bracketTopExtra = Math.max(0, bracketLaneEnds.length - 1) * BRACKET_LANE_H;

  const linePath = (() => {
    if (chartStyle === "stepped") {
      let p = `M ${points[0].x} ${yScale(points[0].value)}`;
      for (let i = 1; i < points.length; i++) {
        const mid = (points[i].x + points[i - 1].x) / 2;
        p += ` L ${mid} ${yScale(points[i - 1].value)} L ${mid} ${yScale(points[i].value)} L ${points[i].x} ${yScale(points[i].value)}`;
      }
      return p;
    }
    return "M " + points.map(p => `${p.x} ${yScale(p.value)}`).join(" L ");
  })();

  return (
    <div className="trend-chart-wrap">
      <svg className="trend-chart" viewBox={`0 ${-bracketTopExtra} ${W} ${H + bracketTopExtra}`} preserveAspectRatio="xMidYMid meet">
        <defs>
          <clipPath id="chart-clip">
            <rect x={M.l} y={M.t} width={innerW} height={innerH} />
          </clipPath>
        </defs>

        {/* ── Zone bands ── */}
        <g clipPath="url(#chart-clip)">
          {/* White base ensures bands composite against pure white, not the warm card surface */}
          <rect x={M.l} y={M.t} width={innerW} height={innerH} fill="white" />
          {phaseDependent ? (
            // Phase-dependent: layered path bands (no band-highrisk full rect — white base handles background)
            <>
              <path d={buildBandPath("ref")}     className="band-warning" />
              <path d={buildBandPath("optimal")} className="band-optimal" />
            </>
          ) : (
            // Flat 4-zone horizontal bands (outermost first, innermost last)
            <>
              {/* High-risk: beyond 60% of ref span outside ref */}
              {zoneRect(hrHi,  yMax,  "band-highrisk", "hz-hi")}
              {zoneRect(yMin,  hrLo,  "band-highrisk", "hz-lo")}
              {/* Warning: outside ref, inside high-risk threshold */}
              {zoneRect(rHi,   hrHi,  "band-warning",  "az-hi")}
              {zoneRect(hrLo,  rLo,   "band-warning",  "az-lo")}
              {/* Borderline: inside ref, outside optimal */}
              {zoneRect(oHi,   rHi,   "band-ref",      "rz-hi")}
              {zoneRect(rLo,   oLo,   "band-ref",      "rz-lo")}
              {/* Optimal */}
              {zoneRect(oLo,   oHi,   "band-optimal",  "oz")}
            </>
          )}
        </g>

        {/* ── Ref boundary dashed edges ── */}
        <g clipPath="url(#chart-clip)">
          <line x1={M.l} x2={M.l + innerW} y1={yScale(rLo)} y2={yScale(rLo)} className="band-edge" />
          <line x1={M.l} x2={M.l + innerW} y1={yScale(rHi)} y2={yScale(rHi)} className="band-edge" />
        </g>

        {/* ── Life event brackets ── */}
        {eventBrackets.map(e => {
          const bracketY = M.t - 16 - e.lane * BRACKET_LANE_H;
          const tickH = 8;
          return (
            <g key={e.id} className={`event-bracket event-${e.kind}`}>
              {e.isPoint ? (
                <>
                  <circle cx={e.sx} cy={bracketY} r={3.5} className="event-bracket-dot" />
                  <line x1={e.sx} y1={bracketY + 4} x2={e.sx} y2={M.t + innerH}
                    className="event-bracket-vline" />
                  <text x={e.labelX} y={bracketY - 8} textAnchor="middle" className="event-bracket-label">
                    {e.label}
                  </text>
                </>
              ) : (
                <>
                  <line x1={e.sx} y1={bracketY} x2={e.ex} y2={bracketY}
                    className="event-bracket-line"
                    strokeDasharray={e.isOngoing ? "5 3" : undefined} />
                  <line x1={e.sx} y1={bracketY - tickH / 2} x2={e.sx} y2={bracketY + tickH / 2}
                    className="event-bracket-tick" />
                  {!e.isOngoing && (
                    <line x1={e.ex} y1={bracketY - tickH / 2} x2={e.ex} y2={bracketY + tickH / 2}
                      className="event-bracket-tick" />
                  )}
                  <text x={e.labelX} y={bracketY - 7} textAnchor="middle" className="event-bracket-label">
                    {e.label}
                  </text>
                  <line x1={e.sx} y1={bracketY + tickH / 2} x2={e.sx} y2={M.t + innerH}
                    className="event-bracket-vline" />
                  {!e.isOngoing && (
                    <line x1={e.ex} y1={bracketY + tickH / 2} x2={e.ex} y2={M.t + innerH}
                      className="event-bracket-vline" />
                  )}
                </>
              )}
            </g>
          );
        })}

        {/* ── Y grid + labels ── */}
        {yTicks.map((y, i) => (
          <g key={i} className="grid-y">
            <line x1={M.l} x2={M.l + innerW} y1={yScale(y)} y2={yScale(y)} />
            <text x={M.l - 10} y={yScale(y) + 4} textAnchor="end" className="axis-label num">
              {Math.abs(y) >= 100 ? y.toFixed(0) : Math.abs(y) >= 10 ? y.toFixed(1) : y.toFixed(2)}
            </text>
          </g>
        ))}

        {/* ── X axis labels ── */}
        {xTicks.map((d, i) => {
          const ms = d.getTime();
          if (ms < x0 || ms > x1) return null;
          return (
            <text key={i} x={xScale(ms)} y={M.t + innerH + 22} textAnchor="middle" className="axis-label">
              {fmtShort(d.toISOString().slice(0, 10))}
            </text>
          );
        })}

        <line x1={M.l} x2={M.l + innerW} y1={M.t + innerH} y2={M.t + innerH} className="axis-base" />

        {/* ── Data line ── */}
        <path d={linePath} className="trend-line" clipPath="url(#chart-clip)" />

        {/* ── Qualitative annotation vlines (plotted behind data points) ── */}
        {qualPoints.map((p, i) => (
          <g key={`q-${i}`} className={`qual-marker qual-marker-${p.status}`}>
            <line x1={p.x} x2={p.x} y1={M.t} y2={M.t + innerH} className="qual-vline" />
            <text x={p.x} y={M.t + innerH + 38} textAnchor="middle" className="qual-label">
              {p.qualitativeResult}
            </text>
          </g>
        ))}

        {/* ── Data points (numeric only) ── */}
        {points.map((p, i) => (
          <g key={i} className={`pt pt-${p.status}`}
            style={{ cursor: p.cycleId ? "pointer" : "default" }}
            onClick={() => { if (p.cycleId) router.push(`/ivf?cycle=${p.cycleId}`); }}
            onMouseEnter={() => setHoverIdx(i)} onMouseLeave={() => setHoverIdx(null)}>
            <circle cx={p.x} cy={yScale(p.value)} r="14" className="pt-hit" />
            <circle cx={p.x} cy={yScale(p.value)} r={hoverIdx === i ? 7 : 5} className="pt-dot" />
          </g>
        ))}

        {/* ── Hover tooltip ── */}
        {hoverIdx !== null && (() => {
          const p = points[hoverIdx];
          const tx = p.x, ty = yScale(p.value);
          const flipX = tx > W * 0.7;
          const ttW = 200, ttH = 78;
          const boxX = flipX ? tx - ttW - 14 : tx + 14;
          const boxY = Math.max(M.t + 6, ty - ttH / 2);
          return (
            <g className="tt">
              <line x1={tx} x2={tx} y1={M.t} y2={M.t + innerH} className="tt-rule" />
              <rect x={boxX} y={boxY} width={ttW} height={ttH} rx="6" className="tt-box" />
              <text x={boxX + 14} y={boxY + 22} className="tt-date">{fmtFull(p.date)}</text>
              <text x={boxX + 14} y={boxY + 48} className="tt-val num">
                {p.qualitativeResult
                  ? p.qualitativeResult
                  : <>{p.valueOperator ? `${p.valueOperator}${formatBioValue(p.value)}` : formatBioValue(p.value)} <tspan className="tt-unit">{unit}</tspan></>
                }
              </text>
              <text x={boxX + 14} y={boxY + 66} className={`tt-status status-${p.status}`}>
                {p.status === "optimal" ? "Optimal" : p.status === "borderline" ? "Borderline" : "Out of range"}
                {phaseDependent && p.cyclePhase && <tspan className="tt-phase"> · {p.cyclePhase}</tspan>}
              </text>
            </g>
          );
        })()}
      </svg>
    </div>
  );
}
