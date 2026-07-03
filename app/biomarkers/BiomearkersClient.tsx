"use client";
import { useState, useMemo } from "react";
import Link from "next/link";
import type { Biomarker, Category, RefRange } from "@/lib/db";
import { formatBioValue } from "@/lib/formatResultValue";
import { computeFreshness, isVolatilityClass } from "@/lib/freshness";

const FRESH_LABEL: Record<string, string> = {
  timeless: "Timeless", current: "Current", recent: "Stable",
  stale: "Slight drift", historical: "Outdated",
};

function relAge(dateStr: string): string {
  const days = Math.round((Date.now() - Date.parse(dateStr)) / 86_400_000);
  if (days < 14) return `${days}d ago`;
  if (days < 60) return `${Math.round(days / 7)}wk ago`;
  const mo = Math.round(days / 30.44);
  if (mo < 24) return `${mo} mo ago`;
  return `${(mo / 12).toFixed(1).replace(/\.0$/, "")} yr ago`;
}

interface EnrichedMarker {
  biomarker: Biomarker;
  result: { value: number; status: string | null; cycle_phase: string | null; report_date: string; qualitative_result?: string | null } | null;
  range: RefRange | null;
  isVaccinated?: boolean;
}

interface Props {
  enriched: EnrichedMarker[];
  categories: Category[];
}

const CATEGORY_ICON: Record<string, string> = {
  "Biometrics":                    "/icons/anatomy/body-7860429.svg",
  "Heart Health":                   "/icons/anatomy/heart-7860435.svg",
  "Metabolic Health":               "/icons/anatomy/apple.svg",
  "Blood Health":                   "/icons/anatomy/blood-7860464.svg",
  "Inflammation & Immunity":        "/icons/anatomy/lymphatic-system-7860468.svg",
  "Liver Health":                   "/icons/anatomy/liver-7860441.svg",
  "Kidney Health":                  "/icons/anatomy/kidney-7860436.svg",
  "Nutrients, Vitamins & Minerals": "/icons/anatomy/stomach-7860455.svg",
  "Hormonal Health":                "/icons/anatomy/gender-7860433.svg",
  "Cancer Markers":                 "/icons/anatomy/tumor-spot.svg",
  "Urine Analysis":                 "/icons/anatomy/urine-test.svg",
  "Viral Studies":                  "/icons/anatomy/infection.svg",
  "Thyroid Function":               "/icons/anatomy/thyroid.svg",
  "Bone & Joints Health":           "/icons/anatomy/fracture-7860432.svg",
  "Women & Fertility Imaging":      "/icons/anatomy/urine-7860458.svg",
  "Body Imaging":                   "/icons/anatomy/ultrasound.svg",
};

function toggle<T>(set: Set<T>, item: T): Set<T> {
  const next = new Set(set);
  next.has(item) ? next.delete(item) : next.add(item);
  return next;
}

