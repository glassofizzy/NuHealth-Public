"use client";

import { useEffect, useState } from "react";
import SymptomChecklist from "@/components/SymptomChecklist";

// ── Option lists ──────────────────────────────────────────────────────────────
const ETHNICITIES = ["Asian", "White", "Black", "Hispanic", "Other"];
// country_code → label. The latitude band (climate relevance filter for AI
// insights) is derived server-side from the country in lib/localeDefaults.ts.
const COUNTRIES: [string, string][] = [
  ["SG", "Singapore"], ["MY", "Malaysia"], ["ID", "Indonesia"], ["PH", "Philippines"],
  ["IN", "India"], ["TH", "Thailand"], ["VN", "Vietnam"],
  ["GB", "United Kingdom"], ["US", "United States"], ["CA", "Canada"], ["AU", "Australia"],
  ["NZ", "New Zealand"], ["JP", "Japan"], ["KR", "South Korea"], ["DE", "Germany"], ["FR", "France"],
];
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

type SectionId = "about" | "context" | "cycle" | "symptoms";
const SECTIONS: { id: SectionId; label: string; sub: string; optional?: boolean }[] = [
  { id: "about", label: "About you", sub: "Demographics that calibrate your reference ranges and insights." },
  { id: "context", label: "Health context", sub: "Whole-person context used to interpret your labs — never shared." },
  { id: "cycle", label: "Cycle & hormonal", sub: "Only relevant for some people — skip it if it doesn't apply to you.", optional: true },
  { id: "symptoms", label: "Symptoms", sub: "Toggled symptoms are triangulated with your labs. Changes save automatically." },
];

type Profile = { sex: string; birthYear: string; ethnicity: string; country: string };
type Ctx = {
  life_stage: string; fertility_goal: string; contraception: string;
  cycle_regularity: string; cycle_length_days: string; period_heaviness: string;
  family_history: string;
};
const EMPTY_PROFILE: Profile = { sex: "", birthYear: "", ethnicity: "", country: "" };
const EMPTY_CTX: Ctx = {
  life_stage: "", fertility_goal: "", contraception: "",
  cycle_regularity: "", cycle_length_days: "", period_heaviness: "", family_history: "",
};

/**
 * Merged "Health profile" tab (formerly "My profile" + "Health context").
 * Master-detail layout: a left section rail + a right detail card. All
 * profile + context fields persist together via a single POST /api/profile
 * (the endpoint is a partial-merge whitelist, so one save covers all 11
 * fields). The Symptoms section auto-saves through SymptomChecklist to a
 * separate /api/symptoms table and has no Save button.
 */
