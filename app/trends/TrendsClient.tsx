"use client";
import { useState, useEffect } from "react";
import TrendChart from "@/components/charts/TrendChart";
import CompareChart from "@/components/charts/CompareChart";
import RangeBar from "@/components/charts/RangeBar";
import type { Reading } from "@/components/charts/TrendChart";
import type { Biomarker, Category, LifeEvent } from "@/lib/db";
import { PANELS } from "@/lib/biomarkerRelations";
import InsightsViewNav from "@/components/ui/InsightsViewNav";

const PRESETS = ["3M", "6M", "1Y", "2Y", "All"] as const;
type Preset = typeof PRESETS[number];

const COMPARE_PALETTE = [
  "oklch(0.55 0.13 35)", "oklch(0.55 0.10 200)",
  "oklch(0.55 0.09 150)", "oklch(0.62 0.13 75)", "oklch(0.55 0.13 280)",
];

function presetRange(preset: Preset, today: string) {
  const end = today;
  const d = new Date(today);
  if (preset === "3M") d.setMonth(d.getMonth() - 3);
  else if (preset === "6M") d.setMonth(d.getMonth() - 6);
  else if (preset === "1Y") d.setFullYear(d.getFullYear() - 1);
  else if (preset === "2Y") d.setFullYear(d.getFullYear() - 2);
  else d.setFullYear(d.getFullYear() - 10);
  return { start: d.toISOString().slice(0, 10), end };
}

interface MarkerMeta { id: string; name: string; categoryId: string; unit: string | null; phaseDependent: boolean; latestStatus: string | null; description: string | null }

interface Props {
  biomarkers: Biomarker[];
  categories: Category[];
  markerMeta: MarkerMeta[];
  lifeEvents: (LifeEvent & { children: LifeEvent[] })[];
}