export default function BiomearkersClient({ enriched, categories }: Props) {
  const [query, setQuery]       = useState("");
  const [cats, setCats]         = useState<Set<string>>(new Set());
  const [statuses, setStatuses] = useState<Set<string>>(new Set());

  const filtered = useMemo(() => {
    const q = query.toLowerCase();
    return enriched.filter(({ biomarker: b, result: r }) => {
      if (cats.size > 0 && !cats.has(b.category_id)) return false;
      if (q && !b.name.toLowerCase().includes(q)) return false;
      if (statuses.size > 0 && !statuses.has(r?.status ?? "")) return false;
      return true;
    });
  }, [enriched, query, cats, statuses]);

  const byCat = useMemo(() => {
    const g: Record<string, EnrichedMarker[]> = {};
    filtered.forEach(m => { (g[m.biomarker.category_id] ||= []).push(m); });
    return g;
  }, [filtered]);

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">All biomarkers</h1>
          <p className="page-sub">Browse every marker grouped by system. Click any card to see its full trend over time.</p>
        </div>
        <div className="page-meta">
          <div className="label">Showing</div>
          <div className="num">{filtered.length} of {enriched.length}</div>
        </div>
      </div>

      <div className="filterbar">
        <input className="search-input" placeholder="Search markers…" value={query} onChange={e => setQuery(e.target.value)} />
        <div className="cat-chips">
          <button className={`cat-chip ${cats.size === 0 ? "active" : ""}`} onClick={() => setCats(new Set())}>
            <img src="/icons/anatomy/anatomy-7860467.svg" width="16" height="16" alt="" aria-hidden="true" />
            All systems
          </button>
          {categories.map(c => (
            <button key={c.id} className={`cat-chip ${cats.has(c.id) ? "active" : ""}`} onClick={() => setCats(prev => toggle(prev, c.id))}>
              {CATEGORY_ICON[c.name] && <img src={CATEGORY_ICON[c.name]} width="16" height="16" alt="" aria-hidden="true" />}
              {c.name}
            </button>
          ))}
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          <button className={`cat-chip ${statuses.size === 0 ? "active" : ""}`} onClick={() => setStatuses(new Set())}>Any status</button>
          {(["optimal", "borderline", "atrisk"] as const).map(s => (
            <button key={s} className={`cat-chip ${statuses.has(s) ? "active" : ""}`} onClick={() => setStatuses(prev => toggle(prev, s))}>
              {s === "atrisk" ? "Alert" : s === "borderline" ? "Caution" : "Optimal"}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 && <div className="empty-state">No markers match your filters.</div>}

      {categories.map(c => {
        const markers = byCat[c.id];
        if (!markers?.length) return null;
        return (
          <section key={c.id} className="cat-section">
            <div className="cat-head">
              <h2>{c.name}</h2>
              <div className="cat-meta">{c.description}</div>
            </div>
            <div className="cat-grid">
              {markers.map(m => <MarkerCard key={m.biomarker.id} {...m} />)}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function MarkerCard({ biomarker: b, result: r, range, isVaccinated }: EnrichedMarker) {
  const status = (r?.status || "borderline") as "optimal" | "borderline" | "atrisk";
  const shortStatus = status === "atrisk" ? "Alert" : status === "borderline" ? "Caution" : "Optimal";

  const cls = isVolatilityClass(b.volatility_class) ? b.volatility_class : null;
  const score = r ? computeFreshness(cls, r.report_date) : null;
  // Vaccinated stamp supersedes recheck/outdated stamps
  const showStamp = !isVaccinated && (score === "stale" || score === "historical");

  return (
    <Link href={`/biomarkers/${b.id}`} style={{ display: "contents" }}>
      <div className="marker-card" style={{ position: "relative" }}>
        <div>
          <div className="mc-name" data-tip={b.description || undefined}>{b.name}</div>
          {r
            ? (r.qualitative_result
              ? <div className="mc-val">{r.qualitative_result}</div>
              : <div className="mc-val num">{formatBioValue(r.value)}<span className="mc-unit">{b.unit}</span></div>)
            : <div style={{ fontSize: 12, color: "var(--ink-4)", marginTop: 6 }}>No data</div>}
          {r && b.phase_dependent === 1 && r.cycle_phase && (
            <div style={{ fontSize: 10.5, color: "var(--ink-3)", marginTop: 6, letterSpacing: "0.04em", textTransform: "uppercase" }}>
              {r.cycle_phase}
            </div>
          )}
        </div>
        <div className="mc-right">
          {r && range && <span className={`status-pill status-${status}`}>{shortStatus}</span>}
          {r && score && (
            <div className="mc-freshness num">{relAge(r.report_date)} · {FRESH_LABEL[score]}</div>
          )}
        </div>
        {isVaccinated && <div className="vaccinated-stamp">Vaccinated</div>}
        {showStamp && (
          <div className="recheck-stamp">{score === "historical" ? "Outdated" : "Recheck"}</div>
        )}
      </div>
    </Link>
  );
}
