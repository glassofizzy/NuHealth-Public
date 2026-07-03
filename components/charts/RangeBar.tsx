"use client";
import type { Reading } from "./TrendChart";

export default function RangeBar({ reading }: { reading: Reading }) {
  // ── Qualitative result: skip numeric scale entirely ──
  if (reading.qualitativeResult) {
    return (
      <div className="rangebar rangebar-qualitative">
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <span className={`rb-qual-badge status-${reading.status}`}>
            {reading.qualitativeResult}
          </span>
          <span style={{ color: "var(--ink-3)", fontSize: 13 }}>
            {reading.status === "optimal"
              ? "Expected result"
              : "Unexpected result — check with clinician"}
          </span>
        </div>
        <div className="rb-legend">
          {[
            { cls: "optimal",    label: "Optimal" },
            { cls: "borderline", label: "Borderline" },
            { cls: "atrisk",     label: "Out of range" },
            { cls: "highrisk",   label: "Critical" },
          ].map(({ cls, label }) => (
            <div key={label} className="rb-legend-item">
              <span className={`rb-legend-swatch ${cls}`} />
              {label}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const [rLo, rHi] = reading.ranges.ref;
  const [oLo, oHi] = reading.ranges.optimal;
  const v = reading.value;

  const refSpan = Math.max(0.001, rHi - rLo);
  // High-risk thresholds: 60% of ref span beyond each ref boundary
  const hrLo = rLo - refSpan * 0.6;
  const hrHi = rHi + refSpan * 0.6;

  const pad = refSpan * 0.15;
  // Clamp domain low to 0 — biomarker values are always non-negative, so there is
  // no reason to render a negative axis even when the high-risk extension overshoots.
  const dlo = Math.max(0, Math.min(hrLo - pad, v - pad));
  const dhi = Math.max(hrHi + pad, v + pad);
  const span = Math.max(0.001, dhi - dlo);

  const pct  = (val: number) => `${Math.max(0, Math.min(100, ((val - dlo) / span) * 100)).toFixed(2)}%`;
  const wPct = (a: number, b: number) => `${Math.max(0, ((Math.min(b, dhi) - Math.max(a, dlo)) / span) * 100).toFixed(2)}%`;
  const fmt  = (n: number) =>
    Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2);

  // Needle position clamped to 2–98% so bubble never clips
  const needlePct = Math.max(2, Math.min(98, ((v - dlo) / span) * 100));

  return (
    <div className="rangebar">
      {/* ── Coloured zone track ── */}
      <div className="rb-track">
        {/* High-risk low */}
        <div className="rb-zone rb-z-highrisk" style={{ left: pct(dlo), width: wPct(dlo, hrLo) }} />
        {/* Warning low */}
        <div className="rb-zone rb-z-warning"  style={{ left: pct(hrLo), width: wPct(hrLo, rLo) }} />
        {/* Borderline low */}
        {oLo > rLo && (
          <div className="rb-zone rb-z-amber" style={{ left: pct(rLo), width: wPct(rLo, oLo) }} />
        )}
        {/* Optimal */}
        <div className="rb-zone rb-z-green" style={{ left: pct(oLo), width: wPct(oLo, oHi) }} />
        {/* Borderline high */}
        {rHi > oHi && (
          <div className="rb-zone rb-z-amber" style={{ left: pct(oHi), width: wPct(oHi, rHi) }} />
        )}
        {/* Warning high */}
        <div className="rb-zone rb-z-warning"  style={{ left: pct(rHi), width: wPct(rHi, hrHi) }} />
        {/* High-risk high */}
        <div className="rb-zone rb-z-highrisk" style={{ left: pct(hrHi), width: wPct(hrHi, dhi) }} />

        {/* Tick marks at zone boundaries */}
        <div className="rb-tick rb-tick-ref" style={{ left: pct(rLo) }} />
        <div className="rb-tick rb-tick-opt" style={{ left: pct(oLo) }} />
        <div className="rb-tick rb-tick-opt" style={{ left: pct(oHi) }} />
        <div className="rb-tick rb-tick-ref" style={{ left: pct(rHi) }} />

        {/* Needle */}
        <div className={`rb-needle status-${reading.status}`} style={{ left: `${needlePct}%` }}>
          <div className="rb-needle-val">{reading.valueOperator ? `${reading.valueOperator}${fmt(v)}` : fmt(v)}</div>
        </div>
      </div>

      {/* ── Scale labels ── */}
      <div className="rb-scale">
        <span className="edge-left">{fmt(dlo)}</span>
        {rLo > dlo + span * 0.08 && (
          <span style={{ left: pct(rLo) }}>{fmt(rLo)}</span>
        )}
        {oLo > rLo + span * 0.06 && (
          <span className="opt" style={{ left: pct(oLo) }}>{fmt(oLo)}</span>
        )}
        {oHi > oLo + span * 0.06 && (
          <span className="opt" style={{ left: pct(oHi) }}>{fmt(oHi)}</span>
        )}
        {rHi > oHi + span * 0.06 && rHi < dhi - span * 0.08 && (
          <span style={{ left: pct(rHi) }}>{fmt(rHi)}</span>
        )}
        <span className="edge-right">{fmt(dhi)}</span>
      </div>

      {/* ── Legend ── */}
      <div className="rb-legend">
        {[
          { cls: "optimal",   label: "Optimal" },
          { cls: "borderline", label: "Borderline" },
          { cls: "atrisk",    label: "Out of range" },
          { cls: "highrisk",  label: "Critical" },
        ].map(({ cls, label }) => (
          <div key={label} className="rb-legend-item">
            <span className={`rb-legend-swatch ${cls}`} />
            {label}
          </div>
        ))}
      </div>
    </div>
  );
}
