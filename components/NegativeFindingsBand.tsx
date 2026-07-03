import type { NegativeFinding } from "@/lib/insights";

interface Props {
  findings: NegativeFinding[];
}

// Reassurance band: normal/optimal results that materially reduce concern.
// Compact, green-toned, single line per finding.
export default function NegativeFindingsBand({ findings }: Props) {
  if (findings.length === 0) return null;
  return (
    <div style={{
      padding: "10px 14px", borderRadius: "var(--rad)",
      background: "var(--c-optimal-soft)", borderLeft: "3px solid var(--c-optimal)",
      display: "flex", flexDirection: "column", gap: 6,
    }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--c-optimal)" }}>
        Reassuring signals
      </div>
      {findings.map((f, i) => (
        <div key={i} style={{ fontSize: 13, color: "var(--ink-2)", lineHeight: 1.45 }}>
          <span>{f.observation}</span>
          {f.reducesConcernFor && (
            <span style={{ color: "var(--ink-3)" }}> — reduces concern about {f.reducesConcernFor}</span>
          )}
        </div>
      ))}
    </div>
  );
}
