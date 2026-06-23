"use client";

/**
 * StimChart — SVG follicle growth dot chart.
 *
 * Renders follicle measurements across clinic visits as clustered circles,
 * coloured by maturity bucket and series palette. Supports up to 4 series
 * (1 primary + 3 comparison cycles). UI enforces the max-3-comparison limit.
 */

import React, { useState, useRef, useEffect } from "react";
import type { StimDayRow, IvfCycle } from "@/lib/db";
import {
  buildAllSeries,
  clusterFollicles,
  colorForSize,
  getPalette,
  maturityBucket,
} from "@/lib/ivfChartUtils";
import type { ChartSeries } from "@/lib/ivfChartUtils";

// ── Layout constants (from design) ───────────────────────────────────────────

const CHART_HEIGHT = 500;
const PAD_RIGHT = 80;
const PAD_TOP = 40;
const PAD_BOTTOM = 70;
const TARGET_LINE_MM = 18;
const DOT_SPACING = 11; // px between dots in a cluster
const DOT_R = 5;
const SERIES_X_SPREAD = 30; // px offset between series on same day

const PAD_LEFT = 60;
const MIN_CHART_W = 720; // px — triggers horizontal scroll below this width

// ── Props ─────────────────────────────────────────────────────────────────────

interface StimChartProps {
  days: StimDayRow[];
  cycle: IvfCycle;
  comparisonSeries?: Array<{ days: StimDayRow[]; cycle: IvfCycle }>;
}

// ── Tooltip state ─────────────────────────────────────────────────────────────

