"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import TrendChart from "@/components/charts/TrendChart";
import RangeBar from "@/components/charts/RangeBar";
import InsightsPanel from "@/components/InsightsPanel";
import { FreshnessPill } from "@/components/FreshnessBadge";
import type { Reading } from "@/components/charts/TrendChart";
import type { Biomarker, Category, LifeEvent, RefRange, ScanFinding } from "@/lib/db";
import { formatResultValue, formatBioValue } from "@/lib/formatResultValue";
import { computeFreshness, isVolatilityClass } from "@/lib/freshness";

const PRESETS = ["3M", "6M", "1Y", "2Y", "All"] as const;
type Preset = typeof PRESETS[number];

function presetRange(preset: Preset, today: string): { start: string; end: string } {
  const end = today;
  const d = new Date(today);
  if (preset === "3M") d.setMonth(d.getMonth() - 3);
  else if (preset === "6M") d.setMonth(d.getMonth() - 6);
  else if (preset === "1Y") d.setFullYear(d.getFullYear() - 1);
  else if (preset === "2Y") d.setFullYear(d.getFullYear() - 2);
  else { d.setFullYear(d.getFullYear() - 10); }
  return { start: d.toISOString().slice(0, 10), end };
}

function fmtDate(s: string) {
  return new Date(s).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

interface RelatedMarker {
  id: string;
  name: string;
  unit: string | null;
  direction: "positive" | "negative";
  note: string;
  latestValue: number | null;
  latestStatus: string | null;
  latestValueOperator?: string | null;
}

interface RelatedVaccine {
  vaccineId: string;
  vaccineName: string;
  role: "immunity" | "active" | "exposure" | "screening";
  note: string | null;
  lastDoseDate: string | null;
  doseAfterResult: boolean;
}

interface Props {
  bio: Biomarker;
  category: Category | null;
  history: Reading[];
  latest: Reading | null;
  latestRange: RefRange | null;
  lifeEvents: (LifeEvent & { children: LifeEvent[] })[];
  related: RelatedMarker[];
  panels: { id: string; name: string }[];
  allRanges: RefRange[];
  latestReportId?: string | null;
  relatedVaccines?: RelatedVaccine[];
}

export default function TrendDetailClient({ bio, category, history, latest, latestRange, lifeEvents, related, panels, allRanges, latestReportId, relatedVaccines = [] }: Props) {
  const [preset, setPreset] = useState<Preset>("2Y");

  const today      = new Date().toISOString().slice(0, 10);
  const dateRange  = presetRange(preset, today);

  const relevantEvents = lifeEvents.filter(e => {
    const eEnd = e.end_date || today;
    return eEnd >= dateRange.start && e.start_date <= dateRange.end;
  });

  return (
    <div className="view">
      {/* Breadcrumb */}
      <div style={{ fontSize: 13, color: "var(--ink-3)", marginBottom: 20 }}>
        <Link href="/biomarkers" style={{ color: "var(--ink-3)" }}>Biomarkers</Link>
        <span style={{ margin: "0 8px" }}>›</span>
        {category?.name}
        <span style={{ margin: "0 8px" }}>›</span>
        {bio.name}
      </div>

      {/* Header */}
      <div className="trend-header" style={{ marginBottom: 24 }}>
        <div>
          {category && <div className="label">{category.name}</div>}
          <h1 className="display" style={{ fontSize: 44, margin: "4px 0 0" }}>{bio.name}</h1>
          <div className="sub" style={{ marginTop: 6 }}>
            {bio.unit}
            {bio.phase_dependent ? " · Reference range varies with cycle phase" : ""}
            {bio.description && (
              <span style={{ marginLeft: 12, color: "var(--ink-3)", fontSize: 12 }}> — {bio.description}</span>
            )}
          </div>
        </div>
        {latest && (
          <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
            <div className="num" style={{ fontFamily: "var(--font-serif, serif)", fontSize: 56, lineHeight: 1 }}>
              {latest.qualitativeResult
                ? latest.qualitativeResult
                : (
                  <>
                    {latest.valueOperator && (
                      <span style={{ fontSize: 36, fontFamily: "var(--font-mono, monospace)", marginRight: 2 }}>{latest.valueOperator}</span>
                    )}
                    {formatBioValue(latest.value)}
                  </>
                )
              }
            </div>
            {!latest.qualitativeResult && (
              <div style={{ color: "var(--ink-3)", fontSize: 14 }}>{bio.unit}</div>
            )}
            <span className={`status-pill status-${latest.status}`} style={{ marginLeft: 4 }}>
              {latest.status === "atrisk" ? "Alert" : latest.status === "borderline" ? "Caution" : "Optimal"}
            </span>
            {(() => {
              const cls = isVolatilityClass(bio.volatility_class) ? bio.volatility_class : null;
              const score = computeFreshness(cls, latest.date, today);
              if (score === "current" && cls !== "stable_genetic") return null;
              return <FreshnessPill score={score} asOfDate={latest.date} />;
            })()}
          </div>
        )}
      </div>

      {/* Range bar / qualitative result card */}
      {latest && latestRange && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="label" style={{ marginBottom: 10 }}>
            {latest.qualitativeResult ? "Result" : "Where you sit"}
            {!latest.qualitativeResult && latest.cyclePhase && bio.phase_dependent === 1 && (
              <span className="phase-tag" style={{ marginLeft: 10 }}>{latest.cyclePhase}</span>
            )}
          </div>
          <RangeBar reading={latest} />
          {/* Only show numeric ref range footer for numeric readings */}
          {!latest.qualitativeResult && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--ink-3)", marginTop: 6 }}>
              <span>Ref · {latestRange.ref_min ?? "—"}–{latestRange.ref_max ?? "—"} {bio.unit}</span>
              <span>Optimal · {latestRange.optimal_min ?? "—"}–{latestRange.optimal_max ?? "—"} {bio.unit}</span>
            </div>
          )}
        </div>
      )}

      {/* Phase-specific reference ranges table */}
      {bio.phase_dependent === 1 && allRanges.length > 0 && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="label" style={{ marginBottom: 12 }}>Reference ranges by phase</div>
          <table className="phase-range-table">
            <thead>
              <tr>
                <th>Phase</th>
                <th>Reference range</th>
                <th>Optimal range</th>
              </tr>
            </thead>
            <tbody>
              {allRanges.map(r => (
                <tr key={r.id} className={latest?.cyclePhase === r.cycle_phase ? "phase-row-active" : ""}>
                  <td>{r.cycle_phase}</td>
                  <td className="num">
                    {r.ref_min ?? "—"} – {r.ref_max ?? "—"}
                    <span style={{ color: "var(--ink-3)", fontSize: 11, marginLeft: 4 }}>{bio.unit}</span>
                  </td>
                  <td className="num">
                    {r.optimal_min ?? "—"} – {r.optimal_max ?? "—"}
                    <span style={{ color: "var(--ink-3)", fontSize: 11, marginLeft: 4 }}>{bio.unit}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Date range controls */}
      <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
        <div className="label">Date range</div>
        <div className="range-chips">
          {PRESETS.map(p => (
            <button key={p} className={`range-chip ${preset === p ? "active" : ""}`} onClick={() => setPreset(p)}>{p}</button>
          ))}
        </div>
      </div>

      {history.length === 0
        ? <div className="empty-state">No results recorded yet. <Link href="/upload" style={{ color: "var(--accent)" }}>Upload a report</Link> to start tracking.</div>
        : (
          <>
            <div className="card" style={{ padding: "20px 16px", marginBottom: 20 }}>
              <TrendChart
                readings={history}
                unit={bio.unit || ""}
                phaseDependent={!!bio.phase_dependent}
                dateRange={dateRange}
                lifeEvents={relevantEvents}
              />
              <div className="legend" style={{ marginTop: 12, paddingLeft: 16 }}>
                {[
                  { bg: "var(--c-optimal-band)",   label: "Optimal" },
                  { bg: "var(--c-borderline-band)", label: "Caution" },
                  { bg: "var(--c-atrisk-band)",     label: "Alert" },
                  { bg: "var(--c-highrisk-band)",   label: "Critical" },
                ].map(({ bg, label }) => (
                  <div key={label} className="legend-item">
                    <span className="legend-swatch" style={{ background: bg }} />{label}
                  </div>
                ))}
                {relevantEvents.map(e => (
                  <div key={e.id} className="legend-item">
                    <span className="legend-swatch" style={{ background: `var(--c-event-${e.kind})` }} />
                    {e.label}
                  </div>
                ))}
              </div>
            </div>

            {/* Active life events in this window */}
            {relevantEvents.length > 0 && (
              <div className="card" style={{ marginBottom: 20 }}>
                <div className="label" style={{ marginBottom: 12 }}>Life events in this window</div>
                {relevantEvents.map(e => (
                  <div key={e.id} style={{ marginBottom: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: `var(--c-event-${e.kind})`, display: "inline-block", flexShrink: 0 }} />
                      <strong style={{ fontSize: 14 }}>{e.label}</strong>
                      <span style={{ fontSize: 12, color: "var(--ink-3)" }}>{fmtDate(e.start_date)}{e.end_date ? ` – ${fmtDate(e.end_date)}` : " (ongoing)"}</span>
                    </div>
                    {e.children.length > 0 && (
                      <div style={{ paddingLeft: 16, marginTop: 6, display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {e.children.map(c => (
                          <span key={c.id} style={{ fontSize: 11, padding: "2px 8px", borderRadius: 999, background: "var(--bg-2)", border: "1px solid var(--hair)", color: "var(--ink-2)" }}>
                            {c.label}{c.dose ? ` · ${c.dose}` : ""}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Claude context — flags relevant to this biomarker */}
            {latestReportId && (
              <div style={{ marginTop: 20 }}>
                <InsightsPanel reportId={latestReportId} biomarkerId={bio.id} />
              </div>
            )}

            {/* History table */}
            <HistoryTable history={history} bio={bio} />

            {/* Per-fibroid detail panel */}
            {bio.id === "fibroid_largest" && <FibroidDetailPanel />}

            {/* Related markers */}
            {(related.length > 0 || panels.length > 0) && (
              <div className="card" style={{ marginTop: 20 }}>
                <div className="label" style={{ marginBottom: 12 }}>Related markers</div>

                {/* Panel membership chips */}
                {panels.length > 0 && (
                  <div style={{ marginBottom: 14, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                    <span style={{ fontSize: 11, color: "var(--ink-3)", marginRight: 4 }}>Part of:</span>
                    {panels.map(p => (
                      <span key={p.id} className="panel-tag">{p.name}</span>
                    ))}
                  </div>
                )}

                {/* Correlation rows */}
                {related.length > 0 && (
                  <div>
                    {related.map(r => (
                      <div key={r.id} className="related-row">
                        <Link href={`/biomarkers/${r.id}`} className="related-name">{r.name}</Link>
                        <span className={`related-dir related-dir-${r.direction}`} title={r.direction === "positive" ? "Move together" : "Move inversely"}>
                          {r.direction === "positive" ? "↑↑" : "↑↓"}
                        </span>
                        <span className="related-note">{r.note}</span>
                        {r.latestValue !== null ? (
                          <span className="related-value">
                            <span className="num">
                              {r.latestValueOperator && <span style={{ fontFamily: "var(--font-mono, monospace)", marginRight: 1 }}>{r.latestValueOperator}</span>}{formatBioValue(r.latestValue)}
                            </span>
                            {r.unit && <span style={{ color: "var(--ink-3)", fontSize: 11, marginLeft: 3 }}>{r.unit}</span>}
                            {r.latestStatus && (
                              <span className={`status-pill status-${r.latestStatus}`} style={{ marginLeft: 6, fontSize: 10, padding: "1px 6px" }}>
                                {r.latestStatus === "atrisk" ? "Alert" : r.latestStatus === "borderline" ? "Caution" : "Optimal"}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="related-value" style={{ color: "var(--ink-4)" }}>No data</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Related vaccines */}
            {relatedVaccines.length > 0 && (
              <div className="card" style={{ marginTop: 20 }}>
                <div className="label" style={{ marginBottom: 12 }}>Related vaccines</div>
                {relatedVaccines.map(v => (
                  <div key={v.vaccineId}>
                    {/* Post-vaccination banner */}
                    {v.doseAfterResult && (
                      <div className="vax-banner encourage" style={{ marginBottom: 10 }}>
                        <div className="vax-banner-mark">→</div>
                        <div className="vax-banner-body">
                          <div className="vax-banner-head">
                            <span className="vax-banner-title">Immunization recorded after this result</span>
                          </div>
                          <p className="vax-banner-msg">
                            {v.vaccineName} dose on {new Date(v.lastDoseDate!).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" })}. Antibody levels at time of testing may not reflect current immunity.
                          </p>
                        </div>
                      </div>
                    )}
                    {/* Low / equivocal immunity soft-flag — only for immunity markers with no
                        later dose (a post-dose result is stale and handled by the banner above). */}
                    {v.role === "immunity" && !v.doseAfterResult && (latest?.status === "borderline" || latest?.status === "atrisk") && (
                      <div className="vax-banner caution" style={{ marginBottom: 10 }}>
                        <div className="vax-banner-mark">!</div>
                        <div className="vax-banner-body">
                          <div className="vax-banner-head">
                            <span className="vax-banner-title">
                              {latest.status === "borderline" ? "Immunity uncertain" : "Possible low immunity"}
                            </span>
                          </div>
                          <p className="vax-banner-msg">
                            This {latest.status === "borderline" ? "equivocal" : "below-range"} result may indicate {latest.status === "borderline" ? "uncertain" : "insufficient"} immunity — review your {v.vaccineName} status.
                          </p>
                        </div>
                      </div>
                    )}
                    <div className="related-row related-row-vax">
                      <Link href={`/treatments/${v.vaccineId}`} className="related-name">{v.vaccineName}</Link>
                      <span className={`vax-bio-role role-${v.role}`} style={{ fontSize: 11 }}>{v.role}</span>
                      {v.note && <span className="related-note">{v.note}</span>}
                      {v.lastDoseDate && (
                        <span className="related-value" style={{ color: "var(--ink-3)" }}>
                          Last dose {new Date(v.lastDoseDate).toLocaleDateString("en-SG", { year: "numeric", month: "short" })}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )
      }
    </div>
  );
}

// ── Per-fibroid detail panel (shown on fibroid_largest trend page) ────────────

const SUBTYPES = ["Intramural", "Submucosal", "Subserosal", "Pedunculated", "Other"];

function FibroidDetailPanel() {
  const [findings, setFindings] = useState<ScanFinding[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<Partial<ScanFinding>>({});

  useEffect(() => {
    fetch("/api/scan-findings?type=fibroid")
      .then(r => r.json())
      .then(d => setFindings(d.findings ?? []));
  }, []);

  function fmtScanDate(d: string) {
    return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  // Group by scan_date descending
  const byDate = findings.reduce<Record<string, ScanFinding[]>>((acc, f) => {
    (acc[f.scan_date] = acc[f.scan_date] ?? []).push(f);
    return acc;
  }, {});
  const dates = Object.keys(byDate).sort().reverse();

  async function handleSave() {
    if (!form.scan_date) return;
    const url  = editId ? `/api/scan-findings/${editId}` : "/api/scan-findings";
    const method = editId ? "PATCH" : "POST";
    const res  = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
    const data = await res.json();
    if (editId) {
      setFindings(prev => prev.map(f => f.id === editId ? data.finding : f));
    } else {
      setFindings(prev => [...prev, data.finding]);
    }
    setShowForm(false);
    setEditId(null);
    setForm({});
  }

  function handleEdit(f: ScanFinding) {
    setEditId(f.id);
    setForm(f);
    setShowForm(true);
  }

  async function handleDelete(id: string) {
    await fetch(`/api/scan-findings/${id}`, { method: "DELETE" });
    setFindings(prev => prev.filter(f => f.id !== id));
  }

  function handleNew() {
    setEditId(null);
    setForm({ finding_type: "fibroid", finding_num: 1 });
    setShowForm(true);
  }

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "6px 8px", fontSize: 13, border: "1px solid var(--hair)",
    borderRadius: 6, background: "var(--surface)", color: "var(--ink)",
  };

  return (
    <div className="card" style={{ marginTop: 20 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <div className="label">Fibroid scan details</div>
        <button
          onClick={handleNew}
          style={{ fontSize: 12, padding: "4px 12px", borderRadius: 6, border: "1px solid var(--hair)",
                   background: "var(--surface)", cursor: "pointer", color: "var(--ink-2)" }}
        >
          + Add
        </button>
      </div>

      {showForm && (
        <div style={{ background: "var(--bg)", border: "1px solid var(--hair)", borderRadius: 8, padding: 16, marginBottom: 20 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Scan date *
              <input type="date" style={inputStyle}
                value={form.scan_date ?? ""}
                onChange={e => setForm(p => ({ ...p, scan_date: e.target.value }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Fibroid #
              <input type="number" min={1} style={inputStyle}
                value={form.finding_num ?? 1}
                onChange={e => setForm(p => ({ ...p, finding_num: parseInt(e.target.value) || 1 }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Dim X (mm)
              <input type="number" step="0.1" style={inputStyle}
                value={form.dim_x ?? ""}
                onChange={e => setForm(p => ({ ...p, dim_x: parseFloat(e.target.value) || null }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Dim Y (mm)
              <input type="number" step="0.1" style={inputStyle}
                value={form.dim_y ?? ""}
                onChange={e => setForm(p => ({ ...p, dim_y: parseFloat(e.target.value) || null }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Dim Z (mm)
              <input type="number" step="0.1" style={inputStyle}
                value={form.dim_z ?? ""}
                onChange={e => setForm(p => ({ ...p, dim_z: parseFloat(e.target.value) || null }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Mean diameter (mm)
              <input type="number" step="0.1" style={inputStyle}
                value={form.mean_mm ?? ""}
                onChange={e => setForm(p => ({ ...p, mean_mm: parseFloat(e.target.value) || null }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Volume (cm³)
              <input type="number" step="0.001" style={inputStyle}
                value={form.volume_cm3 ?? ""}
                onChange={e => setForm(p => ({ ...p, volume_cm3: parseFloat(e.target.value) || null }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Type
              <select style={inputStyle}
                value={form.subtype ?? ""}
                onChange={e => setForm(p => ({ ...p, subtype: e.target.value || null }))}>
                <option value="">—</option>
                {SUBTYPES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Location
              <input type="text" style={inputStyle} placeholder="e.g. Left lateral wall, anterior"
                value={form.location ?? ""}
                onChange={e => setForm(p => ({ ...p, location: e.target.value || null }))} />
            </label>
            <label style={{ fontSize: 12, color: "var(--ink-2)" }}>
              FIGO class
              <input type="text" style={inputStyle} placeholder="e.g. Type 2"
                value={form.figo_class ?? ""}
                onChange={e => setForm(p => ({ ...p, figo_class: e.target.value || null }))} />
            </label>
          </div>
          <label style={{ fontSize: 12, color: "var(--ink-2)", display: "block", marginBottom: 10 }}>
            Cavity involvement
            <input type="text" style={inputStyle} placeholder="e.g. slightly impinging, >50% intramural"
              value={form.cavity_impact ?? ""}
              onChange={e => setForm(p => ({ ...p, cavity_impact: e.target.value || null }))} />
          </label>
          <label style={{ fontSize: 12, color: "var(--ink-2)", display: "block", marginBottom: 12 }}>
            Notes
            <textarea rows={2} style={{ ...inputStyle, resize: "vertical" }}
              value={form.notes ?? ""}
              onChange={e => setForm(p => ({ ...p, notes: e.target.value || null }))} />
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={handleSave}
              style={{ fontSize: 12, padding: "5px 14px", borderRadius: 6, border: "none",
                       background: "var(--ink)", color: "var(--bg)", cursor: "pointer" }}>
              {editId ? "Update" : "Save"}
            </button>
            <button onClick={() => { setShowForm(false); setEditId(null); setForm({}); }}
              style={{ fontSize: 12, padding: "5px 14px", borderRadius: 6,
                       border: "1px solid var(--hair)", background: "transparent", cursor: "pointer", color: "var(--ink-2)" }}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {dates.length === 0 && !showForm && (
        <div style={{ color: "var(--ink-3)", fontSize: 13, textAlign: "center", padding: "20px 0" }}>
          No fibroid detail recorded yet. Click + Add to log dimensions, location, and type for each lesion.
        </div>
      )}

      {dates.map(date => (
        <div key={date} style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-2)", marginBottom: 8, paddingBottom: 4, borderBottom: "1px solid var(--hair)" }}>
            {fmtScanDate(date)}
          </div>
          {byDate[date].sort((a, b) => a.finding_num - b.finding_num).map(f => (
            <div key={f.id} style={{ display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 10, fontSize: 13 }}>
              <div style={{ minWidth: 20, color: "var(--ink-3)", fontWeight: 600 }}>#{f.finding_num}</div>
              <div style={{ flex: 1 }}>
                {(f.dim_x || f.dim_y || f.mean_mm) && (
                  <div className="num" style={{ fontSize: 14, marginBottom: 2 }}>
                    {f.dim_x && f.dim_y ? `${f.dim_x} × ${f.dim_y}${f.dim_z ? ` × ${f.dim_z}` : ""} mm` : ""}
                    {f.mean_mm && <span style={{ marginLeft: f.dim_x ? 8 : 0, color: "var(--ink-2)" }}>Mean {f.mean_mm} mm</span>}
                    {f.volume_cm3 && <span style={{ marginLeft: 8, color: "var(--ink-3)" }}>· {f.volume_cm3} cm³</span>}
                  </div>
                )}
                {(f.subtype || f.location || f.figo_class) && (
                  <div style={{ color: "var(--ink-2)", marginBottom: 2 }}>
                    {[f.subtype, f.figo_class, f.location].filter(Boolean).join(" · ")}
                  </div>
                )}
                {f.cavity_impact && (
                  <div style={{ color: "var(--ink-3)", fontSize: 12 }}>{f.cavity_impact}</div>
                )}
                {f.notes && (
                  <div style={{ color: "var(--ink-3)", fontSize: 12, fontStyle: "italic" }}>{f.notes}</div>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button onClick={() => handleEdit(f)}
                  style={{ fontSize: 11, padding: "2px 8px", borderRadius: 4, border: "1px solid var(--hair)",
                           background: "transparent", cursor: "pointer", color: "var(--ink-3)" }}>
                  Edit
                </button>
                <button onClick={() => handleDelete(f.id)}
                  style={{ fontSize: 11, padding: "2px 8px", borderRadius: 4, border: "1px solid var(--hair)",
                           background: "transparent", cursor: "pointer", color: "var(--c-atrisk)" }}>
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function HistoryTable({ history, bio }: { history: Reading[]; bio: Biomarker }) {
  const rows = [...history].reverse();
  return (
    <div className="card flush">
      <table className="history-table">
        <thead>
          <tr>
            <th style={{ paddingLeft: 20 }}>Date</th>
            {bio.phase_dependent === 1 && <th>Cycle phase</th>}
            <th style={{ textAlign: "right" }}>Value</th>
            <th style={{ textAlign: "right" }}>Ref range</th>
            <th style={{ textAlign: "right" }}>vs. previous</th>
            <th style={{ textAlign: "right", paddingRight: 20 }}>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const prev = rows[i + 1];
            const delta = prev ? ((r.value - prev.value) / prev.value) * 100 : null;
            return (
              <tr key={r.date + i}>
                <td style={{ paddingLeft: 20 }} className="num">
                  {new Date(r.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                </td>
                {bio.phase_dependent === 1 && (
                  <td>{r.cyclePhase ? <span className="phase-tag">{r.cyclePhase}</span> : <span style={{ color: "var(--ink-4)" }}>—</span>}</td>
                )}
                <td className="num" style={{ textAlign: "right", fontSize: 14 }}>
                  {r.qualitativeResult
                    ? <span>{r.qualitativeResult}</span>
                    : <>{formatResultValue(r.value, r.valueOperator, null, null)} <span style={{ color: "var(--ink-3)", fontSize: 11 }}>{bio.unit}</span></>
                  }
                </td>
                <td className="num" style={{ textAlign: "right", color: "var(--ink-3)" }}>
                  {r.ranges.ref[0]}–{r.ranges.ref[1]}
                </td>
                <td className="num" style={{ textAlign: "right", color: delta === null ? "var(--ink-4)" : delta > 0 ? "var(--c-atrisk)" : "var(--c-optimal)" }}>
                  {delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}%`}
                </td>
                <td style={{ textAlign: "right", paddingRight: 20 }}>
                  <span className={`status-pill status-${r.status}`}>
                    {r.status === "atrisk" ? "Alert" : r.status === "borderline" ? "Caution" : "Optimal"}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
