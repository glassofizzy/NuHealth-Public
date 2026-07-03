"use client";
import { useState } from "react";
import type { Reading } from "./TrendChart";
import { formatBioValue } from "@/lib/formatResultValue";

interface Series { name: string; unit: string; readings: Reading[]; color: string }

interface Props {
  series: Series[];
  dateRange: { start: string; end: string };
}

const fmtShort = (s: string) => new Date(s).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
const fmtFull  = (s: string) => new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const toMs     = (s: string) => new Date(s).getTime();

export default function CompareChart({ series, dateRange }: Props) {
  const [hover, setHover] = useState<{ sid: number; j: number } | null>(null);

  const W = 1000, H = 380;
  const M = { t: 28, r: 28, b: 56, l: 64 };
  const innerW = W - M.l - M.r, innerH = H - M.t - M.b;
  const x0 = toMs(dateRange.start), x1 = toMs(dateRange.end);
  const xScale = (ms: number) => M.l + ((ms - x0) / Math.max(1, x1 - x0)) * innerW;

  const yMin = -25, yMax = 125;
  const yScale = (pct: number) => M.t + innerH - ((pct - yMin) / (yMax - yMin)) * innerH;

  const normalize = (r: Reading) => {
    const [lo, hi] = r.ranges.ref;
    const range = (hi - lo) || 1;
    return ((r.value - lo) / range) * 100;
  };

  const built = series.map((s, i) => ({
    ...s,
    points: s.readings
      .filter(r => r.date >= dateRange.start && r.date <= dateRange.end)
      .map(r => ({
        ...r,
        x: xScale(toMs(r.date)),
        y: yScale(Math.max(yMin, Math.min(yMax, normalize(r)))),
        pct: normalize(r),
      })),
  }));

  const xTicks = (() => {
    const start = new Date(dateRange.start), end = new Date(dateRange.end);
    const spanMs = end.getTime() - start.getTime();
    const stepM = spanMs > 18*30*86400000 ? 6 : spanMs > 6*30*86400000 ? 3 : 1;
    const out: Date[] = [];
    let d = new Date(start.getFullYear(), start.getMonth(), 1);
    while (d <= end) { if (d >= start) out.push(new Date(d)); d = new Date(d.getFullYear(), d.getMonth() + stepM, 1); }
    return out;
  })();

  return (
    <div className="trend-chart-wrap">
      <svg className="trend-chart compare" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
        <rect x={M.l} y={yScale(100)} width={innerW} height={yScale(0) - yScale(100)} className="band-ref" />
        <line x1={M.l} x2={M.l + innerW} y1={yScale(50)} y2={yScale(50)} className="grid-mid" />

        {[{ y: 0, label: "Low ref" }, { y: 50, label: "Mid" }, { y: 100, label: "High ref" }].map((t, i) => (
          <g key={i}>
            <line x1={M.l} x2={M.l + innerW} y1={yScale(t.y)} y2={yScale(t.y)} className="grid-y" />
            <text x={M.l - 10} y={yScale(t.y) + 4} textAnchor="end" className="axis-label">{t.label}</text>
          </g>
        ))}

        {xTicks.map((d, i) => {
          const ms = d.getTime();
          if (ms < x0 || ms > x1) return null;
          return <text key={i} x={xScale(ms)} y={M.t + innerH + 22} textAnchor="middle" className="axis-label">{fmtShort(d.toISOString().slice(0,10))}</text>;
        })}

        <line x1={M.l} x2={M.l + innerW} y1={M.t + innerH} y2={M.t + innerH} className="axis-base" />

        {built.map((s, i) => (
          <g key={i} className="cmp-series" style={{ color: s.color }}>
            <path d={"M " + s.points.map(p => `${p.x} ${p.y}`).join(" L ")} className="cmp-line" />
            {s.points.map((p, j) => (
              <circle key={j} cx={p.x} cy={p.y}
                r={hover?.sid === i && hover?.j === j ? 6 : 3.5} className="cmp-dot"
                onMouseEnter={() => setHover({ sid: i, j })}
                onMouseLeave={() => setHover(null)} />
            ))}
          </g>
        ))}

        {hover !== null && (() => {
          const s = built[hover.sid];
          const p = s.points[hover.j];
          if (!p) return null;
          const flipX = p.x > W * 0.7;
          const ttW = 220, ttH = 72;
          const bx = flipX ? p.x - ttW - 14 : p.x + 14;
          const by = Math.max(M.t + 6, p.y - ttH/2);
          return (
            <g className="tt">
              <rect x={bx} y={by} width={ttW} height={ttH} rx="6" className="tt-box" />
              <text x={bx+14} y={by+22} className="tt-date">{s.name}</text>
              <text x={bx+14} y={by+44} className="tt-val num">{formatBioValue(p.value)} <tspan className="tt-unit">{s.unit}</tspan></text>
              <text x={bx+14} y={by+62} className={`tt-status status-${p.status}`}>{fmtFull(p.date)} · {p.pct.toFixed(0)}% of ref</text>
            </g>
          );
        })()}
      </svg>
    </div>
  );
}