export default function TrendsClient({ biomarkers, categories, markerMeta, lifeEvents }: Props) {
  const [mode, setMode]           = useState<"single" | "compare">("single");
  const [markerId, setMarkerId]   = useState(biomarkers[0]?.id || "");
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [preset, setPreset]       = useState<Preset>("2Y");
  const [search, setSearch]       = useState("");
  const [readings, setReadings]   = useState<Reading[]>([]);
  const [compareReadings, setCmpReadings] = useState<Record<string, Reading[]>>({});
  const [tip, setTip]             = useState<{ text: string; x: number; y: number } | null>(null);

  const today     = new Date().toISOString().slice(0, 10);
  const dateRange = presetRange(preset, today);

  // Fetch readings for single marker
  useEffect(() => {
    if (!markerId) return;
    fetch(`/api/results?biomarkerId=${markerId}`)
      .then(r => r.json())
      .then((rows: { value: number; report_date: string; status: string | null; cycle_phase: string | null }[]) => {
        const mapped: Reading[] = rows.map(r => ({
          value: r.value, date: r.report_date,
          status: (r.status as Reading["status"]) || "borderline",
          cyclePhase: r.cycle_phase,
          ranges: { ref: [0, Infinity] as [number, number], optimal: [0, Infinity] as [number, number] },
        }));
        setReadings(mapped);
      });
  }, [markerId]);

  // Fetch readings for compare markers
  useEffect(() => {
    for (const id of compareIds) {
      if (compareReadings[id]) continue;
      fetch(`/api/results?biomarkerId=${id}`)
        .then(r => r.json())
        .then((rows: { value: number; report_date: string; status: string | null; cycle_phase: string | null }[]) => {
          const mapped: Reading[] = rows.map(r => ({
            value: r.value, date: r.report_date,
            status: (r.status as Reading["status"]) || "borderline",
            cyclePhase: r.cycle_phase,
            ranges: { ref: [0, Infinity] as [number, number], optimal: [0, Infinity] as [number, number] },
          }));
          setCmpReadings(prev => ({ ...prev, [id]: mapped }));
        });
    }
  }, [compareIds]);

  const activeBio = biomarkers.find(b => b.id === markerId);

  const filteredMeta = search
    ? markerMeta.filter(m => m.name.toLowerCase().includes(search.toLowerCase()))
    : markerMeta;

  const toggleCompare = (id: string) => {
    setCompareIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : prev.length < 5 ? [...prev, id] : prev);
  };

  const compareSeries = compareIds
    .map((id, i) => {
      const bio  = biomarkers.find(b => b.id === id);
      const rows = compareReadings[id] || [];
      return bio ? { name: bio.name, unit: bio.unit || "", readings: rows, color: COMPARE_PALETTE[i % COMPARE_PALETTE.length], description: bio.description ?? null } : null;
    })
    .filter(Boolean) as { name: string; unit: string; readings: Reading[]; color: string; description: string | null }[];

  return (
    <div className="view">
      {tip && <div className="mp-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>}
      <div className="page-head">
        <div>
          <h1 className="display page-title">Trends</h1>
          <p className="page-sub">Track any single marker over time with reference bands, or overlay several markers normalised to their reference ranges.</p>
        </div>
        <InsightsViewNav />
      </div>

      <div className="trends-layout">
        {/* Marker picker */}
        <aside className="marker-picker">
          <input className="search-input" placeholder="Search…" value={search}
            onChange={e => setSearch(e.target.value)} style={{ width: "100%", marginBottom: 14 }} />
          {categories.map(c => {
            const items = filteredMeta.filter(m => m.categoryId === c.id);
            if (!items.length) return null;
            return (
              <div key={c.id} className="mp-cat">
                <div className="mp-cat-name">{c.name}</div>
                {items.map(m => {
                  const isActive   = mode === "single" && markerId === m.id;
                  const inCompare  = compareIds.includes(m.id);
                  return (
                    <button key={m.id}
                      className={`mp-item ${isActive ? "active" : ""} ${inCompare ? "in-compare" : ""}`}
                      onClick={() => mode === "single" ? setMarkerId(m.id) : toggleCompare(m.id)}>
                      <div className="mp-item-row">
                        <span
                          onMouseEnter={e => {
                            if (!m.description) return;
                            const r = e.currentTarget.getBoundingClientRect();
                            setTip({ text: m.description, x: r.right + 8, y: r.top + r.height / 2 });
                          }}
                          onMouseLeave={() => setTip(null)}
                        >{m.name}</span>
                        {m.latestStatus && <span className={`mp-status-dot status-${m.latestStatus}`} />}
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </aside>

        {/* Main chart area */}
        <div className="trend-main">
          <div className="trend-tabs">
            <button className={`trend-tab ${mode === "single" ? "active" : ""}`} onClick={() => setMode("single")}>Single marker</button>
            <button className={`trend-tab ${mode === "compare" ? "active" : ""}`} onClick={() => setMode("compare")}>
              Compare {compareIds.length > 0 ? `(${compareIds.length})` : ""}
            </button>
          </div>

          {mode === "single" && activeBio && (
            <>
              <div className="trend-header">
                <div>
                  <h2 className="display" style={{ fontSize: 44, margin: 0 }}>{activeBio.name}</h2>
                  <div className="sub" style={{ marginTop: 4 }}>
                    {activeBio.unit}
                    {activeBio.phase_dependent ? " · range varies with cycle phase" : ""}
                  </div>
                  {activeBio.description && (
                    <div className="sub" style={{ marginTop: 8, maxWidth: 560 }}>{activeBio.description}</div>
                  )}
                </div>
                {readings.at(-1) && (
                  <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
                    <div className="num" style={{ fontFamily: "var(--font-serif, serif)", fontSize: 56, lineHeight: 1 }}>
                      {readings.at(-1)!.value}
                    </div>
                    <div style={{ color: "var(--ink-3)", fontSize: 14 }}>{activeBio.unit}</div>
                    <span className={`status-pill status-${readings.at(-1)!.status}`} style={{ marginLeft: 4 }}>
                      {readings.at(-1)!.status === "atrisk" ? "Alert" : readings.at(-1)!.status === "borderline" ? "Caution" : "Optimal"}
                    </span>
                  </div>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                <div className="label">Date range</div>
                <div className="range-chips">
                  {PRESETS.map(p => (
                    <button key={p} className={`range-chip ${preset === p ? "active" : ""}`} onClick={() => setPreset(p)}>{p}</button>
                  ))}
                </div>
              </div>

              <div className="card" style={{ padding: "20px 16px" }}>
                {readings.length === 0
                  ? <div className="chart-empty">No data yet for this marker.</div>
                  : <TrendChart readings={readings} unit={activeBio.unit || ""} phaseDependent={!!activeBio.phase_dependent} dateRange={dateRange} lifeEvents={lifeEvents} />
                }
              </div>
            </>
          )}

          {mode === "compare" && (
            <>
              <div className="trend-header">
                <div>
                  <h2 className="display" style={{ fontSize: 44, margin: 0 }}>Compare markers</h2>
                  <div className="sub" style={{ marginTop: 4 }}>Normalised to each marker's reference range: 0% = ref-low · 100% = ref-high.</div>
                </div>
              </div>

              {/* Panel quick-load chips */}
              <div style={{ marginBottom: 14, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <span className="label" style={{ marginRight: 4 }}>Load panel:</span>
                {PANELS.map(panel => {
                  const available = panel.biomarkerIds.filter(pid => biomarkers.some(b => b.id === pid));
                  if (available.length < 2) return null;
                  return (
                    <button
                      key={panel.id}
                      className="panel-load-chip"
                      title={panel.description}
                      onClick={() => setCompareIds(available)}
                    >
                      {panel.name}
                    </button>
                  );
                })}
              </div>

              <div className="compare-list">
                {compareSeries.map((s, i) => (
                  <span key={compareIds[i]} className="compare-chip" data-tip={s.description || undefined}>
                    <span className="dot" style={{ background: s.color }} />
                    {s.name}
                    <span className="x" onClick={() => toggleCompare(compareIds[i])}>×</span>
                  </span>
                ))}
                {compareIds.length < 5 && (
                  <span className="compare-add">↩ click sidebar to add</span>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                <div className="label">Date range</div>
                <div className="range-chips">
                  {PRESETS.map(p => (
                    <button key={p} className={`range-chip ${preset === p ? "active" : ""}`} onClick={() => setPreset(p)}>{p}</button>
                  ))}
                </div>
              </div>

              <div className="card" style={{ padding: "20px 16px" }}>
                {compareSeries.length === 0
                  ? <div className="chart-empty">Select markers from the sidebar to compare.</div>
                  : <CompareChart series={compareSeries} dateRange={dateRange} />
                }
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