interface TooltipState {
  x: number;
  y: number;
  label: string;
  count: number;
  size: number;
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function StimChart({ days, cycle, comparisonSeries = [] }: StimChartProps) {
  const [hiddenSeries, setHiddenSeries] = useState<Set<number>>(new Set());
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(MIN_CHART_W);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setContainerWidth(w);
    });
    ro.observe(el);
    const w = el.getBoundingClientRect().width;
    if (w > 0) setContainerWidth(w);
    return () => ro.disconnect();
  }, []);

  // Build all series data.
  const allInputs = [
    { days, label: cycle.name },
    ...comparisonSeries.map(s => ({ days: s.days, label: s.cycle.name })),
  ];
  const allSeries = buildAllSeries(allInputs);

  // Primary series empty state.
  const primaryHasData = allSeries[0]?.visits.some(v => v.follicles.length > 0) ?? false;
  if (!primaryHasData) {
    return (
      <div className="card" style={{ marginTop: "32px" }}>
        <div style={{ textAlign: "center", padding: "64px 28px" }}>
          <p style={{ fontSize: "28px", marginBottom: "8px" }}>📈</p>
          <p style={{ fontFamily: "var(--font-serif)", fontSize: "18px", marginBottom: "8px" }}>
            No follicle data yet
          </p>
          <p style={{ color: "var(--ink-3)", fontSize: "13px" }}>
            Add ultrasound visit data to see the follicle growth chart.
          </p>
        </div>
      </div>
    );
  }

  // Collect all cycle day numbers across all visible series.
  const allDayNums = Array.from(
    new Set(
      allSeries
        .filter(s => !hiddenSeries.has(s.paletteIndex))
        .flatMap(s => s.visits.map(v => v.cycleDay))
    )
  ).sort((a, b) => a - b);

  if (allDayNums.length === 0) {
    return null;
  }

  // Chart dimensions — fill the measured container width, evenly spacing day columns.
  const chartWidth = Math.max(containerWidth, MIN_CHART_W);
  const innerWidth = chartWidth - PAD_LEFT - PAD_RIGHT;
  const dayColW = innerWidth / allDayNums.length;
  const innerHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

  // Y-axis: collect all follicle sizes.
  const allSizes = allSeries
    .filter(s => !hiddenSeries.has(s.paletteIndex))
    .flatMap(s => s.visits.flatMap(v => v.follicles));
  const yMax = Math.max(TARGET_LINE_MM + 6, ...allSizes) + 2;

  function yPos(mm: number) {
    return PAD_TOP + innerHeight - (mm / yMax) * innerHeight;
  }

  function xPos(cycleDay: number, seriesIdx: number, totalVisible: number) {
    const dayIdx = allDayNums.indexOf(cycleDay);
    const colX = PAD_LEFT + (dayIdx + 0.5) * dayColW;
    const offset = (seriesIdx - (totalVisible - 1) / 2) * SERIES_X_SPREAD;
    return colX + offset;
  }

  // Y-axis grid steps (every 2mm).
  const ySteps: number[] = [];
  for (let mm = 0; mm <= yMax; mm += 2) ySteps.push(mm);

  const visibleSeries = allSeries.filter(s => !hiddenSeries.has(s.paletteIndex));
  const totalVisible = visibleSeries.length;

  function toggleSeries(idx: number) {
    setHiddenSeries(prev => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  return (
    <div className="card" style={{ marginTop: "32px" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "16px", flexWrap: "wrap" }}>
        <h3 style={{ fontFamily: "var(--font-serif)", fontSize: "18px", margin: 0 }}>
          Follicle Growth
        </h3>
        {/* Series toggle chips */}
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          {allSeries.map(s => {
            const palette = getPalette(s.paletteIndex);
            const hidden = hiddenSeries.has(s.paletteIndex);
            return (
              <button
                key={s.paletteIndex}
                onClick={() => toggleSeries(s.paletteIndex)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "4px 10px",
                  borderRadius: "16px",
                  border: `1.5px solid ${palette.accent}`,
                  background: hidden ? "transparent" : `${palette.accent}22`,
                  color: hidden ? "var(--ink-3)" : "var(--ink)",
                  fontSize: "12px",
                  cursor: "pointer",
                  opacity: hidden ? 0.5 : 1,
                  transition: "opacity 0.15s",
                }}
              >
                <span
                  style={{
                    width: "8px",
                    height: "8px",
                    borderRadius: "50%",
                    background: palette.accent,
                    display: "inline-block",
                    opacity: hidden ? 0.4 : 1,
                  }}
                />
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* SVG chart */}
      <div ref={containerRef} style={{ overflowX: "auto" }}>
        <svg
          ref={svgRef}
          width={chartWidth}
          height={CHART_HEIGHT}
          style={{ display: "block" }}
        >
          {/* Y-axis grid lines + labels */}
          {ySteps.map(mm => {
            const y = yPos(mm);
            return (
              <g key={mm}>
                <line
                  x1={PAD_LEFT}
                  x2={chartWidth - PAD_RIGHT}
                  y1={y}
                  y2={y}
                  stroke="var(--hair)"
                  strokeWidth={0.5}
                  strokeDasharray="2,4"
                />
                <text
                  x={PAD_LEFT - 6}
                  y={y + 4}
                  textAnchor="end"
                  fontSize={11}
                  fill="var(--ink-3)"
                >
                  {mm}
                </text>
              </g>
            );
          })}

          {/* 18mm reference line */}
          <line
            x1={PAD_LEFT}
            x2={chartWidth - PAD_RIGHT}
            y1={yPos(TARGET_LINE_MM)}
            y2={yPos(TARGET_LINE_MM)}
            stroke="var(--c-optimal)"
            strokeWidth={1.5}
            strokeDasharray="6,4"
            opacity={0.7}
          />
          <text
            x={chartWidth - PAD_RIGHT - 6}
            y={yPos(TARGET_LINE_MM) - 5}
            textAnchor="end"
            fontSize={11}
            fill="var(--c-optimal)"
          >
            18mm target
          </text>

          {/* X-axis: day column guidelines */}
          {allDayNums.map(day => {
            const colX = PAD_LEFT + (allDayNums.indexOf(day) + 0.5) * dayColW;
            return (
              <g key={day}>
                <line
                  x1={colX}
                  x2={colX}
                  y1={PAD_TOP}
                  y2={CHART_HEIGHT - PAD_BOTTOM}
                  stroke="var(--hair)"
                  strokeWidth={0.3}
                />
                <text
                  x={colX}
                  y={CHART_HEIGHT - PAD_BOTTOM + 18}
                  textAnchor="middle"
                  fontSize={12}
                  fill="var(--ink-2)"
                  fontWeight="500"
                >
                  D{day}
                </text>
                {/* Follicle count per series per day */}
                {visibleSeries.map((s, si) => {
                  const visit = s.visits.find(v => v.cycleDay === day);
                  if (!visit) return null;
                  const count = visit.follicles.length;
                  const sx = xPos(day, si, totalVisible);
                  return (
                    <text
                      key={si}
                      x={sx}
                      y={CHART_HEIGHT - PAD_BOTTOM + 34}
                      textAnchor="middle"
                      fontSize={10}
                      fill={getPalette(s.paletteIndex).accent}
                    >
                      {count}f
                    </text>
                  );
                })}
              </g>
            );
          })}

          {/* Trigger markers */}
          {visibleSeries.map((s, si) => {
            if (s.triggerDay === null) return null;
            const sx = xPos(s.triggerDay, si, totalVisible);
            const labelY = PAD_TOP - 10;
            return (
              <g key={`trigger-${si}`}>
                <text
                  x={sx}
                  y={labelY}
                  textAnchor="middle"
                  fontSize={10}
                  fill={getPalette(s.paletteIndex).accent}
                  fontWeight="600"
                >
                  ▼ TRIGGER
                </text>
              </g>
            );
          })}

          {/* Follicle dot clusters */}
          {visibleSeries.map((s, si) =>
            s.visits.map(visit => {
              const clusters = clusterFollicles(visit.follicles, visit.cycleDay);
              const sx = xPos(visit.cycleDay, si, totalVisible);

              return clusters.map(cluster => {
                const cy = yPos(cluster.size);
                const n = cluster.count;
                return Array.from({ length: n }).map((_, di) => {
                  const offsetIdx = di - (n - 1) / 2;
                  const dx = offsetIdx * DOT_SPACING;
                  const color = colorForSize(cluster.size, s.paletteIndex);
                  return (
                    <circle
                      key={`${si}-${visit.cycleDay}-${cluster.size}-${di}`}
                      cx={sx + dx}
                      cy={cy}
                      r={DOT_R}
                      fill={color}
                      stroke="white"
                      strokeWidth={0.5}
                      style={{ cursor: "pointer" }}
                      onMouseEnter={e => {
                        const svg = svgRef.current;
                        if (!svg) return;
                        const rect = svg.getBoundingClientRect();
                        setTooltip({
                          x: sx + dx,
                          y: cy,
                          label: s.label,
                          count: n,
                          size: cluster.size,
                        });
                      }}
                      onMouseLeave={() => setTooltip(null)}
                    />
                  );
                });
              });
            })
          )}

          {/* Tooltip */}
          {tooltip && (() => {
            const tw = 140;
            const th = 46;
            const tx = Math.min(tooltip.x + 10, chartWidth - tw - 10);
            const ty = Math.max(tooltip.y - th - 8, PAD_TOP);
            return (
              <g>
                <rect x={tx} y={ty} width={tw} height={th} rx={6} fill="#1a1a1a" opacity={0.9} />
                <text x={tx + 8} y={ty + 16} fontSize={11} fill="#ffffffcc">
                  {tooltip.label}
                </text>
                <text x={tx + 8} y={ty + 32} fontSize={12} fill="white" fontWeight="600">
                  {tooltip.count} × {tooltip.size}mm
                </text>
              </g>
            );
          })()}

          {/* Y-axis label */}
          <text
            x={14}
            y={PAD_TOP + innerHeight / 2}
            textAnchor="middle"
            fontSize={11}
            fill="var(--ink-3)"
            transform={`rotate(-90, 14, ${PAD_TOP + innerHeight / 2})`}
          >
            Follicle size (mm)
          </text>
        </svg>
      </div>

      {/* Maturity legend */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", marginTop: "16px" }}>
        {visibleSeries.map(s => {
          const palette = getPalette(s.paletteIndex);
          const buckets: Array<{ label: string; color: string }> = [
            { label: "< 10mm (small)", color: palette.small },
            { label: "10–13mm (growing)", color: palette.growing },
            { label: "14–17mm (approaching)", color: palette.approaching },
            { label: "≥ 18mm (mature)", color: palette.mature },
          ];
          return (
            <div key={s.paletteIndex} style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: "11px", color: "var(--ink-3)", marginRight: "4px" }}>
                {s.label}:
              </span>
              {buckets.map(b => (
                <span key={b.label} style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "11px", color: "var(--ink-2)" }}>
                  <span style={{ width: "10px", height: "10px", borderRadius: "50%", background: b.color, display: "inline-block" }} />
                  {b.label}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
