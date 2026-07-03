"use client";
import type { Reading } from "./TrendChart";

interface Props {
  readings: Reading[];
  width?: number;
  height?: number;
}

export default function Sparkline({ readings, width = 96, height = 28 }: Props) {
  // Filter to finite numeric values only. Qualitative results (qualitativeResult set)
  // and any data corruption (text stored as number, DB null coerced to NaN) are
  // excluded so Math.min/max never receives NaN and cy never renders as "NaN".
  const valid = readings.filter(r => isFinite(r.value) && !r.qualitativeResult);
  if (!valid.length) return null;
  const ys = valid.map(r => r.value);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.15;
  lo -= pad; hi += pad;
  const stepX = width / Math.max(1, valid.length - 1);
  const y = (v: number) => height - ((v - lo) / (hi - lo)) * height;
  const path = "M " + valid.map((r, i) => `${i * stepX} ${y(r.value)}`).join(" L ");
  const last = valid[valid.length - 1];
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" width={width} height={height}>
      <path d={path} className="spark-line" />
      <circle cx={(valid.length - 1) * stepX} cy={y(last.value)} r="2.4" className={`spark-end status-${last.status}`} />
    </svg>
  );
}
