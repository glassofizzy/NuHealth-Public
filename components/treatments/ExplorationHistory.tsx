"use client";

import { useState } from "react";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import { typeLabel } from "@/components/treatments/ExploreBand";
import type { TreatmentType } from "@/lib/treatmentTypes";
import type { ExplorationView } from "@/lib/treatmentExplorerTypes";

/**
 * "Exploration" — saved checks ("Save this check" = archived explorations),
 * shown as a collapsible section below Past Treatments in the Past-Treatments
 * toggle style. Rows reopen the report drawer; still not part of the record.
 */

function fmtDate(d: string): string {
  return new Date(d.replace(" ", "T") + (d.includes("Z") || d.includes("+") ? "" : "Z"))
    .toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" });
}

export function ExplorationHistory({ archived, onOpen }: {
  archived: ExplorationView[];
  onOpen: (exploration: ExplorationView) => void;
}) {
  const [open, setOpen] = useState(false);
  if (archived.length === 0) return null;

  return (
    <section className="cat-section">
      <button className={`tx-history-toggle${open ? " open" : ""}`} onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <div>
          <div className="tx-history-title">Exploration</div>
          <div className="tx-history-sub">
            {archived.length} exploration{archived.length !== 1 ? "s" : ""} · not part of your record
          </div>
        </div>
        <span className="tx-history-chev">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="tx-history-panel">
          <div className="tx-compact">
            {archived.map(x => (
              <div key={x.id} className="tx-compact-row" onClick={() => onOpen(x)} role="button" tabIndex={0}
                onKeyDown={(e) => { if (e.key === "Enter") onOpen(x); }}>
                <span className="tx-compact-name">
                  <span className="tx-ico"><TreatmentIcon type={x.proposed.type as TreatmentType} size={16} /></span>
                  {x.proposed.name}
                  {x.proposed.dose && <span className="tx-dose">{x.proposed.dose}</span>}
                </span>
                <span className="tx-compact-meta">
                  <span className="tx-compact-freq">{typeLabel(x.proposed.type)} · checked {fmtDate(x.updated_at)}</span>
                </span>
                <span className="txc-exploratory">Exploratory</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
