// Workstream A/F — shared UI for interaction/contraindication flags (Tier-1).
// Reuses the vaccine banner palette (.vax-banner block/caution/encourage/info).
import type { InteractionFlag, InteractionSeverity, EndpointType } from "@/lib/interactionTypes";
import { isAttentionSeverity } from "@/lib/interactionTypes";

/** Any contra/warning flag → the row gets a red "!" + ATTENTION pill. */
export function hasAttention(flags: InteractionFlag[] | undefined): boolean {
  return !!flags && flags.some(f => isAttentionSeverity(f.severity));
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

/**
 * Banner list for a drawer. Each flag is a two-endpoint edge; we label the
 * OTHER side as the counterpart relative to (selfType, selfId).
 */
export function InteractionBanners({ flags, selfType, selfId }: {
  flags: InteractionFlag[] | undefined;
  selfType: EndpointType;
  selfId: string;
}) {
  if (!flags || flags.length === 0) return null;
  // Show the most serious first.
  const rank: Record<InteractionSeverity, number> = { contra: 5, warning: 4, caution: 3, encourage: 2, info: 1 };
  const sorted = [...flags].sort((a, b) => rank[b.severity] - rank[a.severity]);
  return (
    <div className="interaction-banners">
      {sorted.map(f => {
        const counterpart = f.a.type === selfType && f.a.id === selfId ? f.b : f.a;
        return (
          <div key={f.id} className={`vax-banner ${BANNER_CLASS[f.severity]}`} style={{ marginBottom: 10 }}>
            <div className="vax-banner-mark">{MARK[f.severity]}</div>
            <div className="vax-banner-body">
              <div className="vax-banner-head">
                <span className="vax-banner-title">{TITLE[f.severity]}</span>
                <span className="vax-banner-tag muted">{counterpart.label}</span>
              </div>
              <p className="vax-banner-msg">{f.message}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
