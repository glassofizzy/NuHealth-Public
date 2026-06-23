import type { BiomarkerTile } from "@/lib/insights";

// Biomarker stat tile. Renders full-size for top-of-card stat grids; compact for
// use inside Supporting / Protective signal columns on UnifiedInsightCard.
// Compact variant shares the same data but tightens padding, font sizes, and
// truncates the description.

function statusLabel(tile: BiomarkerTile): string {
  if (tile.qualitative) return tile.qualitative.toUpperCase();
  if (tile.status === "atrisk") {
    if (tile.direction === "low") return "LOW";
    if (tile.refMax && tile.value > tile.refMax * 1.5) return "HIGH RISK";
    return "WARNING";
  }
  if (tile.status === "borderline") return "TYPICAL";
  return "OPTIMAL";
}

function statusColor(tile: BiomarkerTile): string {
  if (tile.status === "atrisk")     return "var(--c-atrisk)";
  if (tile.status === "borderline") return "var(--c-borderline)";
  return "var(--c-optimal)";
}

function formatValue(tile: BiomarkerTile): string {
  if (tile.qualitative) return tile.qualitative;
  const prefix = tile.valueOperator === "<" ? "<" : tile.valueOperator === ">" ? ">" : "";
  const num = Number.isInteger(tile.value) ? String(tile.value) : tile.value.toFixed(2).replace(/\.?0+$/, "");
  return prefix + num;
}

export default function BioTile({ tile, compact = false }: { tile: BiomarkerTile; compact?: boolean }) {
  const color = statusColor(tile);
  return (
    <div className={compact ? "bio-tile bio-tile-compact" : "bio-tile"}>
      <span className="bio-tile-accent" style={{ background: color }} />
      <div className="bio-tile-header">
        <span className="bio-tile-name">{tile.name}</span>
        <span className="bio-tile-status" style={{ color }}>{statusLabel(tile)}</span>
      </div>
      <div className="bio-tile-value-row">
        <span className="bio-tile-val">{formatValue(tile)}</span>
        {!tile.qualitative && tile.unit && <span className="bio-tile-unit">{tile.unit}</span>}
      </div>
      {tile.description && <p className="bio-tile-note">{tile.description}</p>}
    </div>
  );
}
