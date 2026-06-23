"use client";

import { useEffect, useState } from "react";
import SymptomChecklist from "@/components/SymptomChecklist";

const LIFE_STAGES: [string, string][] = [
  ["cycle_optimization", "Cycle optimization"],
  ["fertility_planning", "Fertility planning"],
  ["egg_freezing_ivf", "Egg freezing / IVF"],
  ["pregnancy_prep", "Pregnancy prep"],
  ["postpartum", "Postpartum"],
  ["perimenopause", "Perimenopause"],
  ["performance", "Performance / strength"],
  ["longevity", "Longevity / metabolic"],
  ["endo_pcos_support", "Endometriosis / PCOS support"],
];
const FERTILITY_GOALS: [string, string][] = [
  ["trying_to_conceive", "Trying to conceive"],
  ["not_trying", "Not trying"],
  ["preventing", "Preventing pregnancy"],
  ["exploring", "Exploring options"],
];
const CONTRACEPTION: [string, string][] = [
  ["none", "None"],
  ["combined_ocp", "Combined pill"],
  ["progestin_only", "Progestin-only pill"],
  ["iud_hormonal", "Hormonal IUD"],
  ["iud_copper", "Copper IUD"],
  ["implant", "Implant"],
  ["other", "Other"],
];
const CYCLE_REGULARITY: [string, string][] = [
  ["regular", "Regular"],
  ["irregular", "Irregular"],
  ["absent", "Absent / no periods"],
  ["unknown", "Unknown"],
];
const PERIOD_HEAVINESS: [string, string][] = [
  ["light", "Light"],
  ["moderate", "Moderate"],
  ["heavy", "Heavy"],
  ["very_heavy", "Very heavy"],
];

type Ctx = {
  life_stage: string; fertility_goal: string; contraception: string;
  cycle_regularity: string; cycle_length_days: string; period_heaviness: string;
  family_history: string;
};

const EMPTY: Ctx = {
  life_stage: "", fertility_goal: "", contraception: "",
  cycle_regularity: "", cycle_length_days: "", period_heaviness: "", family_history: "",
};

export default function HealthContextTab() {
  const [ctx, setCtx] = useState<Ctx>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Sprint U W4 — provenance + event label when life_stage was derived.
  const [derivation, setDerivation] = useState<{
    resolvedLifeStage: string | null;
    derivedFrom: "life_event" | "intake" | null;
    eventLabel: string | null;
  }>({ resolvedLifeStage: null, derivedFrom: null, eventLabel: null });

  useEffect(() => {
    fetch("/api/profile")
      .then(r => r.json())
      .then(({ profile, resolvedLifeStage, lifeStageDerivedFrom, lifeStageDerivationEventLabel }: {
        profile: Partial<Record<keyof Ctx, string | number | null>> | null;
        resolvedLifeStage: string | null;
        lifeStageDerivedFrom: "life_event" | "intake" | null;
        lifeStageDerivationEventLabel: string | null;
      }) => {
        setDerivation({
          resolvedLifeStage,
          derivedFrom: lifeStageDerivedFrom,
          eventLabel: lifeStageDerivationEventLabel,
        });
        if (!profile) return;
        setCtx({
          life_stage: (profile.life_stage as string) ?? "",
          fertility_goal: (profile.fertility_goal as string) ?? "",
          contraception: (profile.contraception as string) ?? "",
          cycle_regularity: (profile.cycle_regularity as string) ?? "",
          cycle_length_days: profile.cycle_length_days != null ? String(profile.cycle_length_days) : "",
          period_heaviness: (profile.period_heaviness as string) ?? "",
          family_history: (profile.family_history as string) ?? "",
        });
      });
  }, []);

  const lifeStageNote = derivation.derivedFrom === "life_event" && derivation.resolvedLifeStage !== ctx.life_stage
    ? `Insights are using "${derivation.resolvedLifeStage}" because of an active life event${derivation.eventLabel ? ` (${derivation.eventLabel})` : ""}. Change the dropdown to override.`
    : null;

  function set<K extends keyof Ctx>(k: K, v: string) {
    setCtx(c => ({ ...c, [k]: v }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    await fetch("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        life_stage: ctx.life_stage || null,
        fertility_goal: ctx.fertility_goal || null,
        contraception: ctx.contraception || null,
        cycle_regularity: ctx.cycle_regularity || null,
        cycle_length_days: ctx.cycle_length_days ? parseInt(ctx.cycle_length_days) : null,
        period_heaviness: ctx.period_heaviness || null,
        family_history: ctx.family_history || null,
      }),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  const sel = (label: string, k: keyof Ctx, opts: [string, string][]) => (
    <div className="form-field">
      <label className="form-label">{label}</label>
      <select className="form-select" value={ctx[k]} onChange={e => set(k, e.target.value)}>
        <option value="">Not specified</option>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 680 }}>
      <form onSubmit={save} className="card" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Health context</div>
          <div style={{ fontSize: 13, color: "var(--ink-3)", lineHeight: 1.5 }}>
            Context changes how your results are read. The same biomarker means different things depending on your cycle, contraception, life stage, and goals. Used only to interpret your labs — never shared.
          </div>
        </div>

        {lifeStageNote && (
          <div style={{
            padding: "10px 12px", borderRadius: 6,
            background: "var(--c-borderline-soft, #fff4e0)",
            border: "1px solid var(--c-borderline, #a67309)",
            color: "var(--c-borderline, #a67309)",
            fontSize: 12, lineHeight: 1.5,
          }}>{lifeStageNote}</div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
          {sel("Life stage", "life_stage", LIFE_STAGES)}
          {sel("Fertility goal", "fertility_goal", FERTILITY_GOALS)}
          {sel("Contraception", "contraception", CONTRACEPTION)}
          {sel("Cycle regularity", "cycle_regularity", CYCLE_REGULARITY)}

          <div className="form-field">
            <label className="form-label">Typical cycle length (days)</label>
            <input
              className="form-input" type="number" min={15} max={90} placeholder="e.g. 28"
              value={ctx.cycle_length_days} onChange={e => set("cycle_length_days", e.target.value)}
            />
          </div>
          {sel("Period heaviness", "period_heaviness", PERIOD_HEAVINESS)}
        </div>

        <div className="form-field">
          <label className="form-label">Family history <span style={{ color: "var(--ink-4)", fontWeight: 400 }}>(brief notes)</span></label>
          <input
            className="form-input" type="text" placeholder="e.g. cardiometabolic, thyroid, early menopause"
            value={ctx.family_history} onChange={e => set("family_history", e.target.value)}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <button type="submit" className="pill-btn" disabled={saving}>
            {saved ? "Saved ✓" : saving ? "Saving…" : "Save context"}
          </button>
        </div>
      </form>

      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Symptoms</div>
          <div style={{ fontSize: 13, color: "var(--ink-3)", lineHeight: 1.5 }}>
            Symptoms are triangulated with your labs (e.g. fatigue + heavy periods + low ferritin → an iron-depletion story). Toggle what applies; changes save automatically.
          </div>
        </div>
        <SymptomChecklist />
      </div>
    </div>
  );
}
