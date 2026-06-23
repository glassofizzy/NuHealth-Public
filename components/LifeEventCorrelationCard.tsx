import Link from "next/link";
import type { CorrelationEntry } from "@/lib/correlationEngine";

function symbol(c: CorrelationEntry["correlation"]): { glyph: string; cls: string } {
  switch (c.kind) {
    case "delta":      return c.pctChange > 0 ? { glyph: "↑", cls: "corr-arrow-up" } : { glyph: "↓", cls: "corr-arrow-down" };
    case "tier-shift": return { glyph: "→", cls: "" };
    case "during":     return { glyph: "!", cls: "corr-arrow-down" };
    case "cyclical":   return { glyph: "↻", cls: "" };
  }
}

export default function LifeEventCorrelationCard({ entries }: { entries: CorrelationEntry[] }) {
  if (entries.length === 0) {
    return (
      <div className="card">
        <div className="insight-card-head">Life-Event Correlations</div>
        <p style={{ fontSize: 13, color: "var(--ink-3)", margin: 0 }}>
          Add life events on the <Link href="/settings/life-events">Settings</Link> tab so changes can be correlated with your results.
        </p>
      </div>
    );
  }

  const groups = new Map<string, CorrelationEntry[]>();
  for (const e of entries) {
    (groups.get(e.categoryName) ?? groups.set(e.categoryName, []).get(e.categoryName)!).push(e);
  }

  return (
    <div className="card">
      <div className="insight-card-head">
        <span>Life-Event Correlations</span>
        <span className="label">{entries.length} found</span>
      </div>
      {[...groups.entries()].map(([category, items], i) => (
        <details key={category} className="retest-category" open={i < 2}>
          <summary>
            {category} <span style={{ color: "var(--ink-3)", fontWeight: 400 }}>({items.length})</span>
          </summary>
          {items.map((e, j) => {
            const s = symbol(e.correlation);
            return (
              <Link key={`${e.biomarkerId}-${e.eventId}-${j}`} href={`/biomarkers/${e.biomarkerId}`} className="corr-row">
                <span className={`corr-glyph ${s.cls}`}>{s.glyph}</span>
                <span className="corr-text">{e.observation}</span>
              </Link>
            );
          })}
        </details>
      ))}
    </div>
  );
}
