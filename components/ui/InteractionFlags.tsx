"use client";
// Workstream A/F — shared UI for interaction/contraindication flags (Tier-1).
// Reuses the vaccine banner palette (.vax-banner block/caution/encourage/info).
import { useState } from "react";
import type { InteractionFlag, InteractionSeverity, EndpointType } from "@/lib/interactionTypes";
import { isAttentionSeverity } from "@/lib/interactionTypes";

/** Any non-dismissed contra/warning flag → the row gets a red "!" + ATTENTION pill. */
export function hasAttention(flags: InteractionFlag[] | undefined): boolean {
  return !!flags && flags.some(f => !f.dismissed && isAttentionSeverity(f.severity));
}

const BANNER_CLASS: Record<InteractionSeverity, string> = {
  contra: "block", warning: "block", caution: "caution", encourage: "encourage", info: "info",
};
const TITLE: Record<InteractionSeverity, string> = {
  contra: "Contraindicated", warning: "Interaction", caution: "Caution", encourage: "Recommended", info: "Note",
};
const MARK: Record<InteractionSeverity, string> = {
  contra: "!", warning: "!", caution: "!", encourage: "→", info: "•",
};

/** Red "!" + ATTENTION pill for list rows. */
export function AttentionPill() {
  return <span className="status-pill status-atrisk tx-attention" title="Needs attention">! Attention</span>;
}

export interface CatalogProfileData {
  sideEffects: string[]; interactions: string[]; contraindications: string[]; flags: string[];
}

/** True when the profile has anything worth showing in the collapsed section. */
export function hasCatalogProfile(p: CatalogProfileData | null | undefined): boolean {
  return !!p && (p.sideEffects.length + p.interactions.length + p.contraindications.length > 0);
}

/**
 * The drug's known reference profile from the curated catalog (expected side
 * effects, interactions, general contraindications). General reference — NOT
 * personalised to the user's record (the personalised contraindication shows as
 * a banner at the top of the drawer). Designed to sit inside a collapsed
 * accordion, so it has no heading of its own. Advisory only.
 */
