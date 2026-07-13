"use client";

import { useState, useEffect, useCallback } from "react";
import { TreatmentIcon } from "@/components/ui/TreatmentIcon";
import { ADDABLE_TYPES, type TreatmentType } from "@/lib/treatmentTypes";
import type { ExplorationView } from "@/lib/treatmentExplorerTypes";

/**
 * "Treatments you're considering" — the Treatment Explorer alert band at the
 * top of /treatments (Claude Design export). One status pill per candidate
 * card: Researching… (spinner, run_status=running) → Review + "Open report →"
 * (complete) → Failed + Retry (error). Candidates are NOT treatment records —
 * only status="explored" rows show in the band; "Save this check" archives a
 * row into the Exploration history section; converted rows leave entirely.
 *
 * State lives in useExplorations (one fetch + one poll, shared by the band and
 * the ExplorationHistory section in TreatmentsClient).
 */

const POLL_MS = 5000;

export function typeLabel(t: string): string {
  return ADDABLE_TYPES.find(a => a.type === t)?.label ?? t.charAt(0).toUpperCase() + t.slice(1);
}

/** Fetches + polls the exploration list. Polls every 5s while any candidate is
 *  still researching so band cards flip without a reload. */
export function useExplorations(): {
  candidates: ExplorationView[];
  archived: ExplorationView[];
  retry: (id: string) => Promise<void>;
  refresh: () => void;
} {
  const [rows, setRows] = useState<ExplorationView[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/treatments/explore");
      const j = await r.json() as { explorations?: ExplorationView[] };
      setRows(j.explorations ?? []);
    } catch { /* transient — next poll retries */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  const candidates = rows.filter(r => r.status === "explored");
  const researching = candidates.filter(r => r.run_status === "running").length;

  useEffect(() => {
    if (researching === 0) return;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [researching, load]);

  const retry = useCallback(async (id: string) => {
    setRows(prev => prev.map(r => r.id === id ? { ...r, run_status: "running" } : r));
    try {
      await fetch(`/api/treatments/explore/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rerun" }),
      });
    } finally { load(); }
  }, [load]);

  return {
    candidates,
    archived: rows.filter(r => r.status === "archived"),
    retry,
    refresh: load,
  };
}

const RetryIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" /><polyline points="21 3 21 9 15 9" />
  </svg>
);

export function ExploreBand({ candidates, onOpenReport, onRetry }: {
  candidates: ExplorationView[];
  onOpenReport: (exploration: ExplorationView) => void;
  onRetry: (id: string) => void;
}) {
  const researching = candidates.filter(r => r.run_status === "running").length;
  if (candidates.length === 0) return null;

  return (
    <div className="alert-banner">
      <div className="alert-banner-head">
        <div className="tx-history-title">Treatments you&apos;re considering</div>
        <div className="tx-history-sub">
          {candidates.length} candidate{candidates.length !== 1 ? "s" : ""} · not part of your record
          {researching > 0 && ` · ${researching} researching`}
        </div>
      </div>
      <div className="alert-banner-cards">
        {candidates.map(c => (
          <CandidateCard key={c.id} c={c} onOpen={() => onOpenReport(c)} onRetry={() => onRetry(c.id)} />
        ))}
      </div>
    </div>
  );
}

function CandidateCard({ c, onOpen, onRetry }: {
  c: ExplorationView; onOpen: () => void; onRetry: () => void;
}) {
  const glyph = (
    <span className="tx-glyph">
      <TreatmentIcon type={c.proposed.type as TreatmentType} size={16} />
    </span>
  );
  const name = <span className="txc-cand-name">{c.proposed.name}</span>;
  const meta = <span className="txc-saved-meta">{typeLabel(c.proposed.type)}</span>;

  if (c.run_status === "running") {
    return (
      <div className="txc-cand is-pending">
        <div className="txc-cand-top">
          {glyph}{name}
          <span className="status-pill pill-researching"><span className="txc-saved-spin" aria-hidden />Researching…</span>
        </div>
        <div className="txc-cand-bot">{meta}<span className="txc-saved-open">Analyzing your record…</span></div>
      </div>
    );
  }
  if (c.run_status === "error") {
    return (
      <div className="txc-cand is-failed">
        <div className="txc-cand-top">
          {glyph}{name}
          <span className="status-pill pill-failed">Failed</span>
        </div>
        <div className="txc-cand-bot">
          {meta}
          <button className="txc-retry" title="Retry research" onClick={onRetry}><RetryIcon />Retry</button>
        </div>
      </div>
    );
  }
  return (
    <button className="txc-cand" onClick={onOpen}>
      <div className="txc-cand-top">
        {glyph}{name}
        <span className="status-pill pill-review">Review</span>
      </div>
      <div className="txc-cand-bot">{meta}<span className="txc-saved-open">Open report →</span></div>
    </button>
  );
}
