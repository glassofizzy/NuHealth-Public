"use client";
import { DoseNumberLine } from "./DoseNumberLine";
import { PersonalTag } from "./TonalCard";
import { doseAmount, doseText, guidelineLabel, convertDose, parseDoseToUnit, parseDoseRange, parseRdaDisplay, pickBandGuideline, type DoseUnit } from "./doseParse";
import type { LibraryEntry, MatchedDosing, InsightResult } from "./drawerTypes";
import type { BrandAlertView } from "./useDrawerData";

export interface SupplementFactRow {
  nutrient: string; form: string | null; amount_per_serving: number; unit: string; elemental_mg: number | null;
}

// Card 03 — "Dosage": measured number-line chart + stats, the matched
// situational/protocol guideline rows, the imported Supplement Facts table,
// brand alerts, and the personalized dosage insight.
export function DosageCard({ lib, matchedDosing, libLoading, doseStr, brandAlerts, supplementFacts, importedBrand, insight, insightLoading, refreshing, onRefresh }: {
  lib: LibraryEntry | null;
  matchedDosing: MatchedDosing | null;
  libLoading: boolean;
  /** Current (form-state) dose text, so the chart tracks edits live. */
  doseStr: string;
  brandAlerts: BrandAlertView[];
  supplementFacts: SupplementFactRow[] | undefined;
  importedBrand: string | undefined;
  insight: InsightResult | null;
  insightLoading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const baseline = matchedDosing?.baseline ?? null;
  // The green band anchors on the baseline's range when it has one, else on a
  // well-documented (strong-evidence) maintenance/situational range — compounds
  // like creatine have no RDA/UL and live entirely on such ranges.
  const bandGuideline = pickBandGuideline(matchedDosing);
  const unit: DoseUnit = bandGuideline?.unit ?? baseline?.unit ?? "mg";
  const band = bandGuideline ? { min: bandGuideline.dose_min!, max: bandGuideline.dose_max! } : null;
  const upper = baseline?.ul
    ?? (lib?.ul_mg != null ? convertDose(lib.ul_mg, "mg", unit) : null);
  // When the matched baseline is itself an RDA guideline, it IS the user's RDA
  // (sex/age-matched) — prefer it over the naive parse of the display range,
  // which lands on an arbitrary demographic's value (e.g. the male max).
  const baselineIsRda = baseline?.kind === "rda";
  const rda = (baselineIsRda ? baseline.dose_min ?? baseline.dose_max : null)
    ?? parseRdaDisplay(lib?.rda_display, unit);
  const rdaRange = baselineIsRda ? parseDoseRange(lib?.rda_display) : null;
  const bandTip = bandGuideline
    ? `${guidelineLabel(bandGuideline)} · ${doseText(bandGuideline)}${bandGuideline.rationale ? ` — ${bandGuideline.rationale}` : ""}`
    : null;
  const userDose = parseDoseToUnit(doseStr, unit);
  const hasChart = band != null || (rda != null && upper != null);

  // Display strings fit the stat cells only when short; long prose (e.g. a
  // "no established UL" explanation) drops to a footnote under the grid.
  const cellOrNote = (display: string | null | undefined): { cell: string | null; note: string | null } =>
    !display ? { cell: null, note: null }
      : display.length <= 28 ? { cell: display, note: null }
      : { cell: null, note: display };
  const rdaDisp = cellOrNote(lib?.rda_display);
  const ulDisp = cellOrNote(lib?.ul_display);

  const situational = matchedDosing?.situational ?? [];
  const protocol = matchedDosing?.protocol ?? [];
  const hasStats = !!lib && (rda != null || lib.rda_display != null || band != null || upper != null);

  return (
    <div className="txn">
      {libLoading && <div className="txn-muted">Loading dosage reference…</div>}

      {hasStats && (
        <div>
          <div className="txn-lbl">Dosage reference</div>
          <div className="txn-dose">
            {hasChart && <DoseNumberLine rda={rda} band={band} upper={upper} userDose={userDose} unit={unit} bandTip={bandTip} />}
            <div className="txn-dose-stats" style={hasChart ? { marginTop: 16 } : undefined}>
              <div className="txn-dose-cell">
                <span className="txn-dose-k">{baselineIsRda ? "RDA (you)" : "RDA"}</span>
                <span className="txn-dose-v">{rda != null ? doseAmount(rda, unit) : (rdaDisp.cell ?? "—")}</span>
              </div>
              {baselineIsRda ? (
                <div className="txn-dose-cell">
                  <span className="txn-dose-k">Adult range</span>
                  <span className="txn-dose-v">{rdaRange ? `${rdaRange.min}–${doseAmount(rdaRange.max, rdaRange.unit)}` : (rdaDisp.cell ?? "—")}</span>
                </div>
              ) : (() => {
                // Prefer a guideline that actually carries a dose — a baseline
                // like creatine's "general" row has none, but the band source does.
                const mid = baseline && (baseline.dose_min != null || baseline.dose_max != null || baseline.dose_per_kg != null)
                  ? baseline : bandGuideline ?? baseline;
                return (
                  <div className="txn-dose-cell">
                    <span className="txn-dose-k">{mid ? guidelineLabel(mid) : "Safe range"}</span>
                    <span className="txn-dose-v">{mid ? doseText(mid) : "—"}</span>
                  </div>
                );
              })()}
              <div className="txn-dose-cell">
                <span className="txn-dose-k">Upper limit</span>
                <span className="txn-dose-v hi">{upper != null ? doseAmount(upper, unit) : (ulDisp.cell ?? "—")}</span>
              </div>
            </div>
            {(rda == null || (baselineIsRda && rdaRange == null)) && rdaDisp.note && <div className="txn-dose-note"><strong>RDA:</strong> {rdaDisp.note}</div>}
            {upper == null && ulDisp.note && <div className="txn-dose-note"><strong>Upper limit:</strong> {ulDisp.note}</div>}
            {(situational.length > 0 || protocol.length > 0) && (
              <div className="txn-dose-rows">
                {situational.map((g, i) => (
                  <div key={`s${i}`}>
                    <div className="txn-dose-row situational">
                      <span className="txn-dose-row-k">{guidelineLabel(g)}</span>
                      <span className="txn-dose-row-v">{doseText(g)}</span>
                    </div>
                    {g.rationale && <div className="txn-dose-row-why">{g.rationale}</div>}
                  </div>
                ))}
                {protocol.map((g, i) => (
                  <div key={`p${i}`} className="txn-dose-row">
                    <span className="txn-dose-row-k" style={{ textTransform: "capitalize" }}>{g.protocol_phase}</span>
                    <span className="txn-dose-row-v">{doseText(g)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {supplementFacts && supplementFacts.length > 0 && (
        <div>
          <div className="txn-lbl">
            Supplement Facts{importedBrand && <span style={{ textTransform: "none", marginLeft: 6, fontWeight: 400 }}>— {importedBrand}</span>}
          </div>
          <div style={{ border: "1px solid var(--hair)", borderRadius: 8, overflow: "hidden" }}>
            <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", padding: "6px 12px", background: "var(--surface)", fontSize: 10, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, borderBottom: "1px solid var(--hair)" }}>
              <span>Nutrient</span><span style={{ textAlign: "right" }}>Per serving</span><span style={{ textAlign: "right" }}>Elemental</span>
            </div>
            {supplementFacts.map((row, i) => (
              <div key={i} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", padding: "7px 12px", borderBottom: "1px solid var(--hair)", alignItems: "center", background: i % 2 === 0 ? "var(--surface-2)" : "var(--surface)" }}>
                <div>
                  <div style={{ fontSize: 13, color: "var(--ink)" }}>{row.nutrient}</div>
                  {row.form && <div style={{ fontSize: 11, color: "var(--ink-3)" }}>{row.form}</div>}
                </div>
                <div style={{ fontSize: 13, textAlign: "right", color: "var(--ink-2)" }}>{row.amount_per_serving} {row.unit}</div>
                <div style={{ fontSize: 13, textAlign: "right", color: row.elemental_mg != null ? "var(--c-optimal)" : "var(--ink-4)" }}>
                  {row.elemental_mg != null ? `${row.elemental_mg} mg` : "—"}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {brandAlerts.length > 0 && (
        <div className="txn-brand">
          <div className="txn-brand-h">⚠ Brand alert{brandAlerts.length > 1 ? "s" : ""}</div>
          {brandAlerts.map((a, i) => (
            <div key={i} className="txn-brand-row">
              <strong>{a.brand}</strong>{a.type && ` (${a.type})`}{a.date && ` · ${a.date}`}: {a.note}
            </div>
          ))}
        </div>
      )}

      <div>
        <div className="txn-lbl txn-insight-hd">
          <span className="txn-insight-hd-l">Dosage insight <PersonalTag /></span>
          {insight?.type === "insight" && (
            <span className="txn-insight-hd-r">
              <span className="txn-updated">Updated {new Date(insight.data.generated_at).toLocaleDateString("en-SG", { year: "numeric", month: "short", day: "numeric" })}</span>
              <button className="txn-refresh-ic" title="Refresh insight" aria-label="Refresh insight" disabled={refreshing} onClick={onRefresh}>
                {refreshing ? "…" : "↻"}
              </button>
            </span>
          )}
        </div>
        {insightLoading && <div className="txn-muted">Generating dosage insight…</div>}
        {insight?.type === "pending" && <div className="txn-muted">Library entry pending review — dosage insight available once approved.</div>}
        {insight?.type === "no_lm" && <div className="txn-muted">No AI provider configured — dosage insight unavailable.</div>}
        {insight?.type === "rx" && <div className="txn-muted">Dosage is prescribed — discuss changes with your doctor.</div>}
        {insight?.type === "error" && <div className="txn-muted">Couldn&apos;t generate an insight — try refreshing.</div>}
        {insight?.type === "insight" && (
          <div className="txn-insight">
            <div className="txn-insight-title">{insight.data.summary}</div>
            <p className="txn-insight-body">{insight.data.explanation}</p>
            {insight.data.absorption_note && (
              <p className="txn-insight-note"><span className="txn-insight-note-k">Absorption</span>{insight.data.absorption_note}</p>
            )}
            {insight.data.form_note && (
              <p className="txn-insight-note"><span className="txn-insight-note-k">Form</span>{insight.data.form_note}</p>
            )}
            {insight.data.factors_considered.length > 0 && (
              <div className="txn-basedon">
                <span className="txn-basedon-k">Based on</span>
                {insight.data.factors_considered.map((f, i) => (
                  <span key={i} className="txn-prov"><span className="txn-prov-dot" />{f}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
