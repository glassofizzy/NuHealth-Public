import type { TopSignal } from "@/lib/insights";

interface Props {
  summary: string;
  topRisks: TopSignal[];
  topProtectiveSignals: TopSignal[];
}

// The "if you read nothing else" strip — summary + ranked top risks (red) +
// top protective signals (green). Always rendered at the top of InsightsPanel.
export default function BriefingHeader({ summary, topRisks, topProtectiveSignals }: Props) {
  const hasSignals = topRisks.length > 0 || topProtectiveSignals.length > 0;
  if (!summary && !hasSignals) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {summary && (
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6 }}>{summary}</p>
      )}
      {hasSignals && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {topRisks.length > 0 && (
            <SignalRow label="Top risks" tone="atrisk" signals={topRisks} />
          )}
          {topProtectiveSignals.length > 0 && (
            <SignalRow label="Protective" tone="optimal" signals={topProtectiveSignals} />
          )}
        </div>
      )}
    </div>
  );
}

function SignalRow({ label, tone, signals }: { label: string; tone: "atrisk" | "optimal"; signals: TopSignal[] }) {
  const bg = tone === "atrisk" ? "var(--c-atrisk-soft)" : "var(--c-optimal-soft)";
  const fg = tone === "atrisk" ? "var(--c-atrisk)"      : "var(--c-optimal)";
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
      <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--ink-3)", minWidth: 78, paddingTop: 4 }}>
        {label}
      </span>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flex: 1 }}>
        {signals.map((s, i) => (
          <span key={i} title={s.detail} style={{
            fontSize: 12, fontWeight: 500, padding: "4px 10px", borderRadius: 99,
            background: bg, color: fg, maxWidth: "100%",
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          }}>
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
