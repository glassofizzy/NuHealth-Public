"use client";
import type { Reading } from "./TrendChart";

interface Props { readings: Reading[]; chartStyle?: "line" | "stepped" }

export default function MiniTrend({ readings, chartStyle = "line" }: Props) {
  if (!readings.length) return null;
  const W = 600, H = 120;
  const M = { t: 8, r: 12, b: 14, l: 12 };
  const innerW = W - M.l - M.r, innerH = H - M.t - M.b;

  const dates = readings.map(r => new Date(r.date).getTime());
  const x0 = Math.min(...dates), x1 = Math.max(...dates);
  const xScale = (ms: number) => M.l + ((ms - x0) / Math.max(1, x1 - x0)) * innerW;

  const ys = readings.flatMap(r => [r.value, r.ranges.ref[0], r.ranges.ref[1]]).filter(v => isFinite(v));
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = (hi - lo) * 0.2 || 1; lo -= pad; hi += pad;
  const yScale = (v: number) => M.t + innerH - ((v - lo) / (hi - lo)) * innerH;

  const points = readings.map(r => ({ ...r, x: xScale(new Date(r.date).getTime()), y: yScale(r.value) }));

  const buildBand = (which: "ref" | "optimal") => {
    const top: [number, number][] = [], bot: [number, number][] = [];
    points.forEach((p, i) => {
      const xL = i === 0 ? M.l : (p.x + points[i-1].x) / 2;
      const xR = i === points.length-1 ? M.l + innerW : (p.x + points[i+1].x) / 2;
      const hi2 = isFinite(p.ranges[which][1]) ? yScale(p.ranges[which][1]) : M.t;
      const lo2 = isFinite(p.ranges[which][0]) ? yScale(p.ranges[which][0]) : M.t + innerH;
      top.push([xL, hi2], [xR, hi2]); bot.push([xL, lo2], [xR, lo2]);
    });
    return "M" + top.map(p => p.join(",")).join(" L ") + " L " + [...bot].reverse().map(p => p.join(",")).join(" L ") + " Z";
  };

  let linePath = "";
  if (chartStyle === "stepped") {
    linePath = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length; i++) {
      const mid = (points[i].x + points[i-1].x) / 2;
      linePath += ` L ${mid} ${points[i-1].y} L ${mid} ${points[i].y} L ${points[i].x} ${points[i].y}`;
    }
  } else {
    linePath = "M " + points.map(p => `${p.x} ${p.y}`).join(" L ");
  }

  return (
    <svg className="trend-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
      {/* Warning (red) fills everywhere outside the ref range; ref and optimal layer on top */}
      <rect x={M.l} y={M.t} width={innerW} height={innerH} className="band-warning" />
      <path d={buildBand("ref")}     className="band-ref" />
      <path d={buildBand("optimal")} className="band-optimal" />
      <path d={linePath} className="trend-line" />
      {points.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y}
          r={i === points.length - 1 ? 4 : 2.5}
          style={{
            stroke: `var(--c-${p.status === "atrisk" ? "atrisk" : p.status === "borderline" ? "borderline" : "optimal"})`,
            fill: i === points.length - 1 ? `var(--c-${p.status === "atrisk" ? "atrisk" : p.status === "borderline" ? "borderline" : "optimal"})` : "var(--surface)",
            strokeWidth: 1.5,
          }} />
      ))}
    </svg>
  );
}
