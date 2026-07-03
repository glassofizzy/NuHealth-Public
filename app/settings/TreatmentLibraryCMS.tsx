"use client";

import { useEffect, useState, useCallback } from "react";

/**
 * Workstream B — Treatment Library curation. Lists LLM-enriched catalog entries
 * awaiting review (interactions / contraindications / flags + condition rules)
 * and approves them → reviewed=1, at which point the interaction engine begins
 * evaluating them. Nothing here is shown to a user until a human approves it.
 */

interface Pending {
  id: string; name: string; type: string;
  interactions: string[]; contraindications: string[]; flags: string[]; ruleCount: number;
}

export default function TreatmentLibraryCMS() {
  const [pending, setPending] = useState<Pending[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string>("");

  const load = useCallback(() => {
    fetch("/api/treatments/catalog/review")
      .then(r => r.json())
      .then(j => setPending(j.pending ?? []))
      .catch(() => setPending([]));
  }, []);
  useEffect(load, [load]);

  const approve = async (id: string) => {
    setBusy(id);
    await fetch("/api/treatments/catalog/review", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ catalogId: id }),
    });
    setBusy(null);
    load();
  };

  const backfill = async () => {
    setBusy("__all__"); setNote("Enriching the catalog from authoritative sources…");
    const r = await fetch("/api/treatments/catalog/enrich", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }),
    });
    const j = await r.json();
    setNote(j.error ? `Error: ${j.error}` : `Enriched ${j.enriched}/${j.total} entries — review below.`);
    setBusy(null); load();
  };

  return (
    <div className="cms-card">
      <div className="cms-head" style={{ display: "flex", justifyContent: "flex-end" }}>
        <button className="btn-secondary" onClick={backfill} disabled={busy === "__all__"}>
          {busy === "__all__" ? "Enriching…" : "Enrich unfilled"}
        </button>
      </div>

      <p className="label" style={{ margin: "8px 0 16px" }}>
        LLM-seeded drug interactions, contraindications, and allergy/safety flags grounded in public sources
        (RxNorm, OpenFDA, DailyMed, SIDER, DDInter). <strong>Advisory only.</strong> Items are inert until you
        approve them — only approved entries drive the "!" flags on Treatments &amp; Health Chapters.
      </p>
      {note && <p className="label" style={{ marginBottom: 12 }}>{note}</p>}

      {pending === null && <p className="label">Loading…</p>}
      {pending?.length === 0 && <p className="label">Nothing awaiting review. Use “Enrich unfilled” to seed the catalog.</p>}

      <div className="cms-list">
        {pending?.map(p => (
          <div key={p.id} className="cms-row" style={{ display: "block", padding: "14px 16px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <strong>{p.name}</strong>
              <button className="btn-primary" onClick={() => approve(p.id)} disabled={busy === p.id}>
                {busy === p.id ? "Approving…" : "Approve"}
              </button>
            </div>
            <div className="label" style={{ marginTop: 8, display: "grid", gap: 4 }}>
              {p.flags.length > 0 && <div><span className="muted">Flags:</span> {p.flags.join(", ")}</div>}
              {p.interactions.length > 0 && <div><span className="muted">Interactions:</span> {p.interactions.join(", ")}</div>}
              {p.contraindications.length > 0 && <div><span className="muted">Contraindications:</span> {p.contraindications.join("; ")}</div>}
              <div className="muted">{p.ruleCount} condition rule{p.ruleCount === 1 ? "" : "s"}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