export default function HealthProfileTab() {
  const [section, setSection] = useState<SectionId>("about");
  const [profile, setProfile] = useState<Profile>(EMPTY_PROFILE);
  const [ctx, setCtx] = useState<Ctx>(EMPTY_CTX);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Provenance + event label when life_stage was derived from an active life event.
  const [derivation, setDerivation] = useState<{
    resolvedLifeStage: string | null;
    derivedFrom: "life_event" | "intake" | null;
    eventLabel: string | null;
  }>({ resolvedLifeStage: null, derivedFrom: null, eventLabel: null });

  useEffect(() => {
    fetch("/api/profile")
      .then(r => r.json())
      .then(({ profile: p, resolvedLifeStage, lifeStageDerivedFrom, lifeStageDerivationEventLabel }: {
        profile: Record<string, string | number | null> | null;
        resolvedLifeStage: string | null;
        lifeStageDerivedFrom: "life_event" | "intake" | null;
        lifeStageDerivationEventLabel: string | null;
      }) => {
        setDerivation({ resolvedLifeStage, derivedFrom: lifeStageDerivedFrom, eventLabel: lifeStageDerivationEventLabel });
        if (!p) return;
        setProfile({
          sex: (p.sex as string) ?? "",
          birthYear: p.birth_year != null ? String(p.birth_year) : "",
          ethnicity: (p.ethnicity as string) ?? "",
          country: (p.country_code as string) ?? "",
        });
        setCtx({
          life_stage: (p.life_stage as string) ?? "",
          fertility_goal: (p.fertility_goal as string) ?? "",
          contraception: (p.contraception as string) ?? "",
          cycle_regularity: (p.cycle_regularity as string) ?? "",
          cycle_length_days: p.cycle_length_days != null ? String(p.cycle_length_days) : "",
          period_heaviness: (p.period_heaviness as string) ?? "",
          family_history: (p.family_history as string) ?? "",
        });
      });
  }, []);

  function setP<K extends keyof Profile>(k: K, v: string) { setProfile(s => ({ ...s, [k]: v })); }
  function setC<K extends keyof Ctx>(k: K, v: string) { setCtx(c => ({ ...c, [k]: v })); }

  // One save persists every profile + context field at once.
  async function save() {
    setSaving(true);
    await fetch("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sex: profile.sex || null,
        birth_year: profile.birthYear ? parseInt(profile.birthYear) : null,
        ethnicity: profile.ethnicity || null,
        country_code: profile.country || null,
        latitude_band: null, // derived from country_code at read time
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

  const currentYear = new Date().getFullYear();
  const age = profile.birthYear && !isNaN(parseInt(profile.birthYear)) ? currentYear - parseInt(profile.birthYear) : null;

  const lifeStageNote = derivation.derivedFrom === "life_event" && derivation.resolvedLifeStage !== ctx.life_stage
    ? `Insights are using "${derivation.resolvedLifeStage}" because of an active life event${derivation.eventLabel ? ` (${derivation.eventLabel})` : ""}. Change the dropdown to override.`
    : null;

  const ctxSel = (label: string, k: keyof Ctx, opts: [string, string][]) => (
    <div className="form-field">
      <label className="form-label">{label}</label>
      <select className="form-select" value={ctx[k]} onChange={e => setC(k, e.target.value)}>
        <option value="">Not specified</option>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );

  const current = SECTIONS.find(s => s.id === section)!;

  return (
    <div style={{ display: "flex", gap: 22, alignItems: "flex-start" }}>
      {/* ── Left rail ── */}
      <aside className="cms-sidecard" style={{ width: 240, flexShrink: 0, padding: "16px 12px" }}>
        <div className="hp-rail-label">Sections</div>
        {SECTIONS.map(s => (
          <button key={s.id} className={`hp-rail-item ${section === s.id ? "active" : ""}`} onClick={() => setSection(s.id)}>
            {s.label}
            {s.optional && <span className="hp-optional">Optional</span>}
          </button>
        ))}
      </aside>

      {/* ── Right detail ── */}
      <section className="cms-card" style={{ flex: 1, padding: "28px 30px", minHeight: 480, display: "flex", flexDirection: "column" }}>
        <h2 style={{ fontFamily: "var(--font-serif)", fontSize: 30, color: "var(--ink)", margin: "0 0 4px" }}>{current.label}</h2>
        <p style={{ fontSize: 13, color: "var(--ink-3)", margin: "0 0 26px", maxWidth: 560, lineHeight: 1.5 }}>{current.sub}</p>

        {section === "about" && (
          <div className="cms-2col" style={{ rowGap: 18 }}>
            <div className="form-field">
              <label className="form-label">Sex assigned at birth</label>
              <select className="form-select" value={profile.sex} onChange={e => setP("sex", e.target.value)}>
                <option value="">Not specified</option>
                <option value="F">Female</option>
                <option value="M">Male</option>
                <option value="other">Other / prefer not to say</option>
              </select>
            </div>
            <div className="form-field">
              <label className="form-label">Birth year{age ? ` · age ${age}` : ""}</label>
              <input className="form-input" type="number" min={1920} max={currentYear - 10} placeholder="e.g. 1988"
                value={profile.birthYear} onChange={e => setP("birthYear", e.target.value)} />
            </div>
            <div className="form-field">
              <label className="form-label">Ethnicity <span style={{ color: "var(--ink-4)", fontWeight: 400 }}>(affects some ranges)</span></label>
              <select className="form-select" value={profile.ethnicity} onChange={e => setP("ethnicity", e.target.value)}>
                <option value="">Not specified</option>
                {ETHNICITIES.map(e => <option key={e} value={e}>{e}</option>)}
              </select>
            </div>
            <div className="form-field">
              <label className="form-label">Country <span style={{ color: "var(--ink-4)", fontWeight: 400 }}>(climate context for insights)</span></label>
              <select className="form-select" value={profile.country} onChange={e => setP("country", e.target.value)}>
                <option value="">Not specified</option>
                {COUNTRIES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </div>
          </div>
        )}

        {section === "context" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            {lifeStageNote && (
              <div style={{
                padding: "10px 12px", borderRadius: 6,
                background: "var(--c-borderline-soft, #fff4e0)",
                border: "1px solid var(--c-borderline, #a67309)",
                color: "var(--c-borderline, #a67309)", fontSize: 12, lineHeight: 1.5,
              }}>{lifeStageNote}</div>
            )}
            <div className="cms-2col" style={{ rowGap: 18 }}>
              {ctxSel("Life stage", "life_stage", LIFE_STAGES)}
              <div className="form-field">
                <label className="form-label">Family history <span style={{ color: "var(--ink-4)", fontWeight: 400 }}>(brief notes)</span></label>
                <input className="form-input" type="text" placeholder="e.g. cardiometabolic, thyroid, early menopause"
                  value={ctx.family_history} onChange={e => setC("family_history", e.target.value)} />
              </div>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-4)", fontStyle: "italic", padding: "10px 12px", border: "1px dashed var(--hair)", borderRadius: 8 }}>
              More whole-person context (conditions, medications, lifestyle) will land here — this section isn&apos;t cycle-only.
            </div>
          </div>
        )}

        {section === "cycle" && (
          <div className="cms-2col" style={{ rowGap: 18 }}>
            {ctxSel("Fertility goal", "fertility_goal", FERTILITY_GOALS)}
            {ctxSel("Contraception", "contraception", CONTRACEPTION)}
            {ctxSel("Cycle regularity", "cycle_regularity", CYCLE_REGULARITY)}
            <div className="form-field">
              <label className="form-label">Typical cycle length (days)</label>
              <input className="form-input" type="number" min={15} max={90} placeholder="e.g. 28"
                value={ctx.cycle_length_days} onChange={e => setC("cycle_length_days", e.target.value)} />
            </div>
            {ctxSel("Period heaviness", "period_heaviness", PERIOD_HEAVINESS)}
          </div>
        )}

        {section === "symptoms" && <SymptomChecklist />}

        {/* Save bar — covers profile + context. Symptoms auto-saves on its own. */}
        {section !== "symptoms" && (
          <>
            <div style={{ flex: 1 }} />
            <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 14, marginTop: 28 }}>
              {saved && <span style={{ fontSize: 13, color: "var(--ink-3)" }}>Saved ✓ · ranges update on your next upload</span>}
              <button className="cms-pill" onClick={save} disabled={saving}>
                {saving ? "Saving…" : saved ? "Saved ✓" : "Save"}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
