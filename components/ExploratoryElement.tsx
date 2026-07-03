import type { ExploratoryInsight } from "@/lib/discovery/types";

// Tier-2 exploratory hypothesis (Workstream G). Renders ONLY here — there is no
// red-flag / avoid affordance, so a Tier-2 item can never surface as a Tier-1
// assertion (the Hard Invariant, enforced structurally by the data model).

const EVIDENCE_LABEL: Record<ExploratoryInsight["evidence"], string> = {
  established: "Established", emerging: "Emerging", preliminary: "Preliminary",
};
const EVIDENCE_COLOR: Record<ExploratoryInsight["evidence"], string> = {
  established: "var(--c-optimal)", emerging: "var(--c-borderline)", preliminary: "var(--ink-3)",
};

export default function ExploratoryElement({ item }: { item: ExploratoryInsight }) {
  const assoc = item.association.strength !== "not_applicable" ? item.association.strength : null;
  return (
    <div style={{
      padding: "10px 12px", background: "var(--surface-2)", borderLeft: "3px solid var(--ink-3)",
      borderRadius: 6, display: "flex", flexDirection: "column", gap: 6,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-2)" }}>
          <span style={{ width: 6, height: 6, borderRadius: 99, background: EVIDENCE_COLOR[item.evidence] }} />
          {EVIDENCE_LABEL[item.evidence]} evidence
        </span>
        {assoc && <span style={{ fontSize: 11, color: "var(--ink-3)" }}>{assoc} association</span>}
      </div>
      <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--ink-1)" }}>{item.hypothesis}</div>
      {item.citation.detail && (
        <div style={{ fontSize: 11, color: "var(--ink-3)" }}>
          <strong>{item.citation.source}</strong>{` — ${item.citation.detail}`}
        </div>
      )}
      <div style={{ fontSize: 11, color: "var(--ink-3)", fontStyle: "italic" }}>Discuss with your doctor.</div>
    </div>
  );
}