export function CatalogProfile({ profile, reportedSideEffects }: {
  profile: CatalogProfileData | null | undefined;
  reportedSideEffects?: string[];
}) {
  if (!profile) return null;
  const { sideEffects, interactions, contraindications } = profile;
  const reported = reportedSideEffects ?? [];
  if (sideEffects.length + interactions.length + contraindications.length + reported.length === 0) return null;
  return (
    <div className="catalog-profile">
      {(sideEffects.length > 0 || reported.length > 0) && (
        <div className="cp-cols">
          {sideEffects.length > 0 && (
            <div className="cp-block">
              <span className="cp-h">Expected side effects</span>
              <ul className="cp-list">{sideEffects.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </div>
          )}
          {reported.length > 0 && (
            <div className="cp-block">
              <span className="cp-h">You reported</span>
              <ul className="cp-list">{reported.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </div>
          )}
        </div>
      )}
      {interactions.length > 0 && (
        <div className="cp-block">
          <span className="cp-h">Interacts with</span>
          <div className="cp-tags">{interactions.map((t, i) => <span key={i} className="cp-tag">{t}</span>)}</div>
        </div>
      )}
      {contraindications.length > 0 && (
        <div className="cp-block">
          <span className="cp-h">Contraindicated in</span>
          <ul className="cp-list">{contraindications.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </div>
      )}
      <p className="cp-note">Advisory, from public drug references — not personalised to your record. Discuss with your doctor.</p>
    </div>
  );
}

const RANK: Record<InteractionSeverity, number> = { contra: 5, warning: 4, caution: 3, encourage: 2, info: 1 };

/** True when `label` merely echoes the message (equal, or either contains the other) —
 *  used to drop a redundant counterpart tag so the advisory isn't printed twice. */
function isRedundant(label: string, message: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/[—–-]/g, "-").trim();
  const a = norm(label), b = norm(message);
  if (!a) return true;
  return a === b || b.includes(a) || a.includes(b);
}

/**
 * Banner list for a drawer. Each flag is a two-endpoint edge; we label the
 * OTHER side as the counterpart relative to (selfType, selfId).
 *
 * When `onDismiss` is provided (the treatment drawer), each banner gets a
 * "Doesn't apply to me" control → inline confirm + optional reason. Dismissed
 * flags (marked server-side, or optimistically here) drop out of the banner list
 * and collect in a reversible "Dismissed warnings" section. Dismissal is
 * presentation-only — the engine still treats the contraindication as real.
 */
export function InteractionBanners({ flags, selfType, selfId, onDismiss, onRestore }: {
  flags: InteractionFlag[] | undefined;
  selfType: EndpointType;
  selfId: string;
  onDismiss?: (flag: InteractionFlag, reason: string) => void | Promise<void>;
  onRestore?: (flag: InteractionFlag) => void | Promise<void>;
}) {
  const [pendingDismiss, setPendingDismiss] = useState<Set<string>>(new Set());
  const [pendingRestore, setPendingRestore] = useState<Set<string>>(new Set());
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [showDismissed, setShowDismissed] = useState(false);

  if (!flags || flags.length === 0) return null;

  // Effective dismissed state = server mark ∪ optimistic pending, minus optimistic restores.
  const isDismissed = (f: InteractionFlag) => pendingDismiss.has(f.id) || (!!f.dismissed && !pendingRestore.has(f.id));
  const counterpartOf = (f: InteractionFlag) => (f.a.type === selfType && f.a.id === selfId ? f.b : f.a);

  const active = flags.filter(f => !isDismissed(f)).sort((a, b) => RANK[b.severity] - RANK[a.severity]);
  const dismissed = flags.filter(isDismissed);

  const doDismiss = (f: InteractionFlag) => {
    setPendingDismiss(s => new Set(s).add(f.id));
    setConfirmingId(null);
    const r = reason;
    setReason("");
    void onDismiss?.(f, r);
  };
  const doRestore = (f: InteractionFlag) => {
    setPendingRestore(s => new Set(s).add(f.id));
    setPendingDismiss(s => { const n = new Set(s); n.delete(f.id); return n; });
    void onRestore?.(f);
  };

  if (active.length === 0 && !(onDismiss && dismissed.length > 0)) return null;

  return (
    <div className="interaction-banners">
      {active.map(f => {
        const counterpart = counterpartOf(f);
        // The tag is meant to be the OTHER entity's short label. Some rule-derived
        // flags set that label to the full advisory, which then duplicates the
        // message below — suppress the tag when it echoes the message.
        const showTag = counterpart.label && !isRedundant(counterpart.label, f.message);
        return (
          <div key={f.id} className={`vax-banner ${BANNER_CLASS[f.severity]}`} style={{ marginBottom: 10 }}>
            <div className="vax-banner-mark">{MARK[f.severity]}</div>
            <div className="vax-banner-body">
              <div className="vax-banner-head">
                <span className="vax-banner-title">{TITLE[f.severity]}</span>
                {showTag && <span className="vax-banner-tag muted">{counterpart.label}</span>}
                {onDismiss && confirmingId !== f.id && (
                  <button type="button" className="vax-banner-dismiss" onClick={() => { setConfirmingId(f.id); setReason(""); }}>
                    Doesn&apos;t apply to me
                  </button>
                )}
              </div>
              <p className="vax-banner-msg">{f.message}</p>
              {onDismiss && confirmingId === f.id && (
                <div className="flag-dismiss-confirm">
                  <span className="flag-dismiss-q">You&apos;re saying this doesn&apos;t apply to you — dismiss this warning?</span>
                  <input className="flag-dismiss-reason" placeholder="reason (optional)" value={reason}
                    onChange={e => setReason(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") doDismiss(f); if (e.key === "Escape") setConfirmingId(null); }} />
                  <div className="flag-dismiss-actions">
                    <button type="button" className="flag-dismiss-cancel" onClick={() => setConfirmingId(null)}>Cancel</button>
                    <button type="button" className="flag-dismiss-go" onClick={() => doDismiss(f)}>Dismiss</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}

      {onDismiss && dismissed.length > 0 && (
        <div className="flags-dismissed">
          <button type="button" className="flags-dismissed-toggle" onClick={() => setShowDismissed(v => !v)}>
            Dismissed warnings ({dismissed.length}) · {showDismissed ? "Hide" : "Show"}
          </button>
          {showDismissed && (
            <div className="flags-dismissed-list">
              {dismissed.map(f => (
                <div key={f.id} className="flags-dismissed-row">
                  <span className="flags-dismissed-msg">{f.message}</span>
                  <button type="button" className="flags-dismissed-restore" onClick={() => doRestore(f)}>Restore</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
