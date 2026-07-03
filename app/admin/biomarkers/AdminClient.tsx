"use client";

import { useState } from "react";
import type { PendingBiomarker, EnrichedProposal } from "@/lib/biomarkerEnrich";
import styles from "./admin.module.css";

interface Props {
  initialItems: PendingBiomarker[];
}

export default function AdminClient({ initialItems }: Props) {
  const [items, setItems] = useState(initialItems);

  const pending  = items.filter(i => i.status === "pending");
  const actioned = items.filter(i => i.status !== "pending");

  async function act(id: string, action: "approve" | "reject") {
    setItems(prev => prev.map(i => i.id === id ? { ...i, status: action === "approve" ? "approved" : "rejected" } : i));
    await fetch("/api/admin/biomarkers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action }),
    });
  }

  if (items.length === 0) {
    return (
      <div className={styles.empty}>
        <p>No pending biomarkers.</p>
        <p className={styles.hint}>New biomarkers from uploaded reports will appear here for review.</p>
      </div>
    );
  }

  return (
    <div className={styles.wrap}>
      {pending.length > 0 && (
        <section>
          <h2 className={styles.sectionHead}>Pending review <span className={styles.badge}>{pending.length}</span></h2>
          <div className={styles.cards}>
            {pending.map(item => (
              <PendingCard key={item.id} item={item} onAct={act} />
            ))}
          </div>
        </section>
      )}

      {actioned.length > 0 && (
        <section>
          <h2 className={styles.sectionHead}>Reviewed</h2>
          <div className={styles.cards}>
            {actioned.map(item => (
              <ActionedCard key={item.id} item={item} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function PendingCard({
  item,
  onAct,
}: {
  item: PendingBiomarker;
  onAct: (id: string, action: "approve" | "reject") => void;
}) {
  const p: EnrichedProposal = item.proposed;
  const [acting, setActing] = useState(false);

  async function handle(action: "approve" | "reject") {
    setActing(true);
    await onAct(item.id, action);
  }

  const hasFuzzy = !!p.fuzzyMatch;

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <div>
          <span className={styles.rawName}>{item.raw_name}</span>
          {item.unit && <span className={styles.unit}>{item.unit}</span>}
        </div>
        <span className={`${styles.pill} ${styles.pending}`}>pending</span>
      </div>

      {hasFuzzy && (
        <div className={styles.fuzzyWarn}>
          <strong>Possible duplicate:</strong> close match found — <em>{p.fuzzyMatch!.name}</em> (edit distance {p.fuzzyMatch!.distance}). Consider rejecting and using the existing biomarker instead.
        </div>
      )}

      <div className={styles.proposed}>
        <h3>Claude-proposed metadata</h3>
        <table className={styles.meta}>
          <tbody>
            <tr><td>Canonical name</td><td><strong>{p.canonicalName}</strong></td></tr>
            <tr><td>Category</td><td>{p.categoryId}</td></tr>
            <tr><td>Description</td><td>{p.description}</td></tr>
            <tr><td>Unit</td><td>{p.unit || "—"}</td></tr>
            <tr><td>Phase-dependent</td><td>{p.phaseDependent ? "Yes" : "No"}</td></tr>
            <tr><td>Gender-dependent</td><td>{p.genderDependent ? "Yes" : "No"}</td></tr>
            <tr>
              <td>Reference range</td>
              <td>
                {p.refText ??
                  (p.refMin != null || p.refMax != null
                    ? `${p.refMin ?? "?"} – ${p.refMax ?? "?"} ${p.unit}`
                    : "—")}
              </td>
            </tr>
            {(p.optimalMin != null || p.optimalMax != null) && (
              <tr>
                <td>Optimal range</td>
                <td>{p.optimalMin ?? "?"} – {p.optimalMax ?? "?"} {p.unit}</td>
              </tr>
            )}
            <tr><td>Source</td><td className={styles.source}>{p.source || "—"}</td></tr>
          </tbody>
        </table>
      </div>

      <div className={styles.cardFooter}>
        <span className={styles.ts}>{new Date(item.created_at).toLocaleDateString()}</span>
        <div className={styles.actions}>
          <button
            className={styles.rejectBtn}
            disabled={acting}
            onClick={() => handle("reject")}
          >
            Reject
          </button>
          <button
            className={styles.approveBtn}
            disabled={acting}
            onClick={() => handle("approve")}
          >
            Approve
          </button>
        </div>
      </div>
    </div>
  );
}

function ActionedCard({ item }: { item: PendingBiomarker }) {
  return (
    <div className={`${styles.card} ${styles.actioned}`}>
      <div className={styles.cardHeader}>
        <div>
          <span className={styles.rawName}>{item.raw_name}</span>
          {item.unit && <span className={styles.unit}>{item.unit}</span>}
        </div>
        <span className={`${styles.pill} ${item.status === "approved" ? styles.approved : styles.rejected}`}>
          {item.status}
        </span>
      </div>
      <p className={styles.proposedName}>{item.proposed.canonicalName} · {item.proposed.categoryId}</p>
    </div>
  );
}
