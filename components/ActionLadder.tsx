"use client";

import { useState } from "react";
import type { ActionLadder as Ladder } from "@/lib/insights";

const SECTIONS = [
  { key: "doNow",            label: "Do now",           tone: "var(--c-optimal)",    defaultOpen: true  },
  { key: "discussWithDoctor",label: "Discuss w/ doctor", tone: "var(--ink-2)",        defaultOpen: false },
  { key: "recheck",          label: "Recheck",           tone: "var(--c-borderline)", defaultOpen: false },
  { key: "avoid",            label: "Don't bother",      tone: "var(--ink-4)",        defaultOpen: false },
  { key: "escalateIf",       label: "Escalate if",       tone: "var(--c-atrisk)",     defaultOpen: false },
] as const;

type SectionKey = typeof SECTIONS[number]["key"];

function getItems(ladder: Ladder, key: SectionKey): string[] {
  if (key === "recheck") {
    const r = ladder.recheck;
    if (!r) return [];
    const text = r.what + (r.when ? ` — ${r.when}` : "") + (r.why ? ` (${r.why})` : "");
    return [text];
  }
  return ladder[key] as string[];
}

export default function ActionLadder({ ladder }: { ladder: Ladder }) {
  const defaultOpen = new Set(
    SECTIONS.filter(s => s.defaultOpen).map(s => s.key)
  );
  const [open, setOpen] = useState<Set<SectionKey>>(defaultOpen);

  const toggle = (key: SectionKey) =>
    setOpen(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const visible = SECTIONS.filter(s => getItems(ladder, s.key).length > 0);
  if (visible.length === 0) return null;

  return (
    <div className="ladder-acc">
      {visible.map(({ key, label, tone }) => {
        const items = getItems(ladder, key);
        const isOpen = open.has(key);
        return (
          <div key={key} className="ladder-acc-row">
            <button
              className="ladder-acc-head"
              onClick={() => toggle(key)}
              style={{
                background: `color-mix(in oklch, ${tone} 10%, var(--surface))`,
                borderBottom: isOpen ? `1px solid color-mix(in oklch, ${tone} 20%, var(--hair))` : "none",
              }}
            >
              <span className="ladder-acc-dot" style={{ background: tone }} />
              <span className="ladder-acc-label" style={{ color: tone }}>{label}</span>
              <span className="ladder-acc-count">{items.length}</span>
              <span className="ladder-acc-chevron" style={{ color: tone }}>
                {isOpen ? "▲" : "▼"}
              </span>
            </button>
            {isOpen && (
              <ul className="ladder-acc-body">
                {items.map((it, i) => (
                  <li key={i} className="ladder-acc-item">
                    <span className="ladder-acc-bullet" style={{ background: `color-mix(in oklch, ${tone} 55%, var(--hair))` }} />
                    {it}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
