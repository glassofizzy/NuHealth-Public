"use client";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import type { BiomarkerTrackView } from "@/lib/healthChapterTypes";

const RANK = { atrisk: 0, borderline: 1, optimal: 2 };
const STATUS_LABEL = { atrisk: "High risk", borderline: "Caution", optimal: "Optimal" };

function fmtShortMonth(d: string): string {
  return new Date(d).toLocaleDateString("en-SG", { month: "short", year: "2-digit" });
}

function fmtTooltipDate(d: string): string {
  const dt = new Date(d);
  return `${dt.toLocaleDateString("en-SG", { month: "short", day: "numeric" })}, '${String(dt.getFullYear()).slice(2)}`;
}

function fmtValue(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function verdict(data: BiomarkerTrackView): { label: string; cls: "good" | "flat" | "bad" } {
  if (isSingleReading(data)) return { label: "Single reading", cls: "flat" };
  if (data.pending) return { label: "Awaiting re-test", cls: "flat" };
  const base = RANK[data.baseline.status];
  const now = RANK[data.now.status];
  if (now > base) return { label: now === 2 ? "Moved into optimal" : "Improving", cls: "good" };
  if (now < base) return { label: data.now.status === "atrisk" ? "Slipped out of range" : "Slipping", cls: "bad" };
  if (data.now.status === "optimal") return { label: "Holding optimal", cls: "good" };
  if (data.now.status === "borderline") return { label: "Stable · borderline", cls: "flat" };
  return { label: "Stable · out of range", cls: "bad" };
}

function isSingleReading(data: BiomarkerTrackView): boolean {
  return data.reading_count < 2 || (data.baseline.date === data.now.date && data.baseline.value === data.now.value);
}

export function BiomarkerTrack({ data }: { data: BiomarkerTrackView }) {
  const v = verdict(data);
  const single = isSingleReading(data);
  const t0 = new Date(data.baseline.date).getTime();
  const t1 = new Date(data.now.date).getTime();
  const span = t1 - t0 || 1;

  if (single) {
    return (
      <div className="bmk-card bmk-single">
        <div className="bmk-head">
          <span className="bmk-name">{data.name}</span>
          <span className={`bmk-verdict v-${v.cls}`}>{v.label}</span>
        </div>
        <div className="bmk-single-body">
          <div className="bmk-end">
            <div className={`bmk-val status-ink-${data.now.status}`}>{fmtValue(data.now.value)}</div>
            <div className={`bmk-stat status-ink-${data.now.status}`}>{STATUS_LABEL[data.now.status]}</div>
            <div className="bmk-cap">Latest · {fmtShortMonth(data.now.date)}{data.unit ? ` · ${data.unit}` : ""}</div>
          </div>
          <div className="bmk-single-note">
            Add a follow-up result to show baseline-to-now movement and place treatment markers on a timeline.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bmk-card">
      <div className="bmk-head">
        <span className="bmk-name">{data.name}</span>
        <span className={`bmk-verdict v-${v.cls}`}>{v.label}</span>
      </div>
      <div className="bmk-body">
        <div className="bmk-end">
          <div className={`bmk-val status-ink-${data.baseline.status}`}>{fmtValue(data.baseline.value)}</div>
          <div className={`bmk-stat status-ink-${data.baseline.status}`}>{STATUS_LABEL[data.baseline.status]}</div>
          <div className="bmk-cap">Baseline · {fmtShortMonth(data.baseline.date)}</div>
        </div>
        <div className="bmk-mid">
          <div className="bmk-track">
            <div className="bmk-line" />
            <svg className="bmk-arrow" viewBox="0 0 9 11" aria-hidden="true"><path d="M0 0 L9 5.5 L0 11" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
            {data.markers.map((mk, i) => {
              const pct = Math.max(4, Math.min(94, ((new Date(mk.date).getTime() - t0) / span) * 100));
              return (
                <button key={`${mk.label}-${mk.date}-${i}`} className="bmk-mark" style={{ left: `${pct}%` }} type="button" onClick={(e) => e.stopPropagation()}>
                  <span className="bmk-mark-ico"><TreatmentIcon type={mk.type} size={15} /></span>
                  <span className="bmk-tip">
                    <span className="bmk-tip-name">{mk.label}{mk.dose ? ` ${mk.dose}` : ""}</span>
                    <span className="bmk-tip-date">Started {fmtTooltipDate(mk.date)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="bmk-end bmk-end-now">
          <div className={`bmk-val status-ink-${data.pending ? "pending" : data.now.status}`}>{data.pending ? "-" : fmtValue(data.now.value)}</div>
          {!data.pending && <div className={`bmk-stat status-ink-${data.now.status}`}>{STATUS_LABEL[data.now.status]}</div>}
          <div className="bmk-cap">{data.pending ? `Re-test due · ${data.unit ?? ""}` : `Now · ${data.unit ?? ""}`}</div>
        </div>
      </div>
    </div>
  );
}
