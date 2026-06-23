import type { FreshnessScore, TemporalCompatibility } from "@/lib/freshness";

/**
 * Shared pill used to surface freshness / temporal-compatibility state on
 * cross-system insights, per-pattern insight cards, and the trend detail view.
 * Colour palette mirrors the existing status tokens (var(--c-optimal), --c-atrisk, etc.).
 */

const FRESHNESS_PALETTE: Record<FreshnessScore, { label: string; bg: string; fg: string; border: string }> = {
  current:    { label: "current",    bg: "var(--c-optimal-soft, #e6f7ee)",    fg: "var(--c-optimal, #1f7a44)",    border: "var(--c-optimal, #1f7a44)" },
  recent:     { label: "recent",     bg: "var(--c-borderline-soft, #fff4e0)", fg: "var(--c-borderline, #a67309)", border: "var(--c-borderline, #a67309)" },
  stale:      { label: "stale",      bg: "var(--c-atrisk-soft, #fde9e6)",     fg: "var(--c-atrisk, #b03a2e)",     border: "var(--c-atrisk, #b03a2e)" },
  historical: { label: "historical", bg: "var(--surface-2, #eceae6)",         fg: "var(--ink-2, #555)",           border: "var(--hair, #d8d5cf)" },
  timeless:   { label: "timeless",   bg: "var(--surface-2, #eceae6)",         fg: "var(--ink-2, #555)",           border: "var(--hair, #d8d5cf)" },
};

const TEMPORAL_PALETTE: Record<TemporalCompatibility, { label: string; bg: string; fg: string; border: string }> = {
  same_snapshot:           { label: "Same snapshot",      bg: "var(--c-optimal-soft, #e6f7ee)",    fg: "var(--c-optimal, #1f7a44)",    border: "var(--c-optimal, #1f7a44)" },
  compatible_window:       { label: "Compatible window",  bg: "var(--c-optimal-soft, #e6f7ee)",    fg: "var(--c-optimal, #1f7a44)",    border: "var(--c-optimal, #1f7a44)" },
  mixed_age:               { label: "Mixed-age data",     bg: "var(--c-borderline-soft, #fff4e0)", fg: "var(--c-borderline, #a67309)", border: "var(--c-borderline, #a67309)" },
  historical_context_only: { label: "Historical context", bg: "var(--surface-2, #eceae6)",         fg: "var(--ink-2, #555)",           border: "var(--hair, #d8d5cf)" },
  incompatible:            { label: "Incompatible",       bg: "var(--c-atrisk-soft, #fde9e6)",     fg: "var(--c-atrisk, #b03a2e)",     border: "var(--c-atrisk, #b03a2e)" },
};

interface BasePillProps {
  bg: string; fg: string; border: string; children: React.ReactNode; title?: string;
}
function Pill({ bg, fg, border, title, children }: BasePillProps) {
  return (
    <span
      title={title}
      style={{
        display: "inline-flex", alignItems: "center", gap: 4,
        padding: "2px 8px", borderRadius: 999,
        fontSize: 10.5, fontWeight: 500, letterSpacing: "0.02em",
        background: bg, color: fg, border: `1px solid ${border}`,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
}

export function FreshnessPill({ score, asOfDate }: { score: FreshnessScore; asOfDate?: string }) {
  const p = FRESHNESS_PALETTE[score];
  const dateSuffix = asOfDate ? ` · ${asOfDate}` : "";
  return <Pill {...p} title={`Freshness: ${p.label}${dateSuffix}`}>{p.label}{dateSuffix}</Pill>;
}

export function TemporalPill({ compatibility }: { compatibility: TemporalCompatibility }) {
  const p = TEMPORAL_PALETTE[compatibility];
  return <Pill {...p} title={`Temporal compatibility: ${p.label}`}>{p.label}</Pill>;
}
