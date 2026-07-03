"use client";
import React from "react";
import Link from "next/link";
import Sparkline from "@/components/charts/Sparkline";
import MiniTrend from "@/components/charts/MiniTrend";
import type { Reading } from "@/components/charts/TrendChart";
import type { Category, LifeEvent, RefRange } from "@/lib/db";
import { formatBioValue } from "@/lib/formatResultValue";
import { OBSERVATION_KIND_LABEL, severityTone, type ObservationLogView } from "@/lib/observationTypes";

function toReadings(
  history: { value: number; report_date: string; status: string | null; cycle_phase: string | null; qualitative_result?: string | null }[],
  range: RefRange | null,
): Reading[] {
  return history
    // Exclude qualitative results (value=0 sentinel) — they have no numeric
    // value to plot. Also exclude non-finite values that can leak from old data
    // or SQLite type coercion (guards the sparkline from ever receiving NaN).
    .filter(r => !r.qualitative_result && isFinite(r.value))
    .map(r => ({
      value: r.value,
      date: r.report_date,
      status: (r.status as Reading["status"]) || "borderline",
      cyclePhase: r.cycle_phase,
      ranges: {
        ref:     [range?.ref_min ?? 0, range?.ref_max ?? Infinity] as [number, number],
        optimal: [range?.optimal_min ?? 0, range?.optimal_max ?? Infinity] as [number, number],
      },
    }));
}

interface Props {
  summary: { optimal: number; borderline: number; atrisk: number; total: number };
  outOfRange: { result: { biomarker_id: string; value: number; status: string | null; unit: string | null; report_date: string; value_operator?: string | null }; bio: { id: string; name: string; unit: string | null; description: string | null }; history: { value: number; report_date: string; status: string | null; cycle_phase: string | null; qualitative_result?: string | null }[] }[];
  heroData: { bio: { id: string; name: string; unit: string | null; category_id: string; description: string | null }; history: { value: number; report_date: string; status: string | null; cycle_phase: string | null }[]; latest: { value: number; status: string | null }; range: RefRange | null }[];
  lifeEvents: (LifeEvent & { children: LifeEvent[] })[];
  categories: Category[];
  timelineStart: string;
  timelineEnd: string;
  recentLogs: ObservationLogView[];
}

