import type { UnifiedInsight, BiomarkerTile, SignalTile } from "@/lib/insights";
import ActionLadder from "./ActionLadder";
import BioTile from "./BioTile";
import ExploratoryElement from "./ExploratoryElement";
import { FreshnessPill, TemporalPill } from "./FreshnessBadge";

// One card per body-system theme. Replaces PatternCard + CrossSystemInsightCard
// + RiskNarrativeCard. Regions render only when their source field is populated:
//   - biomarkerTiles → top stat grid (full-size BioTile)
//   - shortTerm      → NOW row (from Pattern)
//   - longTerm       → TRAJECTORY row with timeHorizon chip (from RiskNarrative)
//   - connection     → CONNECTION row (from CrossSystemInsight)
//   - signals        → Supporting / Protective columns of compact BioTiles
//   - actionLadder   → DO NOW / DISCUSS / RECHECK / DON'T BOTHER accordion

const CONF_LABEL: Record<UnifiedInsight["confidence"], string> = {
  strong: "Strong confidence", moderate: "Moderate confidence", weak: "Weak confidence",
};

// Stage-6 judge chip — the AI's confidence in THIS synthesis. Distinct from the
// clinical confidence badge (detectors + Critic); labelled "AI" so the two don't blur.
const JUDGE_CHIP_LABEL: Record<NonNullable<UnifiedInsight["judgeConfidence"]>, string> = {
  high: "High", moderate: "Moderate", low: "Low",
};
const JUDGE_CHIP_COLOR: Record<NonNullable<UnifiedInsight["judgeConfidence"]>, string> = {
  high: "var(--c-optimal)", moderate: "var(--c-borderline)", low: "var(--c-atrisk)",
};

const VARIANT_LABEL: Record<UnifiedInsight["variant"], string> = {
  now: "Current read", longevity: "Longevity", connection: "Connection", combined: "Combined view",
};

const PRIORITY_TONE: Record<NonNullable<UnifiedInsight["longTerm"]>["priority"], { bg: string; fg: string }> = {
  high:   { bg: "var(--c-atrisk-soft)",     fg: "var(--c-atrisk)" },
  medium: { bg: "var(--c-borderline-soft)", fg: "var(--c-borderline)" },
  low:    { bg: "var(--c-optimal-soft)",    fg: "var(--c-optimal)" },
};

interface Props {
  insight: UnifiedInsight;
  biomarkerMap: Record<string, BiomarkerTile>;
}

