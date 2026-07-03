"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import type { IvfCycle, StimDayRow, RetrievalOutcome } from "@/lib/db";
import type { StimExtractResult } from "@/lib/ivfExtract";
import IvfIcon from "@/components/ivf/IvfIcon";
import CycleCreateModal from "@/components/ivf/CycleCreateModal";
import StimTable from "@/components/ivf/StimTable";
import DayEntryModal from "@/components/ivf/DayEntryModal";
import StimDocUpload from "@/components/ivf/StimDocUpload";
import StimExtractReview from "@/components/ivf/StimExtractReview";
import StimChart from "@/components/charts/StimChart";
import EggRetrievalSummary from "@/components/ivf/EggRetrievalSummary";
import RetrievalOutcomeModal from "@/components/ivf/RetrievalOutcomeModal";
import CycleFinancials from "@/components/ivf/CycleFinancials";

const MAX_COMPARISON_CYCLES = 3; // max additional cycles on chart (4 total)

interface Props {
  initialCycles: IvfCycle[];
}

export default function IvfClient({ initialCycles }: Props) {
  const searchParams = useSearchParams();
  const targetCycleId = searchParams.get("cycle");

  const [cycles, setCycles] = useState<IvfCycle[]>(initialCycles);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    // Honor ?cycle= deep-link from biomarker trend chart navigation
    if (targetCycleId && initialCycles.some(c => c.id === targetCycleId)) return targetCycleId;
    return initialCycles.find(c => c.status === "active")?.id ?? initialCycles[0]?.id ?? null;
  });
  const [days, setDays] = useState<StimDayRow[]>([]);
  const [loadingDays, setLoadingDays] = useState(false);
  const [outcome, setOutcome] = useState<RetrievalOutcome | null>(null);
  const [showOutcomeModal, setShowOutcomeModal] = useState(false);
  const [comparisonSeries, setComparisonSeries] = useState<Array<{ days: StimDayRow[]; cycle: IvfCycle }>>([]);
  const [showComparePicker, setShowComparePicker] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [dayModalDate, setDayModalDate] = useState<string | null>(null);
  const [extractedData, setExtractedData] = useState<StimExtractResult | null>(null);
  const [showExtractReview, setShowExtractReview] = useState(false);
  const [piiWarning, setPiiWarning] = useState<string[] | null>(null);

  const selectedCycle = cycles.find(c => c.id === selectedId) ?? null;

  // ── Load days + outcome whenever cycle selection changes ──────────────────
  const loadDays = useCallback(async (cycleId: string) => {
    setLoadingDays(true);
    try {
      const [daysRes, outcomeRes] = await Promise.all([
        fetch(`/api/ivf/cycles/${cycleId}/days`),
        fetch(`/api/ivf/cycles/${cycleId}/retrieval`),
      ]);
      if (daysRes.ok) {
        const data = await daysRes.json();
        setDays(data.days ?? []);
      }
      if (outcomeRes.ok) {
        const data = await outcomeRes.json();
        setOutcome(data.outcome ?? null);
      } else {
        setOutcome(null);
      }
    } finally {
      setLoadingDays(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) loadDays(selectedId);
    else {
      setDays([]);
      setOutcome(null);
    }
    // Clear comparison when primary cycle changes.
    setComparisonSeries([]);
  }, [selectedId, loadDays]);

  // ── Comparison series ──────────────────────────────────────────────────────
  const addComparison = async (cycle: IvfCycle) => {
    if (comparisonSeries.length >= MAX_COMPARISON_CYCLES) return;
    if (comparisonSeries.some(s => s.cycle.id === cycle.id)) return;
    if (cycle.id === selectedId) return;

    try {
      const res = await fetch(`/api/ivf/cycles/${cycle.id}/days`);
      if (res.ok) {
        const data = await res.json();
        setComparisonSeries(prev => [...prev, { days: data.days ?? [], cycle }]);
      }
    } catch {
      // silently ignore
    }
    setShowComparePicker(false);
  };

  const removeComparison = (cycleId: string) => {
    setComparisonSeries(prev => prev.filter(s => s.cycle.id !== cycleId));
  };

  // Cycles eligible to add as comparison (not the primary, not already added).
  const comparableCycles = cycles.filter(
    c => c.id !== selectedId && !comparisonSeries.some(s => s.cycle.id === c.id)
  );

  // ── Cycle CRUD ─────────────────────────────────────────────────────────────
  const handleCycleCreated = (cycle: IvfCycle, extracted?: StimExtractResult) => {
    setCycles(prev => [cycle, ...prev]);
    setSelectedId(cycle.id);
    setShowCreateModal(false);
    if (extracted) handleExtracted(extracted);
  };

  const handleDeleteCycle = async (id: string) => {
    if (!confirm("Delete this IVF cycle and all its stim data? This cannot be undone.")) return;
    const res = await fetch(`/api/ivf/cycles/${id}`, { method: "DELETE" });
    if (res.ok) {
      setCycles(prev => prev.filter(c => c.id !== id));
      if (selectedId === id) setSelectedId(cycles.find(c => c.id !== id)?.id ?? null);
    }
  };

  // The cycle name is the timeline/chart label everywhere (C4/C5) — keep it renamable
  // so long clinic names can be shortened for the chart brackets.
  const handleRenameCycle = async (id: string, currentName: string) => {
    const name = prompt("Cycle name", currentName)?.trim();
    if (!name || name === currentName) return;
    const res = await fetch(`/api/ivf/cycles/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (res.ok) setCycles(prev => prev.map(c => c.id === id ? { ...c, name } : c));
  };

  // ── Day entry ──────────────────────────────────────────────────────────────
  const handleDaySaved = () => {
    if (selectedId) loadDays(selectedId);
    setDayModalDate(null);
  };

  // ── Document upload / extraction ──────────────────────────────────────────
  const handleExtracted = (result: StimExtractResult) => {
    if (result.piiDetected && result.piiFields?.length) {
      setPiiWarning(result.piiFields);
    }
    setExtractedData(result);
    setShowExtractReview(true);
  };

  // ── Outcome ────────────────────────────────────────────────────────────────
  const handleOutcomeSaved = (saved: RetrievalOutcome) => {
    setOutcome(saved);
    setShowOutcomeModal(false);
  };

  // ── Aggregate stim + trigger medications for financials pre-fill ──────────
  const stimMedSummaries = useMemo(() => {
    const map = new Map<string, { totalDose: number; unit: string }>();
    for (const day of days) {
      if (day.source === "none") continue;
      for (const med of day.medications) {
        if (!med.name) continue;
        const existing = map.get(med.name);
        if (existing) {
          existing.totalDose += med.dose ?? 0;
        } else {
          map.set(med.name, { totalDose: med.dose ?? 0, unit: med.unit ?? "" });
        }
      }
      const triggerMeds = day.trigger_data?.meds ?? [];
      for (const med of triggerMeds) {
        if (!med.name) continue;
        const existing = map.get(med.name);
        if (existing) {
          existing.totalDose += med.dose ?? 0;
        } else {
          map.set(med.name, { totalDose: med.dose ?? 0, unit: med.unit ?? "" });
        }
      }
    }
    return Array.from(map.entries()).map(([name, { totalDose, unit }]) => ({ name, totalDose, unit }));
  }, [days]);

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="view">

      {/* ── Page header ──────────────────────────────────────────────────────── */}
      <div className="page-head">
        <div>
          <h1 className="page-title display" style={{ fontSize: "calc(48px * var(--density))" }}>IVF Management</h1>
          <p className="page-sub">Track stimulation cycles, egg retrieval outcomes, and fertility biomarkers</p>
        </div>
        <div className="page-meta" style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          {selectedCycle?.status === "active" && (
            <span style={{ color: "var(--c-optimal)", fontWeight: "500", display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "13px" }}>
              <IvfIcon name="circleFilled" size={10} style={{ color: "var(--ink-2)" }} />
              Active cycle
            </span>
          )}
          {selectedCycle?.status === "completed" && (
            <span style={{ color: "var(--ink-3)", fontSize: "13px" }}>Completed</span>
          )}
          <button className="pill-btn" onClick={() => setShowCreateModal(true)}>
            + New Cycle
          </button>
        </div>
      </div>

      {/* ── Cycle selector ───────────────────────────────────────────────────── */}
      {cycles.length > 0 && (
        <div style={{ display: "flex", gap: "8px", marginBottom: "24px", overflowX: "auto", paddingBottom: "8px" }}>
          {cycles.map(cycle => (
            <button
              key={cycle.id}
              onClick={() => setSelectedId(cycle.id)}
              style={{
                padding: "8px 16px",
                borderRadius: "999px",
                border: "1px solid var(--hair)",
                background: selectedId === cycle.id ? "var(--ink)" : "var(--surface)",
                color: selectedId === cycle.id ? "var(--bg)" : "var(--ink)",
                cursor: "pointer",
                fontSize: "13px",
                whiteSpace: "nowrap",
                transition: "all 120ms",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                {cycle.name}
                {cycle.status === "active"
                  ? <IvfIcon name="circleFilled" size={10} style={{ color: selectedId === cycle.id ? "var(--bg)" : "var(--ink-2)" }} />
                  : cycle.status === "completed"
                    ? <IvfIcon name="check" size={12} />
                    : null
                }
              </span>
            </button>
          ))}
        </div>
      )}

      {/* ── Empty state ──────────────────────────────────────────────────────── */}
      {cycles.length === 0 && (
        <div style={{
          display: "flex", flexDirection: "column", alignItems: "center",
          justifyContent: "center", padding: "64px 32px",
          border: "1.5px dashed var(--hair)", borderRadius: "var(--rad-lg)",
          textAlign: "center", gap: "16px",
        }}>
          <p style={{ fontSize: "var(--text-xl)", fontFamily: "var(--font-serif)", color: "var(--ink-2)" }}>
            No IVF cycles yet
          </p>
          <p style={{ color: "var(--ink-3)", fontSize: "13px", maxWidth: 400 }}>
            Create your first cycle to start tracking stimulation days, follicle growth, and retrieval outcomes.
          </p>
          <button className="pill-btn" onClick={() => setShowCreateModal(true)}>
            Create your first cycle
          </button>
        </div>
      )}

      {/* ── Selected cycle ────────────────────────────────────────────────────── */}
      {selectedCycle && (
        <div>
          {/* Delete action + upload button — right-aligned toolbar */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
            <StimDocUpload
              cycleId={selectedCycle.id}
              onExtracted={handleExtracted}
              onError={(msg) => console.error("[ivf-upload]", msg)}
            />
            <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
              <button
                onClick={() => handleRenameCycle(selectedCycle.id, selectedCycle.name)}
                style={{
                  fontSize: "11px", color: "var(--ink-3)",
                  background: "none", border: "none", cursor: "pointer",
                }}
              >
                Rename cycle
              </button>
              <button
                onClick={() => handleDeleteCycle(selectedCycle.id)}
                style={{
                  fontSize: "11px", color: "var(--c-atrisk)",
                  background: "none", border: "none", cursor: "pointer", opacity: 0.7,
                }}
              >
                Delete cycle
              </button>
            </div>
          </div>

          {/* PII warning banner */}
          {piiWarning && (
            <div style={{
              background: "oklch(0.96 0.04 85 / 0.5)",
              border: "1px solid var(--c-borderline)",
              borderRadius: "var(--rad-sm)",
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 16,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "flex-start",
              gap: 12,
            }}>
              <span>
                ⚠ Possible patient identifiers detected in this document ({piiWarning.join(", ")}).
                The document was sent to Gemini for extraction — review the extracted data carefully.
              </span>
              <button
                onClick={() => setPiiWarning(null)}
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: 18, color: "var(--ink-3)", flexShrink: 0, lineHeight: 1 }}
                aria-label="Dismiss"
              >×</button>
            </div>
          )}

          {/* Stim table */}
          {loadingDays ? (
            <div style={{ padding: "32px", textAlign: "center", color: "var(--ink-3)", fontSize: "13px" }}>
              Loading…
            </div>
          ) : (
            <StimTable
              cycle={selectedCycle}
              days={days}
              onCellClick={date => setDayModalDate(date)}
            />
          )}

          {/* ── Follicle growth chart ──────────────────────────────────────────── */}
          {!loadingDays && (
            <div>
              {/* Comparison controls */}
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "8px", flexWrap: "wrap" }}>
                {comparisonSeries.map(s => (
                  <span key={s.cycle.id} style={{
                    display: "inline-flex", alignItems: "center", gap: "6px",
                    padding: "4px 10px", borderRadius: "16px",
                    border: "1px solid var(--hair)", fontSize: "12px", color: "var(--ink-2)",
                    background: "var(--surface-2)",
                  }}>
                    vs {s.cycle.name}
                    <button
                      onClick={() => removeComparison(s.cycle.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", padding: "0 0 0 2px", lineHeight: 1, color: "var(--ink-4)" }}
                    >
                      ×
                    </button>
                  </span>
                ))}

                {comparableCycles.length > 0 && comparisonSeries.length < MAX_COMPARISON_CYCLES && (
                  <div style={{ position: "relative" }}>
                    <button
                      onClick={() => setShowComparePicker(prev => !prev)}
                      style={{
                        fontSize: "12px", color: "var(--ink-3)", background: "var(--surface-2)",
                        border: "1px dashed var(--hair)", borderRadius: "16px",
                        padding: "4px 10px", cursor: "pointer",
                      }}
                    >
                      + Compare with…
                    </button>
                    {showComparePicker && (
                      <div style={{
                        position: "absolute", top: "100%", left: 0, zIndex: 50,
                        background: "var(--surface)", border: "1px solid var(--hair)",
                        borderRadius: "10px", boxShadow: "0 8px 24px rgba(0,0,0,0.1)",
                        minWidth: "180px", padding: "4px 0", marginTop: "4px",
                      }}>
                        {comparableCycles.map(c => (
                          <button
                            key={c.id}
                            onClick={() => addComparison(c)}
                            style={{
                              display: "block", width: "100%", textAlign: "left",
                              padding: "8px 14px", background: "none", border: "none",
                              cursor: "pointer", fontSize: "13px", color: "var(--ink)",
                            }}
                          >
                            {c.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <StimChart
                days={days}
                cycle={selectedCycle}
                comparisonSeries={comparisonSeries}
              />
            </div>
          )}

          {/* ── Retrieval outcome ──────────────────────────────────────────────── */}
          {!loadingDays && selectedCycle.status === "completed" && outcome && (
            <EggRetrievalSummary
              outcome={outcome}
              onEdit={() => setShowOutcomeModal(true)}
            />
          )}

          {!loadingDays && selectedCycle.status === "completed" && !outcome && (
            <div className="card" style={{ marginTop: "24px", textAlign: "center", padding: "40px 28px" }}>
              <p style={{ color: "var(--ink-3)", fontSize: "13px", marginBottom: "12px" }}>
                No retrieval outcome recorded
              </p>
              <button className="pill-btn" onClick={() => setShowOutcomeModal(true)}>
                Add retrieval results
              </button>
            </div>
          )}

          {/* ── Cycle financials ──────────────────────────────────────────────── */}
          {!loadingDays && (
            <CycleFinancials
              cycleId={selectedCycle.id}
              stimMedications={stimMedSummaries}
            />
          )}
        </div>
      )}

      {/* ── Modals ────────────────────────────────────────────────────────────── */}
      {showCreateModal && (
        <CycleCreateModal
          onClose={() => setShowCreateModal(false)}
          onCreated={handleCycleCreated}
        />
      )}

      {dayModalDate && selectedCycle && (
        <DayEntryModal
          cycle={selectedCycle}
          date={dayModalDate}
          existingDay={days.find(d => d.date === dayModalDate) ?? null}
          onClose={() => setDayModalDate(null)}
          onSaved={handleDaySaved}
        />
      )}

      {showOutcomeModal && selectedCycle && (
        <RetrievalOutcomeModal
          cycle={selectedCycle}
          existing={outcome}
          onSave={handleOutcomeSaved}
          onClose={() => setShowOutcomeModal(false)}
        />
      )}

      {showExtractReview && extractedData && selectedCycle && (
        <StimExtractReview
          cycleId={selectedCycle.id}
          extractedData={extractedData}
          existingDay={
            extractedData.date
              ? (days.find(d => d.date === extractedData.date && d.source !== "none") ?? null)
              : null
          }
          onSaved={() => {
            setShowExtractReview(false);
            setExtractedData(null);
            handleDaySaved();
          }}
          onCancel={() => {
            setShowExtractReview(false);
            setExtractedData(null);
          }}
        />
      )}
    </div>
  );
}
