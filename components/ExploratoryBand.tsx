"use client";

import { useState } from "react";
import type { ExploratoryInsight } from "@/lib/discovery/types";
import { EVIDENCE_RANK, ASSOC_RANK } from "@/lib/discovery/types";
import { subjectOf } from "@/lib/discovery/topics";
import ExploratoryElement from "./ExploratoryElement";

// The standalone "Worth exploring" band — Tier-2 hypotheses not routed to a card theme.
// Grouped by clinical topic (medication/supplement or body-structure) so 60 undifferentiated
// cards become skimmable; grouping is read-only over the already-persisted rows.

const PREVIEW = 4; // cards shown before a "show N more" toggle kicks in

interface Group {
  key: string;
  label: string;
  rank: number;
  items: ExploratoryInsight[];
}

function groupByTopic(items: ExploratoryInsight[]): Group[] {
  const byKey = new Map<string, Group>();
  for (const it of items) {
    const s = subjectOf(it);
    const g = byKey.get(s.key) ?? { key: s.key, label: s.label, rank: s.rank, items: [] };
    g.items.push(it);
    byKey.set(s.key, g);
  }
  const strength = (i: ExploratoryInsight) => EVIDENCE_RANK[i.evidence] * 10 + ASSOC_RANK[i.association.strength];
  for (const g of byKey.values()) g.items.sort((a, b) => strength(b) - strength(a));
  // Medications first (rank 0), then mapped topics, then fallbacks; larger groups first within a rank.
  return [...byKey.values()].sort((a, b) => a.rank - b.rank || b.items.length - a.items.length || a.label.localeCompare(b.label));
}

function TopicGroup({ group }: { group: Group }) {
  const [expanded, setExpanded] = useState(false);
  const overflow = group.items.length - PREVIEW;
  const shown = expanded ? group.items : group.items.slice(0, PREVIEW);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-2)", display: "flex", alignItems: "baseline", gap: 6 }}>
        {group.label}
        <span style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-3)" }}>· {group.items.length}</span>
      </div>
      {shown.map(it => <ExploratoryElement key={it.id} item={it} />)}
      {overflow > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(e => !e)}
          style={{
            alignSelf: "flex-start", background: "none", border: "none", padding: "2px 0", cursor: "pointer",
            fontSize: 11, color: "var(--ink-3)", textDecoration: "underline",
          }}
        >
          {expanded ? "Show less" : `Show ${overflow} more`}
        </button>
      )}
    </div>
  );
}

export default function ExploratoryBand({ items }: { items: ExploratoryInsight[] }) {
  if (items.length === 0) return null;
  const groups = groupByTopic(items);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ink-3)" }}>
        Worth exploring · {items.length}
      </div>
      {groups.map(g => <TopicGroup key={g.key} group={g} />)}
    </div>
  );
}