export default function UnifiedInsightCard({ insight, biomarkerMap }: Props) {
  const tiles = insight.biomarkerTiles.map(id => biomarkerMap[id]).filter(Boolean) as BiomarkerTile[];
  const ladder = insight.actionLadder;

  const hasReasoning = insight.competingExplanations.length > 0 || insight.missingEvidence.length > 0;
  const hasActionPlan =
    insight.dontOverreact ||
    ladder.doNow.length > 0 ||
    ladder.discussWithDoctor.length > 0 ||
    ladder.recheck ||
    ladder.avoid.length > 0 ||
    ladder.escalateIf.length > 0;

  return (
    <div className={`pcard conf-${insight.confidence}`}>
      {/* Title row — system chips + variant + confidence */}
      <div className="pcard-head" style={{ flexWrap: "wrap", gap: 8 }}>
        <span className="pcard-title">{insight.title}</span>
        <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{
            fontSize: 10, fontWeight: 600, padding: "2px 7px", borderRadius: 99,
            background: "var(--surface-2)", color: "var(--ink-3)",
            textTransform: "uppercase", letterSpacing: "0.05em",
          }}>
            {VARIANT_LABEL[insight.variant]}
          </span>
          <span className={`conf-chip conf-${insight.confidence}`}>
            <span className="conf-chip-dot" />
            {CONF_LABEL[insight.confidence]}
          </span>
          {insight.judgeConfidence && (
            <span
              title={insight.judgeConfidenceRationale || undefined}
              style={{
                display: "inline-flex", alignItems: "center", gap: 5,
                fontSize: 10, fontWeight: 600, padding: "2px 7px", borderRadius: 99,
                background: "var(--surface-2)", color: "var(--ink-3)",
                textTransform: "uppercase", letterSpacing: "0.05em",
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 99, background: JUDGE_CHIP_COLOR[insight.judgeConfidence] }} />
              AI {JUDGE_CHIP_LABEL[insight.judgeConfidence]}
            </span>
          )}
        </span>
      </div>

      {(insight.systems.length > 0 || insight.temporalCompatibility || insight.worstFreshness) && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: -2 }}>
          {insight.systems.map((sys, i) => (
            <span key={i} style={{
              fontSize: 11, fontWeight: 500, padding: "2px 8px", borderRadius: 99,
              background: "var(--surface-2)", color: "var(--ink-2)",
            }}>
              {sys}
            </span>
          ))}
          {insight.temporalCompatibility
            && insight.temporalCompatibility !== "same_snapshot"
            && insight.temporalCompatibility !== "compatible_window"
            && <TemporalPill compatibility={insight.temporalCompatibility} />}
          {insight.worstFreshness && (
            <FreshnessPill score={insight.worstFreshness} asOfDate={insight.worstFreshnessAsOfDate} />
          )}
        </div>
      )}

      {/* Risk badge */}
      {insight.riskLevel && (
        <span className={`risk-badge risk-badge-${insight.riskLevel}`}>
          {insight.riskLevel === "slight" ? "Slightly elevated risk"
           : insight.riskLevel === "moderate" ? "Moderate risk"
           : "Elevated risk"}
        </span>
      )}

      {/* NOW / TRAJECTORY / CONNECTION rows */}
      {(insight.shortTerm || insight.longTerm || insight.connection) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {insight.shortTerm && (
            <NarrativeRow label="Now" body={insight.shortTerm.storyline} />
          )}
          {insight.longTerm && (
            <NarrativeRow
              label="Trajectory"
              body={insight.longTerm.trajectory}
              chip={{
                text: insight.longTerm.timeHorizon,
                tone: PRIORITY_TONE[insight.longTerm.priority],
              }}
            />
          )}
          {insight.connection && (
            <NarrativeRow label="Connection" body={insight.connection.whyItMatters || insight.connection.observation} />
          )}
        </div>
      )}

      {/* Supporting / Protective signals as compact BioTiles */}
      {(insight.supportingSignals.length > 0 || insight.protectiveSignals.length > 0) && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <SignalColumn label="Risk factors" tone="atrisk" tiles={insight.supportingSignals} biomarkerMap={biomarkerMap} />
          <SignalColumn label="Protective" tone="optimal" tiles={insight.protectiveSignals} biomarkerMap={biomarkerMap} />
        </div>
      )}

      {/* Demoted reasoning footer */}
      {hasReasoning && (
        <div className="reasoning-footer">
          {insight.competingExplanations.length > 0 && (
            <p className="reasoning-line">
              <span className="reasoning-label">Could also be</span>
              {" "}{insight.competingExplanations.join("  ·  ")}
            </p>
          )}
          {insight.missingEvidence.length > 0 && (
            <p className="reasoning-line">
              <span className="reasoning-label">Would sharpen this</span>
              {" "}{insight.missingEvidence.join("  ·  ")}
            </p>
          )}
        </div>
      )}

      {/* Action plan */}
      {hasActionPlan && (
        <div className="pcard-action-section">
          <div className="pcard-section-label" style={{ marginBottom: 8 }}>Action plan</div>
          {insight.dontOverreact && (
            <div className="dont-overreact" style={{ marginBottom: 8 }}>
              <strong style={{ fontWeight: 600 }}>Don&apos;t overreact:</strong> {insight.dontOverreact}
            </div>
          )}
          <ActionLadder ladder={ladder} />
        </div>
      )}

      {/* Tier-2 exploratory hypotheses routed to this theme (Workstream G) */}
      {insight.exploratory && insight.exploratory.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
          <div className="pcard-section-label">Worth exploring</div>
          {insight.exploratory.map(ex => <ExploratoryElement key={ex.id} item={ex} />)}
        </div>
      )}
    </div>
  );
}

function NarrativeRow({ label, body, chip }: {
  label: string;
  body: string;
  chip?: { text: string; tone: { bg: string; fg: string } };
}) {
  if (!body) return null;
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "baseline" }}>
      <span style={{
        fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase",
        color: "var(--ink-3)", minWidth: 80, flexShrink: 0,
      }}>{label}</span>
      <p style={{ margin: 0, flex: 1, fontSize: 13.5, lineHeight: 1.55, color: "var(--ink-2)" }}>
        {body}
      </p>
      {chip && (
        <span style={{
          fontSize: 10.5, fontWeight: 600, padding: "2px 7px", borderRadius: 99,
          background: chip.tone.bg, color: chip.tone.fg, flexShrink: 0,
          textTransform: "uppercase", letterSpacing: "0.04em",
        }}>{chip.text}</span>
      )}
    </div>
  );
}

function SignalColumn({ label, tone, tiles, biomarkerMap }: {
  label: string;
  tone: "atrisk" | "optimal";
  tiles: SignalTile[];
  biomarkerMap: Record<string, BiomarkerTile>;
}) {
  if (tiles.length === 0) return <div />;
  const fg = tone === "atrisk" ? "var(--c-atrisk)" : "var(--c-optimal)";
  return (
    <div>
      <div style={{
        fontSize: 10, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase",
        color: fg, marginBottom: 6,
      }}>
        {label}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {tiles.map((t, i) => {
          const bio = t.biomarkerId ? biomarkerMap[t.biomarkerId] : null;
          if (bio) return <BioTile key={i} tile={bio} compact />;
          return <NarrativeTile key={i} tile={t} />;
        })}
      </div>
    </div>
  );
}

function NarrativeTile({ tile }: { tile: SignalTile }) {
  return (
    <div className="bio-tile bio-tile-compact" style={{ background: "var(--surface-2)" }}>
      <div className="bio-tile-header">
        <span className="bio-tile-name" style={{ fontWeight: 500, color: "var(--ink-2)" }}>{tile.label}</span>
      </div>
      {tile.detail && tile.detail !== tile.label && (
        <p className="bio-tile-note" style={{ marginTop: 4 }}>{tile.detail}</p>
      )}
    </div>
  );
}
