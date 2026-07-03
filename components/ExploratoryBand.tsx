import type { ExploratoryInsight } from "@/lib/discovery/types";
import ExploratoryElement from "./ExploratoryElement";

// The standalone "Worth exploring" band — Tier-2 hypotheses not routed to a card
// theme (mirrors the additive NegativeFindingsBand pattern).

export default function ExploratoryBand({ items }: { items: ExploratoryInsight[] }) {
  if (items.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-3)" }}>
        Worth exploring · {items.length}
      </div>
      {items.map(it => <ExploratoryElement key={it.id} item={it} />)}
    </div>
  );
}