export default function DashboardClient({ summary, outOfRange, heroData, lifeEvents, timelineStart, timelineEnd, recentLogs }: Props) {
  const latestDate = heroData[0]?.history.at(-1)?.report_date;
  const hasData = summary.total > 0;

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Health, in one view.</h1>
          <p className="page-sub">
            {hasData
              ? `A record of ${summary.total} biomarkers. Cycle-aware ranges for hormones; life events for context.`
              : "Upload your first lab report to get started."}
          </p>
        </div>
        {latestDate && (
          <div className="page-meta">
            <div className="label">Latest panel</div>
            <div className="num">{new Date(latestDate).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</div>
          </div>
        )}
      </div>

      {!hasData && (
        <div className="empty-state" style={{ padding: "80px 20px" }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🧪</div>
          <div style={{ fontSize: 18, marginBottom: 8 }}>No data yet</div>
          <p style={{ maxWidth: 340, margin: "0 auto 24px", fontSize: 14 }}>Upload a lab report PDF or image to extract and store your biomarkers.</p>
          <Link href="/upload" className="pill-btn">Upload a report</Link>
        </div>
      )}

      {hasData && (
        <>
          <div className="dash-hero">
            {/* Summary stats */}
            <div className="card dash-stat-card">
              <div className="label">Latest standing</div>
              <div className="dash-stat-row">
                <div>
                  <div className="stat-num">{summary.optimal}<span className="unit">/ {summary.total}</span></div>
                  <div className="stat-label">Within optimal range</div>
                </div>
                <div className="divider-y" />
                <div>
                  <div className="stat-num" style={{ color: "var(--c-borderline)" }}>{summary.borderline}</div>
                  <div className="stat-label">Caution</div>
                </div>
                <div className="divider-y" />
                <div>
                  <div className="stat-num" style={{ color: "var(--c-atrisk)" }}>{summary.atrisk}</div>
                  <div className="stat-label">Alert</div>
                </div>
              </div>
            </div>

            {/* Alerts */}
            <div className="card">
              <div className="label" style={{ marginBottom: 14 }}>Needs attention</div>
              {outOfRange.length === 0
                ? <p style={{ color: "var(--ink-3)", fontSize: 14 }}>All markers within reference range.</p>
                : (
                  <div className="alert-list">
                    {outOfRange.map(({ result, bio, history }) => {
                      const readings = toReadings(history, null);
                      return (
                        <Link key={bio.id} href={`/biomarkers/${bio.id}`} style={{ display: "contents" }}>
                          <div className="alert-row">
                            <div>
                              <div className="alert-name" data-tip={bio.description || undefined}>{bio.name}</div>
                              <div style={{ color: "var(--ink-3)", fontSize: 11, marginTop: 2 }}>{bio.unit}</div>
                            </div>
                            <div className="alert-spark"><Sparkline readings={readings} width={80} height={24} /></div>
                            <div className="alert-val num">{result.value_operator && <span style={{ fontFamily: "var(--font-mono, monospace)", marginRight: 1 }}>{result.value_operator}</span>}{formatBioValue(result.value)}<span className="unit">{bio.unit && bio.unit.length < 8 ? " " + bio.unit : ""}</span></div>
                            <div className={`status-pill status-${result.status === "atrisk" ? "atrisk" : "borderline"}`}>
                              {result.status === "atrisk" ? "Alert" : "Caution"}
                            </div>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                )
              }
            </div>
          </div>

          {/* Timeline */}
          {lifeEvents.length > 0 && (
            <TimelineStrip events={lifeEvents} start={timelineStart} end={timelineEnd} />
          )}

          {/* Hero marker cards */}
          {heroData.length > 0 && (
            <div style={{ marginTop: 36 }}>
              <div className="cat-head">
                <h2>Trends to watch</h2>
                <div className="cat-meta">Key markers across heart, metabolism and immunity.</div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 16 }}>
                {heroData.map(({ bio, history, latest, range }) => {
                  const readings = toReadings(history, range);
                  const first = readings[0]?.value;
                  const delta = first ? ((latest.value - first) / first) * 100 : 0;
                  return (
                    <Link key={bio.id} href={`/biomarkers/${bio.id}`} style={{ display: "contents" }}>
                      <div className="card" style={{ padding: 0, cursor: "pointer" }}>
                        <div style={{ padding: "18px 22px 0", display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                          <div style={{ fontSize: 18, marginTop: 4 }} data-tip={bio.description || undefined}>{bio.name}</div>
                          <div className={`status-pill status-${latest.status || "borderline"}`}>
                            {latest.status === "atrisk" ? "Alert" : latest.status === "borderline" ? "Caution" : "Optimal"}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "baseline", gap: 12, padding: "14px 22px 6px" }}>
                          <div className="num" style={{ fontFamily: "var(--font-serif, serif)", fontSize: 44, lineHeight: 1 }}>{formatBioValue(latest.value)}</div>
                          <div style={{ color: "var(--ink-3)", fontSize: 13 }}>{bio.unit}</div>
                          <div style={{ marginLeft: "auto", fontSize: 12, color: delta < 0 ? "var(--c-optimal)" : "var(--ink-3)" }} className="num">
                            {delta > 0 ? "+" : ""}{delta.toFixed(0)}% vs. baseline
                          </div>
                        </div>
                        <div style={{ padding: "0 12px 12px" }}>
                          <MiniTrend readings={readings} />
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}

          {recentLogs.length > 0 && (
            <div style={{ marginTop: 36 }}>
              <div className="cat-head">
                <h2>Recent symptoms &amp; side effects</h2>
                <div className="cat-meta">Logged against your treatments and health chapters.</div>
              </div>
              <div className="card" style={{ padding: "8px 0" }}>
                {recentLogs.map(l => (
                  <div key={l.id} className="obs-item" style={{ padding: "8px 22px" }}>
                    <span className="obs-kind">{OBSERVATION_KIND_LABEL[l.kind]}</span>
                    <span className="obs-text">{l.text}</span>
                    {l.severity && <span className={`status-pill ${severityTone(l.severity)}`}>{l.severity}</span>}
                    <span className="obs-meta">{l.subject_label} · {new Date(l.logged_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ marginTop: 40, display: "flex", gap: 12 }}>
            <Link href="/insights" className="pill-btn ghost">View all insights →</Link>
            <Link href="/biomarkers" className="pill-btn ghost">All biomarkers →</Link>
          </div>
        </>
      )}
    </div>
  );
}

function TimelineStrip({ events, start, end }: { events: (LifeEvent & { children: LifeEvent[] })[]; start: string; end: string }) {
  const t0 = new Date(start).getTime();
  const t1 = new Date(end).getTime();
  const x = (s: string) => `${((new Date(s).getTime() - t0) / (t1 - t0)) * 100}%`;
  const w = (a: string, b: string) => `${((new Date(b).getTime() - new Date(a).getTime()) / (t1 - t0)) * 100}%`;

  const years: number[] = [];
  const startYear = new Date(start).getFullYear();
  const endYear   = new Date(end).getFullYear();
  for (let y = startYear; y <= endYear; y++) years.push(y);

  const topLevel = events.filter(e => !e.parent_id);

  return (
    <div className="card timeline">
      <div className="label">Timeline · {topLevel.length} events</div>
      <div className="timeline-track" style={{ marginTop: 60, marginBottom: 24 }}>
        {topLevel.map((e, i) => (
          <React.Fragment key={e.id}>
            <div
              className={`timeline-event event-${e.kind}`}
              style={{ left: x(e.start_date), width: w(e.start_date, e.end_date || end) }}
              title={e.label}
            />
            <div className="timeline-event-label" style={{ left: x(e.start_date), top: i % 2 === 0 ? -32 : -52 }}>
              {e.label}
            </div>
          </React.Fragment>
        ))}
        {years.map(y => (
          <div key={y} className="timeline-year-tick num"
            style={{ left: `${((new Date(y, 0, 1).getTime() - t0) / (t1 - t0)) * 100}%` }}>
            {y}
          </div>
        ))}
      </div>
      <div className="legend">
        {["fertility", "surgery", "medication", "supplement", "condition"].map(kind => {
          const hasKind = events.some(e => e.kind === kind);
          if (!hasKind) return null;
          return (
            <div key={kind} className="legend-item">
              <span className="legend-swatch" style={{ background: `var(--c-event-${kind})`, opacity: 0.7 }} />
              {kind.charAt(0).toUpperCase() + kind.slice(1)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
