"use client";

import { useEffect, useState } from "react";

interface Props {
  /** When true the indicator advances through the stages on a timer. */
  active: boolean;
}

const STAGES = [
  { label: "Reading patterns",        ms:  6000 },
  { label: "Looking across systems",  ms:  9000 },
  { label: "Building action plan",    ms:  8000 },
  { label: "Reviewing for accuracy",  ms:  4000 },
] as const;

// Stage-aware loading indicator for the 4-stage insights pipeline. True streaming
// isn't available yet (orchestrator is RPC-style), so we advance on optimistic
// per-stage timings derived from production logs. After all stages elapse, the
// last stage stays highlighted indefinitely until the parent flips `active`.
export default function StageProgressIndicator({ active }: Props) {
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (!active) { setIdx(0); return; }
    let cancelled = false;
    let i = 0;
    const tick = () => {
      if (cancelled || i >= STAGES.length - 1) return;
      const ms = STAGES[i].ms;
      setTimeout(() => {
        if (cancelled) return;
        i += 1;
        setIdx(i);
        tick();
      }, ms);
    };
    tick();
    return () => { cancelled = true; };
  }, [active]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 16px" }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--ink-3)" }}>
        Generating analysis
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {STAGES.map((s, i) => {
          const done    = i < idx;
          const current = i === idx;
          const color = done ? "var(--c-optimal)" : current ? "var(--accent)" : "var(--ink-4)";
          const weight: 400 | 500 | 600 = current ? 600 : done ? 500 : 400;
          return (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{
                width: 8, height: 8, borderRadius: 99,
                background: done ? "var(--c-optimal)" : current ? "var(--accent)" : "var(--hair)",
                animation: current ? "pulse 1.4s ease-in-out infinite" : undefined,
              }} />
              <span style={{ fontSize: 12, color, fontWeight: weight }}>{s.label}</span>
              {i < STAGES.length - 1 && (
                <span style={{ fontSize: 10, color: "var(--ink-4)", margin: "0 2px" }}>→</span>
              )}
            </div>
          );
        })}
      </div>
      <style jsx>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50%      { opacity: 0.45; }
        }
      `}</style>
    </div>
  );
}
