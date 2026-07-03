"use client";

/**
 * EggRetrievalSummary — Retrieval completion card.
 *
 * Displays the structured egg retrieval outcome with blastocyst grading,
 * next steps, and validation warnings. Adapted from EggRetrievalResultsOption1
 * in the design prototype.
 */

import React from "react";
import type { RetrievalOutcome } from "@/lib/db";
import { getRetrievalDisplayState, formatBlastocystLabel } from "@/lib/ivfRetrievalUtils";
import IvfIcon from "./IvfIcon";

interface EggRetrievalSummaryProps {
  outcome: RetrievalOutcome;
  onEdit: () => void;
}

export default function EggRetrievalSummary({ outcome, onEdit }: EggRetrievalSummaryProps) {
  const ds = getRetrievalDisplayState(outcome);

  // Cancelled state — amber card, no metrics.
  if (ds.state === "cancelled") {
    return (
      <div className="card" style={{ marginTop: "24px" }}>
        <div style={{
          background: "var(--c-borderline-soft)",
          borderRadius: "10px",
          padding: "20px 24px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "16px",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <IvfIcon name="x-circle" size={18} />
            <span style={{ fontWeight: "600", fontSize: "15px" }}>Cycle Cancelled</span>
          </div>
          <button
            onClick={onEdit}
            aria-label="Edit retrieval outcome"
            style={{ background: "none", border: "none", cursor: "pointer", padding: "4px" }}
          >
            <IvfIcon name="pencil" size={16} />
          </button>
        </div>
        {outcome.outcome_notes && (
          <p style={{ color: "var(--ink-2)", fontSize: "13px", marginTop: "12px" }}>
            {outcome.outcome_notes}
          </p>
        )}
      </div>
    );
  }

  const formatMetric = (val: number | null) =>
    val == null ? <span style={{ color: "var(--ink-4)", fontFamily: "var(--font-serif)" }}>—</span> : val;

  return (
    <div className="card" style={{ marginTop: "24px" }}>
      {/* Header row */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px", marginBottom: "20px" }}>
        <div>
          <h3 style={{ fontFamily: "var(--font-serif)", fontSize: "22px", margin: "0 0 4px" }}>
            Egg Retrieval Complete
          </h3>
          <p style={{ color: "var(--ink-3)", fontSize: "13px", margin: 0 }}>
            {outcome.retrieval_date
              ? new Date(outcome.retrieval_date + "T00:00:00").toLocaleDateString("en-US", {
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                })
              : <span style={{ color: "var(--ink-4)" }}>Date not recorded</span>
            }
          </p>
          {outcome.outcome_notes && (
            <p style={{ color: "var(--ink-2)", fontSize: "13px", marginTop: "6px" }}>
              {outcome.outcome_notes}
            </p>
          )}
        </div>
        <button
          onClick={onEdit}
          aria-label="Edit retrieval outcome"
          style={{ background: "none", border: "none", cursor: "pointer", padding: "4px", flexShrink: 0 }}
        >
          <IvfIcon name="pencil" size={16} />
        </button>
      </div>

      {/* Validation warnings */}
      {ds.warnings.length > 0 && (
        <div style={{ marginBottom: "16px" }}>
          {ds.warnings.map((w, i) => (
            <div key={i} style={{
              background: "var(--c-borderline-soft)",
              borderLeft: "3px solid var(--c-borderline)",
              borderRadius: "6px",
              padding: "8px 12px",
              fontSize: "12px",
              color: "var(--ink-2)",
              marginBottom: "6px",
            }}>
              ⚠ {w.message}
            </div>
          ))}
        </div>
      )}

      {/* 3-column metric grid */}
      <div style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, 1fr)",
        gap: "12px",
        marginBottom: "24px",
      }}>
        {/* Eggs Retrieved */}
        <div style={{
          background: "var(--surface-2)",
          borderRadius: "12px",
          padding: "20px 16px",
          textAlign: "center",
        }}>
          <div style={{
            fontFamily: "var(--font-serif)",
            fontSize: "48px",
            lineHeight: 1,
            marginBottom: "6px",
          }}>
            {formatMetric(ds.eggsRetrieved)}
          </div>
          <div style={{ fontSize: "12px", color: "var(--ink-3)", fontWeight: "500" }}>
            Eggs Retrieved
          </div>
        </div>

        {/* Mature (MII) */}
        <div style={{
          background: "var(--c-optimal-soft)",
          borderRadius: "12px",
          padding: "20px 16px",
          textAlign: "center",
        }}>
          <div style={{
            fontFamily: "var(--font-serif)",
            fontSize: "48px",
            lineHeight: 1,
            marginBottom: "6px",
          }}>
            {formatMetric(ds.eggsMature)}
          </div>
          <div style={{ fontSize: "12px", color: "var(--ink-3)", fontWeight: "500" }}>
            Mature (MII)
          </div>
        </div>

        {/* Fertilized (2PN) */}
        <div style={{
          background: "var(--c-borderline-soft)",
          borderRadius: "12px",
          padding: "20px 16px",
          textAlign: "center",
        }}>
          <div style={{
            fontFamily: "var(--font-serif)",
            fontSize: "48px",
            lineHeight: 1,
            marginBottom: "6px",
          }}>
            {formatMetric(ds.eggsFertilized)}
          </div>
          <div style={{ fontSize: "12px", color: "var(--ink-3)", fontWeight: "500" }}>
            Fertilized (2PN)
          </div>
        </div>
      </div>

      {/* Blastocyst section */}
      {ds.showBlastocysts && (
        <div style={{ marginBottom: "20px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "12px" }}>
            <IvfIcon name="dna" size={14} />
            <span style={{ fontSize: "13px", fontWeight: "600", color: "var(--ink)" }}>
              Blastocysts — {ds.totalBlastocysts} total
            </span>
            {outcome.pgt_a_done === 1 && outcome.euploid_count != null && (
              <span style={{
                marginLeft: "8px",
                background: "var(--c-optimal-soft)",
                borderRadius: "12px",
                padding: "2px 8px",
                fontSize: "11px",
                color: "var(--c-optimal)",
                fontWeight: "500",
              }}>
                {outcome.euploid_count} euploid (PGT-A)
              </span>
            )}
          </div>
          {/* Group by day */}
          {Object.keys(ds.blastocystsByDay)
            .map(Number)
            .sort((a, b) => a - b)
            .map(day => (
              <div key={day} style={{ marginBottom: "10px" }}>
                <div style={{ fontSize: "11px", color: "var(--ink-3)", marginBottom: "6px", fontWeight: "500" }}>
                  Day {day}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                  {ds.blastocystsByDay[day].map((entry, i) => (
                    <span key={i} style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--hair)",
                      borderRadius: "8px",
                      padding: "4px 10px",
                      fontSize: "13px",
                      fontFamily: "var(--font-serif)",
                      color: "var(--ink)",
                    }}>
                      {formatBlastocystLabel(entry)}
                    </span>
                  ))}
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Next Steps section */}
      {ds.showNextSteps && (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "10px" }}>
            <IvfIcon name="clipboard" size={14} />
            <span style={{ fontSize: "13px", fontWeight: "600", color: "var(--ink)" }}>
              Next Steps
            </span>
          </div>
          <ul style={{ margin: 0, paddingLeft: "20px" }}>
            {outcome.discussion_points.map((point, i) => (
              <li key={i} style={{ fontSize: "13px", color: "var(--ink-2)", marginBottom: "4px" }}>
                {point}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
