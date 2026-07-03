"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { VaccineDoseExtraction } from "@/lib/vaccineTypes";

interface Vaccine { id: string; name: string; abbr: string | null; }

function ReviewInner() {
  const router = useRouter();
  const params = useSearchParams();
  const fileHash = params.get("fileHash");
  const rawDoses = params.get("doses");

  const [vaccines, setVaccines] = useState<Vaccine[]>([]);
  const [rows, setRows] = useState<(VaccineDoseExtraction & { confirmed: boolean })[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // Load vaccine catalog for the select dropdown
    fetch("/api/vaccinations").then(r => r.json()).then(d => {
      setVaccines((d.vaccines ?? []) as Vaccine[]);
    });
    // Parse extracted doses from URL
    try {
      const extracted: VaccineDoseExtraction[] = JSON.parse(rawDoses ?? "[]");
      setRows(extracted.map(d => ({ ...d, confirmed: true })));
    } catch {
      setRows([]);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const addRow = () => setRows(prev => [...prev, {
    vaccineName: "", vaccineId: null, doseNum: null, date: null,
    brand: null, lotNumber: null, provider: null, site: null,
    confidence: 1, flagged: [], confirmed: true,
  }]);

  const update = <K extends keyof VaccineDoseExtraction>(i: number, key: K, val: VaccineDoseExtraction[K]) => {
    setRows(prev => prev.map((r, idx) => idx === i ? { ...r, [key]: val } : r));
  };

  const remove = (i: number) => setRows(prev => prev.filter((_, idx) => idx !== i));

  const needsReview = rows.filter(r => r.flagged.length > 0 || !r.date || !r.vaccineId);

  const confirm = async () => {
    setSaving(true);
    for (const row of rows.filter(r => r.confirmed)) {
      if (!row.vaccineId || !row.date) continue;
      await fetch("/api/vaccinations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "dose",
          vaccine_id: row.vaccineId,
          date: row.date,
          dose_num: row.doseNum ?? null,
          brand: row.brand ?? null,
          location: row.site ?? null,
          lot_number: row.lotNumber ?? null,
          provider: row.provider ?? null,
          file_hash: fileHash ?? null,
        }),
      });
    }
    setSaving(false);
    router.push("/treatments");
  };

  return (
    <div className="view">
      <div className="page-header" style={{ marginBottom: 28 }}>
        <h1 className="display page-title">Review extracted doses</h1>
        {needsReview.length > 0 && (
          <p className="page-sub" style={{ color: "var(--c-borderline)" }}>
            {needsReview.length} dose{needsReview.length !== 1 ? "s" : ""} need{needsReview.length === 1 ? "s" : ""} review — fields highlighted in amber
          </p>
        )}
      </div>

      <div className="card" style={{ overflowX: "auto", marginBottom: 24 }}>
        <table className="history-table vax-review-table" style={{ width: "100%" }}>
          <thead>
            <tr>
              <th>Vaccine</th>
              <th>Date</th>
              <th>Dose #</th>
              <th>Brand</th>
              <th>Site</th>
              <th>Lot #</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={7} style={{ textAlign: "center", color: "var(--ink-3)", padding: "32px" }}>No doses extracted. Add one manually below.</td></tr>
            )}
            {rows.map((row, i) => {
              const flag = (k: string) => row.flagged.includes(k);
              const needsRow = !row.date || !row.vaccineId || row.flagged.length > 0;
              return (
                <tr key={i} className={needsRow ? "needs-review" : ""}>
                  <td>
                    <select
                      className={`vax-input${flag("vaccineName") ? " flagged" : ""}`}
                      value={row.vaccineId ?? ""}
                      onChange={e => update(i, "vaccineId", e.target.value || null)}
                    >
                      <option value="">— Select vaccine —</option>
                      {vaccines.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>
                  </td>
                  <td>
                    <input
                      className={`vax-input${flag("date") ? " flagged" : ""}`}
                      type="date"
                      value={row.date ?? ""}
                      onChange={e => update(i, "date", e.target.value || null)}
                    />
                  </td>
                  <td>
                    <input
                      className="vax-input narrow"
                      type="number"
                      min={1}
                      value={row.doseNum ?? ""}
                      onChange={e => update(i, "doseNum", e.target.value ? Number(e.target.value) : null)}
                    />
                  </td>
                  <td>
                    <input
                      className="vax-input"
                      value={row.brand ?? ""}
                      placeholder="Brand"
                      onChange={e => update(i, "brand", e.target.value || null)}
                    />
                  </td>
                  <td>
                    <input
                      className="vax-input"
                      value={row.site ?? ""}
                      placeholder="e.g. left arm"
                      onChange={e => update(i, "site", e.target.value || null)}
                    />
                  </td>
                  <td>
                    <input
                      className="vax-input"
                      value={row.lotNumber ?? ""}
                      placeholder="Lot #"
                      onChange={e => update(i, "lotNumber", e.target.value || null)}
                    />
                  </td>
                  <td>
                    <button className="vax-discard" onClick={() => remove(i)}>Remove</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <button className="pill-btn ghost" onClick={addRow}>+ Add row</button>
        <div style={{ display: "flex", gap: 10 }}>
          <button className="pill-btn ghost" onClick={() => router.push("/treatments")}>Cancel</button>
          <button
            className="pill-btn"
            disabled={saving || rows.filter(r => r.confirmed).length === 0}
            onClick={confirm}
          >
            {saving ? "Saving…" : `Confirm & save ${rows.filter(r => r.confirmed && r.vaccineId && r.date).length} dose${rows.filter(r => r.confirmed && r.vaccineId && r.date).length !== 1 ? "s" : ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function VaxReviewPage() {
  return (
    <Suspense fallback={<div className="view"><p style={{ color: "var(--ink-3)" }}>Loading…</p></div>}>
      <ReviewInner />
    </Suspense>
  );
}
