"use client";
import { useState } from "react";
import type { LinkView } from "@/lib/entityLinkTypes";
import { BiomarkerChipView } from "./BiomarkerChip";

export interface LinkGroup {
  key: string;             // unique per group
  label: string;           // "Monitored biomarkers"
  addLabel: string;        // "+ Link biomarker"
  otherType: string;       // biomarker | health_chapter | treatment_record
  relation: string;        // monitors | treats
  entityIsSource: boolean; // is the editing entity the source of the edge?
  options: { id: string; label: string }[];
}

type Opt = { id: string; label: string };

/** Type-to-filter picker (native <select> doesn't search well with long lists). */
function Combobox({ options, placeholder, onPick, onCancel }: {
  options: Opt[]; placeholder: string; onPick: (id: string) => void; onCancel: () => void;
}) {
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const filtered = (ql ? options.filter(o => o.label.toLowerCase().includes(ql)) : options).slice(0, 40);
  return (
    <div className="tx-combo">
      <input className="vax-input" autoFocus placeholder={placeholder} value={q}
        onChange={(e) => setQ(e.target.value)}
        onBlur={() => setTimeout(onCancel, 120)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && filtered.length > 0) onPick(filtered[0].id);
        }} />
      <div className="tx-combo-list">
        {filtered.length === 0 && <div className="tx-combo-empty">No matches</div>}
        {filtered.map(o => (
          <button key={o.id} className="tx-combo-item"
            onMouseDown={(e) => { e.preventDefault(); onPick(o.id); }}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

/** Generic add/remove editor for an entity's entity_links, grouped by relation. */
export function LinkEditor({ entityType, entityId, links, groups, onChanged }: {
  entityType: string; entityId: string; links: LinkView[]; groups: LinkGroup[]; onChanged: () => void;
}) {
  const [adding, setAdding] = useState<string | null>(null);

  const addLink = async (g: LinkGroup, otherId: string) => {
    const body = g.entityIsSource
      ? { source_type: entityType, source_id: entityId, target_type: g.otherType, target_id: otherId, relation: g.relation }
      : { source_type: g.otherType, source_id: otherId, target_type: entityType, target_id: entityId, relation: g.relation };
    await fetch("/api/links", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setAdding(null); onChanged();
  };
  const removeLink = async (id: string) => {
    await fetch(`/api/links/${id}`, { method: "DELETE" }); onChanged();
  };

  return (
    <div style={{ marginTop: 22 }}>
      {groups.map(g => {
        const groupLinks = links.filter(l => l.other_type === g.otherType && l.relation === g.relation);
        const linkedIds = new Set(groupLinks.map(l => l.other_id));
        const avail = g.options.filter(o => !linkedIds.has(o.id));
        return (
          <div key={g.key} style={{ marginBottom: 16 }}>
            <div className="label" style={{ marginBottom: 8 }}>{g.label}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              {groupLinks.length === 0 && adding !== g.key && (
                <span className="vax-row-detail" style={{ marginRight: 4 }}>None yet</span>
              )}
              {groupLinks.map(l => (
                <span key={l.id} className="tx-link-chip">
                  {l.chip ? <BiomarkerChipView chip={l.chip} /> : <span className="tx-chip">{l.other_label}</span>}
                  <button className="tx-link-x" onClick={() => removeLink(l.id)} aria-label="Unlink">×</button>
                </span>
              ))}
              {adding === g.key ? (
                <Combobox options={avail} placeholder={`Search ${g.label.toLowerCase()}…`}
                  onPick={(id) => addLink(g, id)} onCancel={() => setAdding(null)} />
              ) : (
                avail.length > 0 && <button className="pill-btn ghost" onClick={() => setAdding(g.key)}>{g.addLabel}</button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
