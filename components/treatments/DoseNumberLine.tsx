"use client";
import { computeDoseAxis, type DoseUnit } from "./doseParse";

// Measured dose number line from the tonal handoff: padded axis, green
// safe-range pill on the line, green RDA tick, red upper-limit marker, and a
// thin ink "your dose" stem (red when over the limit).
//
// All values arrive pre-converted to `unit`. Degrades per the plan:
// no RDA → the reviewed guideline band anchors the axis (RDA tick omitted);
// no upper limit → the band (and the dose, if it sits beyond it) anchors the
// axis and the red limit marker is omitted;
// no parseable user dose → band + limit render without the stem;
// neither an anchor nor a band/limit → nothing renders (parent shows stats only).
export function DoseNumberLine({ rda, band, upper, userDose, unit, bandTip }: {
  rda: number | null;
  band: { min: number; max: number } | null;
  upper: number | null;
  userDose: number | null;
  unit: DoseUnit;
  /** Hover tooltip on the green band pill — why this guideline was selected. */
  bandTip?: string | null;
}) {
  const lo = rda ?? band?.min ?? null;
  if (lo == null || (upper == null && band == null)) return null;

  const pts = [rda, band?.min, band?.max, upper, userDose].filter((v): v is number => v != null);
  const { axisMin, axisMax } = computeDoseAxis(pts);
  const pctOf = (x: number) => Math.max(0, Math.min(100, ((x - axisMin) / (axisMax - axisMin)) * 100));

  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const over = upper != null && userDose != null && userDose > upper;

  return (
    <div className="txn-nl">
      {userDose != null && (
        <div className={`txn-nl-you${over ? " zone-over" : ""}`} style={{ left: `${pctOf(userDose)}%` }}>
          <span className="txn-nl-you-lbl">your dose · {fmt(userDose)} {unit}</span>
          <span className="txn-nl-you-dot" />
        </div>
      )}
      <div className="txn-nl-axis">
        {band && (
          <div
            className="txn-nl-hl"
            data-tip={bandTip || undefined}
            style={{ left: `${pctOf(band.min)}%`, width: `${Math.max(pctOf(band.max) - pctOf(band.min), 0.6)}%` }}
          />
        )}
        {upper != null && <div className="txn-nl-limit" style={{ left: `${pctOf(upper)}%` }} />}
        {rda != null ? (
          <>
            <span className="txn-nl-tick" style={{ left: `${pctOf(rda)}%` }} />
            <span className="txn-nl-tickv" style={{ left: `${pctOf(rda)}%` }}>{fmt(rda)} · RDA</span>
          </>
        ) : band && (
          <>
            <span className="txn-nl-tick" style={{ left: `${pctOf(band.min)}%` }} />
            <span className="txn-nl-tickv" style={{ left: `${pctOf(band.min)}%` }}>{fmt(band.min)}</span>
          </>
        )}
        {band && band.max !== band.min && (
          <>
            <span className="txn-nl-tick" style={{ left: `${pctOf(band.max)}%` }} />
            <span className="txn-nl-tickv" style={{ left: `${pctOf(band.max)}%` }}>{fmt(band.max)}</span>
          </>
        )}
        {upper != null && <span className="txn-nl-tickv hi" style={{ left: `${pctOf(upper)}%` }}>{fmt(upper)} · limit</span>}
      </div>
    </div>
  );
}
