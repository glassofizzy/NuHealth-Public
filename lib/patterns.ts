// Clinical Pattern Map — deterministic detector library.
//
// Each detector inspects the patient's latest snapshot + female context + symptoms
// and returns a PatternCandidate when its constellation is present. The LLM
// (lib/insights.ts) then NARRATES the candidates — it never invents patterns. This
// keeps the synthesis explainable, testable, and grounded. Use "likely driver"
// language; detectors also surface interpretation gates ("cautions") and the
// evidence that would raise confidence ("missingEvidence").

import {
  getLatestResults, getResultsForBiomarker, getActiveSymptoms, getUserProfile,
  getLifeEvents, resolveRanges, statusDirection,
  type UserProfile, type LifeEvent,
} from "./db";
import { resolveLifeStage, type LifeStageDerivedFrom } from "./lifeStage";
import { symptomLabel } from "./symptoms";

export type Strength = "weak" | "moderate" | "strong";

const WC_ID = "70cb687e-8c24-4c42-a004-7ea4d1c4b4f3"; // Waist Circumference (UUID-keyed biomarker)

export interface PatternCandidate {
  id: string;
  name: string;
  baseStrength: Strength;
  matchedSignals: string[];   // plain-language "why we think this"
  missingEvidence: string[];  // what would raise confidence
  cautions: string[];         // interpretation gates / don't-overreact seeds
  biomarkerIds: string[];
  symptomKeys: string[];
  /**
   * In-range counter-markers cited by the detector as protective context.
   * Surfaced in the UI's Protective column on `now`-variant insight cards.
   */
  protectiveContext?: string[];
  /** Biomarker ids whose in-range status drove the protective context lines. */
  protectiveBiomarkerIds?: string[];
}

export interface GuardrailSeed {
  biomarkerId: string;
  note: string;
}

export interface ConflictHint {
  patternId: string;
  conflictType:
    | "treatment_contraindication"
    | "goal_action_conflict"
    | "supplement_interaction"
    | "mobility_exercise_conflict";
  treatmentOrAction: string;
  contraindication: string;
  evidence: string[];
  severity: "caution" | "discuss" | "avoid";
}

export interface MarkerSnapshot {
  id: string; name: string; unit: string | null; value: number;
  categoryId: string;
  status: string | null; direction: "high" | "low" | null;
  cyclePhase: string | null; cycleDay: number | null; reportDate: string;
  refMin: number | null; refMax: number | null;
  optimalMin: number | null; optimalMax: number | null;
  qualitative: string | null;
  volatilityClass: string | null;
}

export interface ClinicalContext {
  markers: Map<string, MarkerSnapshot>;
  symptoms: Set<string>;
  profile: UserProfile | null;
  age: number | null;
  lifeEvents: LifeEvent[];
  /** Sprint U W4 — provenance for `profile.life_stage` after life-event resolution. */
  lifeStageDerivedFrom: LifeStageDerivedFrom;
}

const IVF_STIM_PHASE = "IVF stim";
const HORMONAL_CONTRA = new Set(["combined_ocp", "progestin_only", "iud_hormonal", "implant"]);

// ── Context assembly ──────────────────────────────────────────────────────────

export function buildClinicalContext(): ClinicalContext {
  const rawProfile = getUserProfile();
  const sex = rawProfile?.sex ?? null;
  const age = rawProfile?.birth_year ? new Date().getFullYear() - rawProfile.birth_year : null;
  const lifeEvents = getLifeEvents();

  // Sprint U W4 — life_stage consolidation. The resolver derives event-driven
  // stages (egg_freezing_ivf, pregnancy_prep, postpartum) from active fertility
  // events and falls back to the intake value otherwise. Downstream pattern
  // detectors continue to read profile.life_stage; the resolved value is
  // substituted here so they see the effective stage without each detector
  // re-doing the resolution.
  const resolved = resolveLifeStage(rawProfile, lifeEvents);
  const profile = rawProfile && resolved.stage
    ? { ...rawProfile, life_stage: resolved.stage }
    : rawProfile;

  const markers = new Map<string, MarkerSnapshot>();
  for (const r of getLatestResults()) {
    const range = resolveRanges(r.biomarker_id, r.cycle_phase, r.report_date, sex, age);
    markers.set(r.biomarker_id, {
      id: r.biomarker_id, name: r.biomarker_name, unit: r.unit, value: r.value,
      categoryId: r.category_id,
      status: r.status, direction: range ? statusDirection(r.value, range) : null,
      cyclePhase: r.cycle_phase, cycleDay: r.cycle_day, reportDate: r.report_date,
      refMin: range?.ref_min ?? null, refMax: range?.ref_max ?? null,
      optimalMin: range?.optimal_min ?? null, optimalMax: range?.optimal_max ?? null,
      qualitative: r.qualitative_result ?? null,
      volatilityClass: r.volatility_class ?? null,
    });
  }

  return {
    markers,
    symptoms: new Set(getActiveSymptoms().map(s => s.symptom)),
    profile,
    age,
    lifeEvents,
    lifeStageDerivedFrom: resolved.derivedFrom,
  };
}

// ── Accessors ─────────────────────────────────────────────────────────────────

const m   = (c: ClinicalContext, id: string) => c.markers.get(id);
const has = (c: ClinicalContext, id: string) => c.markers.has(id);
const isHigh = (c: ClinicalContext, id: string) => m(c, id)?.direction === "high";
const isLow  = (c: ClinicalContext, id: string) => m(c, id)?.direction === "low";
const inRange = (c: ClinicalContext, id: string) => { const s = m(c, id); return !!s && s.direction === null; };
const sym = (c: ClinicalContext, k: string) => c.symptoms.has(k);

function valAtLeast(c: ClinicalContext, id: string, n: number): boolean {
  const s = m(c, id); return !!s && s.value >= n;
}
function lowNormal(c: ClinicalContext, id: string, frac = 0.25): boolean {
  const s = m(c, id);
  if (!s || s.direction !== null || s.refMin == null || s.refMax == null) return false;
  return s.value <= s.refMin + frac * (s.refMax - s.refMin);
}
function highNormal(c: ClinicalContext, id: string, frac = 0.25): boolean {
  const s = m(c, id);
  if (!s || s.direction !== null || s.refMin == null || s.refMax == null) return false;
  return s.value >= s.refMax - frac * (s.refMax - s.refMin);
}
function describe(c: ClinicalContext, id: string): string {
  const s = m(c, id);
  if (!s) return id;
  const dir = s.direction === "high" ? "high"
    : s.direction === "low" ? "low"
    : s.status === "borderline" ? "borderline" : "in range";
  const unit = s.unit ? ` ${s.unit}` : "";
  return `${s.name} ${dir} (${s.value}${unit})`;
}

/**
 * If a marker is present AND in optimal range, format a protective-context line
 * suitable for `PatternCandidate.protectiveContext`. Returns null otherwise.
 * Used by risk-framing detectors to surface in-range counter-evidence.
 */
function mentionInRange(c: ClinicalContext, id: string, frame: string): string | null {
  const s = m(c, id);
  if (!s || s.direction !== null) return null;
  const status = s.status === "optimal" ? "optimal" : s.status === "borderline" ? "borderline" : "in range";
  const unit = s.unit ? ` ${s.unit}` : "";
  return `${s.name} ${status} (${s.value}${unit}) — ${frame}`;
}

/**
 * Collect in-range protective context lines for a risk-framing detector. Each
 * entry maps a biomarker id to the framing phrase. Returns the lines plus the
 * subset of biomarker ids that actually contributed.
 */
function collectProtective(
  c: ClinicalContext,
  entries: ReadonlyArray<readonly [string, string]>,
): { lines: string[]; ids: string[] } {
  const lines: string[] = [];
  const ids: string[] = [];
  for (const [id, frame] of entries) {
    const line = mentionInRange(c, id, frame);
    if (line) { lines.push(line); ids.push(id); }
  }
  return { lines, ids };
}
const symSig = (k: string) => `${symptomLabel(k)} reported`;

function onHormonalContra(c: ClinicalContext): boolean {
  return HORMONAL_CONTRA.has(c.profile?.contraception ?? "");
}
function cleanFollicularDraw(c: ClinicalContext, id: string): boolean {
  const d = m(c, id)?.cycleDay;
  return d != null && d >= 2 && d <= 5;
}
function drawnDuringStim(c: ClinicalContext, id: string): boolean {
  return m(c, id)?.cyclePhase === IVF_STIM_PHASE;
}
function hasActiveEvent(c: ClinicalContext, re: RegExp, kinds: string[]): boolean {
  const today = new Date().toISOString().slice(0, 10);
  return c.lifeEvents.some(e =>
    kinds.includes(e.kind) && re.test(e.label) &&
    (e.end_date == null || e.end_date >= today),
  );
}
/** Coefficient of variation across a biomarker's history (volatility signal). */
function historyCV(id: string): number | null {
  const vals = getResultsForBiomarker(id).map(r => r.value).filter(v => Number.isFinite(v));
  if (vals.length < 2) return null;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (mean === 0) return null;
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
  return Math.sqrt(variance) / Math.abs(mean);
}

// ── Detectors ─────────────────────────────────────────────────────────────────
// Each returns a candidate or null. Keep matched signals concrete (the "why").

type Detector = (c: ClinicalContext) => PatternCandidate | null;

const ironDepletion: Detector = (c) => {
  // Ferritin is the key signal; "in range" hemoglobin distinguishes depletion from frank anemia.
  const ferLow = isLow(c, "fer") || lowNormal(c, "fer", 0.3) || (m(c, "fer") != null && m(c, "fer")!.value < 30);
  if (!ferLow && !sym(c, "heavy_periods")) return null;
  if (!has(c, "fer") && !(sym(c, "heavy_periods") && sym(c, "fatigue"))) return null;

  const signals: string[] = [];
  const symptomKeys: string[] = [];
  const missing: string[] = [];
  const cautions: string[] = [];
  const bio = ["fer"];

  if (ferLow && has(c, "fer")) signals.push(describe(c, "fer"));
  if (isHigh(c, "rdw") || highNormal(c, "rdw", 0.2)) { signals.push(describe(c, "rdw")); bio.push("rdw"); }
  if (has(c, "hgb")) {
    bio.push("hgb");
    if (inRange(c, "hgb")) {
      signals.push("Haemoglobin still in range — not frank anaemia yet");
      cautions.push("Haemoglobin is normal, so this is iron depletion, not anaemia — it can explain symptoms without being an emergency.");
    } else if (isLow(c, "hgb")) {
      signals.push(describe(c, "hgb") + " — anaemia may already be present");
    }
  }
  for (const k of ["heavy_periods", "fatigue", "hair_shedding", "exercise_intolerance"]) {
    if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  }
  if (c.profile?.period_heaviness === "heavy" || c.profile?.period_heaviness === "very_heavy") {
    signals.push("Periods reported as heavy");
  }

  if (!has(c, "fer")) missing.push("a ferritin level");
  if (!has(c, "isat")) missing.push("transferrin saturation");
  if (!has(c, "rdw")) missing.push("a recent CBC (RDW)");

  const strong = ferLow && (sym(c, "heavy_periods") || isHigh(c, "rdw")) && signals.length >= 3;
  return {
    id: "iron_depletion", name: "Iron depletion (before anaemia)",
    baseStrength: strong ? "strong" : ferLow ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing, cautions,
    biomarkerIds: bio, symptomKeys,
  };
};

const insulinResistance: Detector = (c) => {
  const checks: [boolean, string, string][] = [
    [isHigh(c, "trig") || highNormal(c, "trig", 0.15), "trig", describe(c, "trig")],
    [isLow(c, "hdl") || lowNormal(c, "hdl", 0.2), "hdl", describe(c, "hdl")],
    [isHigh(c, "ins") || highNormal(c, "ins", 0.2), "ins", describe(c, "ins")],
    [valAtLeast(c, "hba1c", 5.7), "hba1c", describe(c, "hba1c")],
    [isHigh(c, "glu") || valAtLeast(c, "glu", 5.6), "glu", describe(c, "glu")],
    [isHigh(c, "homa") || valAtLeast(c, "homa", 2.0), "homa", describe(c, "homa")],
    [isHigh(c, "tghdl") || valAtLeast(c, "tghdl", 1.7), "tghdl", describe(c, "tghdl")],
    [valAtLeast(c, "bmi", 25), "bmi", describe(c, "bmi")],
  ];
  const hits = checks.filter(([ok, id]) => ok && has(c, id));
  if (hits.length < 2) return null;

  const symptomKeys = ["weight_gain"].filter(k => sym(c, k));
  const signals = hits.map(([, , d]) => d);
  const missing: string[] = [];
  if (!has(c, "ins")) missing.push("fasting insulin (or HOMA-IR)");
  if (!has(c, "hba1c")) missing.push("HbA1c");

  const caut: string[] = [];
  if (inRange(c, "glu") && has(c, "glu")) {
    caut.push("Fasting glucose can look normal while insulin compensates — this is an early 'pay attention' pattern, not diabetes.");
  }
  const protective = collectProtective(c, [
    ["crp", "protective inflammation status"],
    ["hdl", "protective HDL — counterweight in metabolic risk"],
  ]);
  return {
    id: "insulin_resistance", name: "Insulin-resistance pattern",
    baseStrength: hits.length >= 3 ? "strong" : "moderate",
    matchedSignals: [...signals, ...symptomKeys.map(symSig)],
    missingEvidence: missing, cautions: caut,
    biomarkerIds: hits.map(([, id]) => id), symptomKeys,
    protectiveContext: protective.lines,
    protectiveBiomarkerIds: protective.ids,
  };
};

const thyroidAxis: Detector = (c) => {
  const tshSig = isHigh(c, "tsh") || highNormal(c, "tsh", 0.2) || isLow(c, "tsh");
  const tpo = isHigh(c, "tpoab") || (m(c, "tpoab")?.status === "atrisk");
  if (!tshSig && !tpo) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  const missing: string[] = [];
  const symptomKeys: string[] = [];

  if (tshSig) { signals.push(describe(c, "tsh")); bio.push("tsh"); }
  if (tpo) { signals.push(describe(c, "tpoab") + " — autoimmune thyroid activity"); bio.push("tpoab"); }
  if (has(c, "ft4")) { signals.push(describe(c, "ft4")); bio.push("ft4"); }
  if (has(c, "ft3")) { signals.push(describe(c, "ft3")); bio.push("ft3"); }
  if (lowNormal(c, "fer", 0.3) || isLow(c, "fer")) { signals.push(describe(c, "fer") + " — low iron impairs thyroid function"); bio.push("fer"); }
  if (isLow(c, "vd") || lowNormal(c, "vd", 0.25)) { signals.push(describe(c, "vd")); bio.push("vd"); }
  for (const k of ["fatigue", "cold_intolerance", "hair_shedding", "brain_fog", "weight_gain"]) {
    if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  }

  if (!has(c, "ft4")) missing.push("free T4");
  if (!has(c, "ft3")) missing.push("free T3");
  if (!has(c, "tpoab")) missing.push("TPO antibodies");

  const caut: string[] = [];
  if (highNormal(c, "tsh", 0.2) && inRange(c, "tsh")) {
    caut.push("One high-normal TSH alone is not hypothyroidism — symptoms plus free T4/T3 and a repeat help confirm.");
  }
  const strong = (isHigh(c, "tsh") || tpo) && signals.length >= 3;
  const protective = collectProtective(c, [
    ["tpoab", "no autoimmune signal — TPO antibodies in range"],
    ["tgab",  "no autoimmune signal — TG antibodies in range"],
  ]);
  return {
    id: "thyroid_axis", name: "Thyroid–fertility–energy axis",
    baseStrength: strong ? "strong" : tshSig || tpo ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing, cautions: caut,
    biomarkerIds: bio, symptomKeys,
    protectiveContext: protective.lines,
    protectiveBiomarkerIds: protective.ids,
  };
};

const ovarianReserve: Detector = (c) => {
  const amhLow = isLow(c, "amh");
  const fshHigh = isHigh(c, "fsh") || highNormal(c, "fsh", 0.15);
  if (!amhLow && !fshHigh) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  const missing: string[] = [];
  const caut: string[] = [];

  if (amhLow) { signals.push(describe(c, "amh") + " — low for age"); bio.push("amh"); }
  if (fshHigh) { signals.push(describe(c, "fsh")); bio.push("fsh"); }
  if (has(c, "e2")) { signals.push(describe(c, "e2") + " (same-draw oestradiol)"); bio.push("e2"); }

  // Gating — FSH/E2 are only a clean reserve signal on a day 2–5 draw, off hormonal contraception.
  let strength: Strength = amhLow && fshHigh ? "strong" : "moderate";
  if (fshHigh && !cleanFollicularDraw(c, "fsh")) {
    caut.push("FSH is only a clean ovarian-reserve signal on a cycle day 2–5 draw — timing here is uncertain.");
    missing.push("a day 2–5 FSH/oestradiol draw");
    strength = amhLow ? "moderate" : "weak";
  }
  if (onHormonalContra(c)) {
    caut.push("Hormonal contraception suppresses FSH and oestradiol, so these values under-read true reserve.");
    strength = "weak";
  }
  if (!has(c, "e2")) missing.push("same-day oestradiol");
  if (!has(c, "amh")) missing.push("AMH");
  missing.push("antral follicle count (AFC) on ultrasound");

  // AMH is cycle-independent, so a low AMH stands on its own even without timing.
  if (amhLow && !fshHigh && strength === "weak") strength = "moderate";

  return {
    id: "ovarian_reserve", name: "Ovarian reserve signal",
    baseStrength: strength, matchedSignals: signals,
    missingEvidence: missing, cautions: caut, biomarkerIds: bio, symptomKeys: [],
  };
};

const ovulatoryDysfunction: Detector = (c) => {
  const prog = m(c, "prog");
  const lutealLowProg = !!prog && prog.cyclePhase === "Luteal" && (isLow(c, "prog") || lowNormal(c, "prog", 0.3));
  const lhFshRatio = (m(c, "lh")?.value && m(c, "fsh")?.value)
    ? m(c, "lh")!.value / m(c, "fsh")!.value : null;
  const highRatio = lhFshRatio != null && lhFshRatio >= 2;
  const irregular = c.profile?.cycle_regularity === "irregular" || c.profile?.cycle_regularity === "absent" || sym(c, "irregular_cycles");

  if (!lutealLowProg && !highRatio && !irregular) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  const missing: string[] = [];
  const caut: string[] = [];
  const symptomKeys: string[] = [];

  if (lutealLowProg) { signals.push(describe(c, "prog") + " in the luteal phase"); bio.push("prog"); }
  else if (prog && prog.cyclePhase !== "Luteal") {
    caut.push("Progesterone here was not drawn in the luteal phase, so it can't confirm or rule out ovulation.");
    missing.push("a luteal-phase progesterone (~7 days after ovulation)");
  } else if (!prog) {
    missing.push("a luteal-phase progesterone (~7 days after ovulation)");
  }
  if (highRatio) { signals.push(`LH:FSH ratio elevated (${lhFshRatio!.toFixed(1)})`); bio.push("lh", "fsh"); }
  if (irregular) signals.push("Irregular / absent cycles reported");
  if (sym(c, "irregular_cycles")) symptomKeys.push("irregular_cycles");

  return {
    id: "ovulatory_dysfunction", name: "Possible ovulatory dysfunction",
    baseStrength: lutealLowProg && (highRatio || irregular) ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing, cautions: caut,
    biomarkerIds: bio, symptomKeys,
  };
};

const pcosAndrogen: Detector = (c) => {
  const androgen = isHigh(c, "testo") || highNormal(c, "testo", 0.15) || isHigh(c, "dheas") || isLow(c, "shbg");
  const lhFshRatio = (m(c, "lh")?.value && m(c, "fsh")?.value)
    ? m(c, "lh")!.value / m(c, "fsh")!.value : null;
  const highRatio = lhFshRatio != null && lhFshRatio >= 2;
  const androgenSymptom = sym(c, "acne") || sym(c, "hirsutism") || sym(c, "hair_shedding");
  const irregular = c.profile?.cycle_regularity === "irregular" || sym(c, "irregular_cycles") || c.profile?.life_stage === "endo_pcos_support";

  const core = (androgen ? 1 : 0) + (highRatio ? 1 : 0) + ((androgenSymptom && irregular) ? 1 : 0);
  if (core < 2 && !(androgen && (androgenSymptom || irregular))) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  const missing: string[] = [];
  const symptomKeys: string[] = [];

  for (const id of ["testo", "dheas", "shbg"]) if (has(c, id) && (isHigh(c, id) || isLow(c, id) || highNormal(c, id, 0.15))) { signals.push(describe(c, id)); bio.push(id); }
  if (highRatio) { signals.push(`LH:FSH ratio elevated (${lhFshRatio!.toFixed(1)})`); bio.push("lh", "fsh"); }
  if (irregular) signals.push("Irregular cycles");
  for (const k of ["acne", "hirsutism", "hair_shedding"]) if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  // Metabolic overlap strengthens the picture.
  for (const id of ["ins", "hba1c", "tghdl"]) if (has(c, id) && (isHigh(c, id) || highNormal(c, id, 0.2))) { signals.push(describe(c, id)); bio.push(id); }

  if (!has(c, "testo")) missing.push("total testosterone + SHBG (free androgen index)");
  if (!has(c, "dheas")) missing.push("DHEA-S");

  const caut = ["PCOS is a clinical diagnosis (Rotterdam criteria) — labs support but don't confirm it; ultrasound and a clinician are needed."];
  return {
    id: "pcos_androgen", name: "PCOS / metabolic-androgen pattern",
    baseStrength: core >= 3 ? "strong" : "moderate",
    matchedSignals: signals, missingEvidence: missing, cautions: caut,
    biomarkerIds: bio, symptomKeys,
  };
};


const perimenopause: Detector = (c) => {
  const age = c.age ?? 0;
  if (age < 40 && c.profile?.life_stage !== "perimenopause") return null;
  const fshHigh = isHigh(c, "fsh") || highNormal(c, "fsh", 0.15);
  const fshCV = historyCV("fsh");
  const fshVariable = fshCV != null && fshCV > 0.3;
  const vasomotor = sym(c, "hot_flashes") || sym(c, "night_sweats");
  const cycleChange = c.profile?.cycle_regularity === "irregular" || sym(c, "irregular_cycles");

  if (!fshHigh && !fshVariable && !vasomotor) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  const symptomKeys: string[] = [];
  if (fshHigh) { signals.push(describe(c, "fsh")); bio.push("fsh"); }
  if (fshVariable) signals.push("FSH varies notably across recent draws");
  if (vasomotor) for (const k of ["hot_flashes", "night_sweats"]) if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  if (cycleChange) signals.push("Cycle length / regularity changing");
  if (age) signals.push(`Age ${age}`);

  const caut = ["A single hormone snapshot is unreliable in the menopause transition — symptoms and cycle history matter more than one FSH value."];
  return {
    id: "perimenopause", name: "Perimenopause transition",
    baseStrength: vasomotor && (fshHigh || fshVariable) ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: [], cautions: caut,
    biomarkerIds: bio, symptomKeys,
  };
};

const underFueling: Detector = (c) => {
  const ft3Low = isLow(c, "ft3") || lowNormal(c, "ft3", 0.25);
  const ferLow = isLow(c, "fer") || lowNormal(c, "fer", 0.3);
  const lowSexHormones = isLow(c, "e2") || isLow(c, "testo") || isLow(c, "lh");
  const lowBmi = m(c, "bmi") != null && m(c, "bmi")!.value < 19;
  const performanceStage = c.profile?.life_stage === "performance";

  const signalCount = [ft3Low, ferLow, lowSexHormones, lowBmi].filter(Boolean).length;
  if (signalCount < 2 && !(performanceStage && signalCount >= 1)) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  const symptomKeys: string[] = [];
  if (ft3Low) { signals.push(describe(c, "ft3") + " — low active thyroid hormone"); bio.push("ft3"); }
  if (ferLow) { signals.push(describe(c, "fer")); bio.push("fer"); }
  for (const id of ["e2", "testo", "lh"]) if (isLow(c, id)) { signals.push(describe(c, id)); bio.push(id); }
  if (lowBmi) { signals.push(describe(c, "bmi")); bio.push("bmi"); }
  if (performanceStage) signals.push("Performance / high-training life stage");
  for (const k of ["fatigue", "cold_intolerance", "low_libido", "sleep_issues"]) if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }

  return {
    id: "under_fueling", name: "Under-fuelling / stress-axis pattern",
    baseStrength: signalCount >= 3 ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: !has(c, "ft3") ? ["free T3"] : [],
    cautions: ["This pattern often reflects low energy availability (intake vs training) rather than primary disease — fuelling and load are the first levers."],
    biomarkerIds: bio, symptomKeys,
  };
};


const boneMineralAxis: Detector = (c) => {
  const vdLow = isLow(c, "vd") || lowNormal(c, "vd", 0.25);
  if (!vdLow) return null;
  const signals: string[] = [describe(c, "vd")];
  const bio = ["vd"];
  for (const id of ["ca", "cca", "phos", "alp", "mg"]) {
    if (has(c, id) && (isHigh(c, id) || isLow(c, id))) { signals.push(describe(c, id)); bio.push(id); }
  }
  const missing: string[] = [];
  if (!has(c, "ca")) missing.push("serum calcium");
  if (!has(c, "phos")) missing.push("phosphate");

  // Sprint U W5 — locale context. Low vitamin D in a tropical/subtropical climate
  // is more often lifestyle-driven (sun avoidance, indoor work, sunscreen) than a
  // true storage deficiency, so downgrade confidence one tier and add a context
  // caveat. The cardinal case of isLow + ≥2 markers normally lands at "moderate";
  // sunny-climate users with the same pattern land at "weak".
  const sunnyClimate = c.profile?.latitude_band === "tropical" || c.profile?.latitude_band === "subtropical";
  const cardinal = isLow(c, "vd") && bio.length >= 2;
  const baseStrength: Strength = cardinal && !sunnyClimate ? "moderate" : "weak";

  const cautions: string[] = ["Low vitamin D is common and usually correctable — context (sun, indoor lifestyle, pigmentation) matters more than the number alone."];
  if (sunnyClimate) {
    cautions.push("Low vitamin D in a tropical/subtropical climate is more often lifestyle-driven (sun avoidance, sunscreen, indoor work) than a true storage deficiency — repeat after a fortnight of regular midday sun before supplementing.");
  }

  return {
    id: "bone_mineral_axis", name: "Vitamin D / bone-mineral axis",
    baseStrength,
    matchedSignals: signals, missingEvidence: missing,
    cautions,
    biomarkerIds: bio, symptomKeys: [],
  };
};

const functionalBVitamin: Detector = (c) => {
  const homoHigh = isHigh(c, "homo");
  const b12Low = isLow(c, "vb12") || lowNormal(c, "vb12", 0.25);
  const folLow = isLow(c, "fol") || lowNormal(c, "fol", 0.25);
  if (!homoHigh && !(b12Low || folLow)) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (homoHigh) { signals.push(describe(c, "homo") + " — a functional marker of B-vitamin status"); bio.push("homo"); }
  if (b12Low) { signals.push(describe(c, "vb12")); bio.push("vb12"); }
  if (folLow) { signals.push(describe(c, "fol")); bio.push("fol"); }

  return {
    id: "functional_b_vitamin", name: "Functional B-vitamin status",
    baseStrength: homoHigh && (b12Low || folLow) ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: !has(c, "homo") ? ["homocysteine (or MMA) to confirm a functional deficiency"] : [],
    cautions: [],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const dementiaPreventionRisk: Detector = (c) => {
  const cvRisk = (isHigh(c, "apob") || highNormal(c, "apob", 0.15))
              || (isHigh(c, "ldl")  || highNormal(c, "ldl",  0.1))
              || isHigh(c, "lpa");
  const homoRisk = isHigh(c, "homo") || highNormal(c, "homo", 0.2);
  if (!cvRisk && !homoRisk) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  for (const id of ["apob", "ldl", "lpa"] as const) {
    if (has(c, id) && (isHigh(c, id) || highNormal(c, id, 0.15))) {
      signals.push(describe(c, id)); bio.push(id);
    }
  }
  if (homoRisk) { signals.push(describe(c, "homo") + " — modifiable dementia risk factor"); bio.push("homo"); }
  const famNeuro = /cardio|heart|cholesterol|stroke|dementia|alzheimer/i.test(c.profile?.family_history ?? "");
  if (famNeuro) signals.push("Family history of cardiovascular or neurological disease");

  const missing: string[] = [];
  if (!has(c, "sbp") && !has(c, "dbp")) missing.push("Blood pressure");
  if (!has(c, "hba1c")) missing.push("HbA1c (completes the metabolic risk picture)");
  if (!has(c, "homo"))  missing.push("Homocysteine — modifiable cardio/brain risk marker");

  const protective = collectProtective(c, [
    ["hba1c", "protective metabolic control"],
    ["homo",  "protective methylation status"],
    ["sbp",   "protective blood pressure"],
    ["crp",   "protective inflammation status"],
  ]);

  return {
    id: "dementia_prevention",
    name: "Brain health — long-term risk trajectory",
    baseStrength: (cvRisk && homoRisk) || famNeuro ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: missing,
    cautions: ["This is a long-range risk signal, not a current diagnosis — cardiovascular risk factors are largely modifiable."],
    biomarkerIds: bio, symptomKeys: [],
    protectiveContext: protective.lines,
    protectiveBiomarkerIds: protective.ids,
  };
};

const boneDensityTrajectory: Detector = (c) => {
  const vdSuboptimal = m(c, "vd")?.status === "borderline"
                    || isLow(c, "vd") || lowNormal(c, "vd", 0.25);
  const lifeStagePeri = /perimenopause|post.?menopause/i.test(c.profile?.life_stage ?? "");
  const ageRisk = (c.age ?? 0) >= 40;

  if (!vdSuboptimal && !lifeStagePeri) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "vd")) { signals.push(describe(c, "vd") + " — suboptimal for bone remodelling"); bio.push("vd"); }
  if (has(c, "ca")) { signals.push(describe(c, "ca")); bio.push("ca"); }
  if (lifeStagePeri) signals.push("Perimenopausal life stage — estrogen decline accelerates bone loss");
  else if (ageRisk) signals.push("Age 40+ — bone density maintenance becomes increasingly important");

  const protective = collectProtective(c, [
    ["ca",   "in-range calcium — bone mineral building block intact"],
    ["phos", "in-range phosphate — bone mineral building block intact"],
    ["mg",   "in-range magnesium — cofactor for vitamin D activation"],
  ]);
  return {
    id: "bone_density_trajectory",
    name: "Bone density — long-term trajectory",
    baseStrength: lifeStagePeri ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: ["DEXA scan for a current bone density baseline", "Dietary calcium intake assessment"],
    cautions: ["Suboptimal vitamin D is common and correctable — one value doesn't predict osteoporosis."],
    biomarkerIds: bio, symptomKeys: [],
    protectiveContext: protective.lines,
    protectiveBiomarkerIds: protective.ids,
  };
};

// ── Cardiovascular / Lipid ────────────────────────────────────────────────────

const atherogenicLipidBurden: Detector = (c) => {
  const apobHigh = isHigh(c, "apob") || highNormal(c, "apob", 0.15);
  const ldlHigh  = isHigh(c, "ldl")  || highNormal(c, "ldl",  0.1);
  const tcHigh   = isHigh(c, "tc");
  if (!apobHigh && !ldlHigh && !tcHigh) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (apobHigh && has(c, "apob")) { signals.push(describe(c, "apob") + " — atherogenic particle count"); bio.push("apob"); }
  if (ldlHigh  && has(c, "ldl"))  { signals.push(describe(c, "ldl")); bio.push("ldl"); }
  if (tcHigh   && has(c, "tc"))   { signals.push(describe(c, "tc")); bio.push("tc"); }
  if (isHigh(c, "lpa") && has(c, "lpa")) { signals.push(describe(c, "lpa") + " — adds inherited particle burden"); bio.push("lpa"); }

  const missing: string[] = [];
  if (!has(c, "apob")) missing.push("ApoB — the most direct measure of atherogenic particle number; LDL-C alone understates risk");
  if (!has(c, "lpa"))  missing.push("Lp(a) — a once-in-a-lifetime inherited-risk check");

  const protective = collectProtective(c, [
    ["hdl", "protective HDL — atheroprotective lipoprotein"],
    ["crp", "protective inflammation status"],
  ]);

  const strength: Strength = apobHigh && (ldlHigh || isHigh(c, "lpa")) ? "strong" : ldlHigh ? "moderate" : "weak";
  return {
    id: "atherogenic_lipid_burden", name: "Cholesterol particle burden",
    baseStrength: strength,
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["LDL-C alone understates risk — particle number (ApoB) is the primary driver of atherosclerotic plaque. Total cholesterol is the least informative of these markers."],
    biomarkerIds: bio, symptomKeys: [],
    protectiveContext: protective.lines, protectiveBiomarkerIds: protective.ids,
  };
};

const cardiometabolicRisk: Detector = (c) => {
  const apobHigh = isHigh(c, "apob") || highNormal(c, "apob", 0.15);
  const ldlHigh  = isHigh(c, "ldl")  || highNormal(c, "ldl",  0.1);
  const tcHigh   = isHigh(c, "tc");
  if (!apobHigh && !ldlHigh && !tcHigh) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (apobHigh && has(c, "apob")) { signals.push(describe(c, "apob") + " — atherogenic particle count"); bio.push("apob"); }
  if (ldlHigh  && has(c, "ldl"))  { signals.push(describe(c, "ldl")); bio.push("ldl"); }
  if (tcHigh   && has(c, "tc"))   { signals.push(describe(c, "tc")); bio.push("tc"); }
  if (isHigh(c, "lpa") && has(c, "lpa")) { signals.push(describe(c, "lpa") + " — inherited particle burden"); bio.push("lpa"); }

  const missing: string[] = [];
  if (!has(c, "apob")) missing.push("ApoB — direct measure of atherogenic particle number");
  if (!has(c, "lpa"))  missing.push("Lp(a) — a once-in-a-lifetime inherited-risk check");

  const protective = collectProtective(c, [
    ["hdl",   "protective HDL — atheroprotective lipoprotein"],
    ["hba1c", "protective metabolic control"],
    ["crp",   "protective inflammation status"],
  ]);

  const strength: Strength = apobHigh && (ldlHigh || isHigh(c, "lpa")) ? "strong" : ldlHigh ? "moderate" : "weak";
  return {
    id: "cardiometabolic_risk",
    name: "Cardiometabolic risk cluster",
    baseStrength: strength,
    matchedSignals: signals,
    missingEvidence: missing,
    cautions: ["ApoB is the primary driver of atherosclerotic plaque — LDL-C alone understates risk. Lp(a) is genetically set and measured once."],
    biomarkerIds: bio,
    symptomKeys: [],
    protectiveContext: protective.lines,
    protectiveBiomarkerIds: protective.ids,
  };
};

const inheritedLipidRisk: Detector = (c) => {
  const lpaHigh    = isHigh(c, "lpa");
  const famHistory = /cholesterol|ascvd|heart attack|cardiac|premature cardiovascular/i.test(c.profile?.family_history ?? "");
  if (!lpaHigh && !famHistory) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (lpaHigh && has(c, "lpa")) { signals.push(describe(c, "lpa") + " — genetically-set inherited risk"); bio.push("lpa"); }
  if (famHistory) signals.push("Family history of premature cardiovascular disease or hypercholesterolaemia");

  const missing: string[] = [];
  if (!has(c, "lpa")) missing.push("Lp(a) — measure at least once as an adult; it is genetically stable and does not change meaningfully with lifestyle");

  return {
    id: "inherited_lipid_risk", name: "Inherited lipid risk",
    baseStrength: lpaHigh && famHistory ? "strong" : lpaHigh ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Lp(a) is genetically set — it is measured once, not repeatedly. It changes how aggressively modifiable risk factors should be managed, not replaced by lifestyle change alone."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const triglycerideMetabolicPattern: Detector = (c) => {
  const trigHigh = isHigh(c, "trig") || highNormal(c, "trig", 0.2);
  if (!trigHigh) return null;

  const signals: string[] = [describe(c, "trig")];
  const bio: string[] = ["trig"];
  const metabolicHits: string[] = [];

  if (isLow(c, "hdl") || lowNormal(c, "hdl", 0.2)) { signals.push(describe(c, "hdl") + " — HDL often falls with TG"); bio.push("hdl"); metabolicHits.push("hdl"); }
  if (valAtLeast(c, "hba1c", 5.7)) { signals.push(describe(c, "hba1c")); bio.push("hba1c"); metabolicHits.push("hba1c"); }
  if (isHigh(c, "glu") || valAtLeast(c, "glu", 5.6)) { signals.push(describe(c, "glu")); bio.push("glu"); metabolicHits.push("glu"); }
  if (isHigh(c, "ins") || highNormal(c, "ins", 0.2)) { signals.push(describe(c, "ins")); bio.push("ins"); metabolicHits.push("ins"); }
  if (isHigh(c, "alt") || highNormal(c, "alt", 0.2)) { signals.push(describe(c, "alt") + " — hepatic fat can raise TG"); bio.push("alt"); metabolicHits.push("alt"); }

  const missing: string[] = [];
  if (!has(c, "ins")) missing.push("Fasting insulin — to assess the metabolic driver of TG elevation");
  if (!has(c, "hba1c")) missing.push("HbA1c — to check glucose regulation");

  const caut: string[] = [];
  if (metabolicHits.length >= 2)
    caut.push("This pattern overlaps with insulin resistance — they reflect the same metabolic upstream. If insulin resistance is also noted, these are the same story.");

  return {
    id: "triglyceride_metabolic_pattern", name: "Triglyceride-metabolic pattern",
    baseStrength: metabolicHits.length >= 2 ? "strong" : metabolicHits.length === 1 ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing, cautions: caut,
    biomarkerIds: bio, symptomKeys: [],
  };
};

const bloodPressureVascularLoad: Detector = (c) => {
  const sbpHigh = isHigh(c, "sbp") || valAtLeast(c, "sbp", 130);
  const dbpHigh = isHigh(c, "dbp") || valAtLeast(c, "dbp", 80);
  if (!sbpHigh && !dbpHigh) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (sbpHigh && has(c, "sbp")) { signals.push(describe(c, "sbp")); bio.push("sbp"); }
  if (dbpHigh && has(c, "dbp")) { signals.push(describe(c, "dbp")); bio.push("dbp"); }

  const organHits: string[] = [];
  if (isLow(c, "egfr") || isHigh(c, "creat")) { signals.push(describe(c, "egfr") + " — end-organ signal"); bio.push("egfr"); organHits.push("egfr"); }
  if (isHigh(c, "ualb")) { signals.push(describe(c, "ualb") + " — kidney leakage under pressure"); bio.push("ualb"); organHits.push("ualb"); }

  const missing: string[] = [];
  if (!has(c, "ualb") && !has(c, "ucr")) missing.push("Urine albumin/creatinine ratio — to check for kidney strain from blood pressure");
  if (!has(c, "egfr") && !has(c, "creat")) missing.push("eGFR / creatinine — kidney filtration check");

  return {
    id: "blood_pressure_vascular_load", name: "Blood pressure vascular load",
    baseStrength: (sbpHigh || dbpHigh) && organHits.length > 0 ? "strong" : (sbpHigh || dbpHigh) ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Blood pressure varies with hydration, stress, and measurement technique — a single reading is context only. The significance is in repeated measurements and any associated organ signals."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

// ── Metabolic ─────────────────────────────────────────────────────────────────

const prediabetesGlycemicDrift: Detector = (c) => {
  const hba1cBorderline = valAtLeast(c, "hba1c", 5.7);
  const gluBorderline   = isHigh(c, "glu") || valAtLeast(c, "glu", 5.6);
  if (!hba1cBorderline && !gluBorderline) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (hba1cBorderline && has(c, "hba1c")) { signals.push(describe(c, "hba1c")); bio.push("hba1c"); }
  if (gluBorderline   && has(c, "glu"))   { signals.push(describe(c, "glu")); bio.push("glu"); }
  if (isHigh(c, "ins") || highNormal(c, "ins", 0.2)) { signals.push(describe(c, "ins")); bio.push("ins"); }
  if (isHigh(c, "homa") || valAtLeast(c, "homa", 2.0)) { signals.push(describe(c, "homa")); bio.push("homa"); }

  const missing: string[] = [];
  if (!has(c, "ins")) missing.push("Fasting insulin — reveals compensatory hyperinsulinaemia before HbA1c rises");
  if (!has(c, "hba1c") && !has(c, "glu")) missing.push("HbA1c — 3-month glucose average");

  const hba1cVal = m(c, "hba1c")?.value ?? 0;
  const strength: Strength = hba1cVal >= 6.0 && gluBorderline ? "strong"
    : hba1cBorderline && signals.length >= 2 ? "moderate" : "weak";

  return {
    id: "prediabetes_glycemic_drift", name: "Blood sugar drift",
    baseStrength: strength,
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Borderline HbA1c and glucose are highly modifiable with diet, activity, and sleep. This is an early window, not a diabetes finding."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const hyperinsulinemiaPattern: Detector = (c) => {
  if (!has(c, "ins")) return null;
  if (!isHigh(c, "ins") && !highNormal(c, "ins", 0.2)) return null;

  const signals: string[] = [describe(c, "ins")];
  const bio: string[] = ["ins"];
  let strengthBumped = false;

  if (isHigh(c, "homa") || valAtLeast(c, "homa", 2.0)) { signals.push(describe(c, "homa")); bio.push("homa"); strengthBumped = true; }
  if (inRange(c, "hba1c") && has(c, "hba1c")) { signals.push(describe(c, "hba1c") + " — HbA1c still normal, but insulin is compensating"); bio.push("hba1c"); strengthBumped = true; }
  if ((isHigh(c, "tghdl") || valAtLeast(c, "tghdl", 1.7)) && has(c, "tghdl")) { signals.push(describe(c, "tghdl")); bio.push("tghdl"); }

  const missing: string[] = [];
  if (!has(c, "homa"))  missing.push("HOMA-IR — a derived measure of insulin resistance from fasting glucose and insulin");
  if (!has(c, "hba1c")) missing.push("HbA1c — to check if glucose regulation has started to slip");

  return {
    id: "hyperinsulinemia_pattern", name: "High insulin load",
    baseStrength: strengthBumped ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Early metabolic dysfunction can show up in fasting insulin before HbA1c rises — this is a 'pay attention' signal, not a diabetes finding. Insulin assay methods vary; interpret in context."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const metabolicSyndromeCluster: Detector = (c) => {
  // IDF/ATP-III metabolic syndrome: ≥3 of 5 criteria
  const adiposity = valAtLeast(c, "bmi", 25) || isHigh(c, WC_ID) || isHigh(c, "whr") || isHigh(c, "whtr");
  const trigCrit  = isHigh(c, "trig") || highNormal(c, "trig", 0.15);
  const hdlCrit   = isLow(c, "hdl")  || lowNormal(c, "hdl",  0.2);
  const bpCrit    = isHigh(c, "sbp") || valAtLeast(c, "sbp", 130);
  const gluCrit   = valAtLeast(c, "glu", 5.6) || valAtLeast(c, "hba1c", 5.7);

  const hits = [adiposity, trigCrit, hdlCrit, bpCrit, gluCrit].filter(Boolean).length;
  if (hits < 3) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (adiposity) { signals.push("Central adiposity"); if (has(c, "bmi")) bio.push("bmi"); }
  if (trigCrit  && has(c, "trig"))  { signals.push(describe(c, "trig")); bio.push("trig"); }
  if (hdlCrit   && has(c, "hdl"))   { signals.push(describe(c, "hdl")); bio.push("hdl"); }
  if (bpCrit    && has(c, "sbp"))   { signals.push(describe(c, "sbp")); bio.push("sbp"); }
  if (gluCrit)  {
    if (has(c, "glu"))   { signals.push(describe(c, "glu")); bio.push("glu"); }
    if (has(c, "hba1c")) { signals.push(describe(c, "hba1c")); bio.push("hba1c"); }
  }

  return {
    id: "metabolic_syndrome_cluster", name: "Metabolic syndrome cluster",
    baseStrength: hits >= 4 ? "strong" : "moderate",
    matchedSignals: signals, missingEvidence: [],
    cautions: ["This is a risk-factor cluster — if insulin resistance or blood sugar drift patterns are also noted, they reflect the same metabolic picture and should be read together, not as separate problems."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

// ── Liver ─────────────────────────────────────────────────────────────────────

const fattyLiverRiskPattern: Detector = (c) => {
  const liverSignal = isHigh(c, "alt") || isHigh(c, "ast");
  if (!liverSignal) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "alt")) { signals.push(describe(c, "alt")); bio.push("alt"); }
  if (has(c, "ast")) { signals.push(describe(c, "ast")); bio.push("ast"); }
  if (has(c, "ggt") && isHigh(c, "ggt")) { signals.push(describe(c, "ggt")); bio.push("ggt"); }

  const metabolicHits: string[] = [];
  if (isHigh(c, "trig") || highNormal(c, "trig", 0.15)) { signals.push(describe(c, "trig")); bio.push("trig"); metabolicHits.push("trig"); }
  if (valAtLeast(c, "hba1c", 5.7)) { signals.push(describe(c, "hba1c")); bio.push("hba1c"); metabolicHits.push("hba1c"); }
  if (isHigh(c, "glu") || valAtLeast(c, "glu", 5.6)) { signals.push(describe(c, "glu")); bio.push("glu"); metabolicHits.push("glu"); }
  if (isHigh(c, "ins") || highNormal(c, "ins", 0.2)) { signals.push(describe(c, "ins")); bio.push("ins"); metabolicHits.push("ins"); }
  if (valAtLeast(c, "bmi", 25) || isHigh(c, WC_ID)) { signals.push("Adiposity signal"); metabolicHits.push("bmi"); }

  if (metabolicHits.length < 1) return null;

  const missing: string[] = [];
  if (!has(c, "plt")) missing.push("Platelet count — ask your doctor to calculate a FIB-4 score from this panel to screen for liver fibrosis");
  if (!has(c, "ins")) missing.push("Fasting insulin — to confirm the metabolic driver");
  missing.push("Liver ultrasound — blood tests alone cannot confirm fatty liver; imaging is the next step");

  return {
    id: "fatty_liver_risk_pattern", name: "Fatty liver risk signal",
    baseStrength: isHigh(c, "alt") && metabolicHits.length >= 2 ? "strong" : isHigh(c, "alt") ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Elevated liver enzymes in a metabolic context suggest fatty accumulation risk — but strenuous exercise and alcohol can also raise ALT. Imaging is needed to confirm fatty liver."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const liverInjuryPattern: Detector = (c) => {
  if (!isHigh(c, "alt") && !isHigh(c, "ast") && !isHigh(c, "ggt")) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  for (const id of ["alt", "ast", "ggt", "bili", "alp"] as const) {
    if (has(c, id) && isHigh(c, id)) { signals.push(describe(c, id)); bio.push(id); }
  }

  const altAstHigh = isHigh(c, "alt") || isHigh(c, "ast");
  const biliary    = (isHigh(c, "alp") || isHigh(c, "ggt")) && !altAstHigh;
  const mixed      = altAstHigh && (isHigh(c, "alp") || isHigh(c, "ggt"));

  const caut = ["Elevated liver enzymes have many causes: strenuous exercise, alcohol, herbal supplements, viral illness, and medications. Time of measurement and context matter."];
  if (biliary) caut.push("The predominant elevation is in ALP/GGT — more consistent with a biliary or cholestatic direction than hepatocellular injury.");
  if (mixed)   caut.push("Both hepatocellular (ALT/AST) and biliary (ALP/GGT) markers are elevated — a mixed pattern that warrants clinical assessment.");

  return {
    id: "liver_injury_pattern", name: "Liver irritation pattern",
    baseStrength: isHigh(c, "alt") && isHigh(c, "ast") ? "strong" : "moderate",
    matchedSignals: signals,
    missingEvidence: [
      "Liver ultrasound — to assess liver architecture",
      "Hepatitis B/C serology — if no clear metabolic or medication cause",
      "Medication and supplement review with your prescriber",
    ],
    cautions: caut, biomarkerIds: bio, symptomKeys: [],
  };
};

const cholestaticBiliaryPattern: Detector = (c) => {
  if (!isHigh(c, "alp")) return null;
  if (!isHigh(c, "ggt") && !isHigh(c, "bili")) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "alp"))  { signals.push(describe(c, "alp")); bio.push("alp"); }
  if (has(c, "ggt"))  { signals.push(describe(c, "ggt")); bio.push("ggt"); }
  if (has(c, "bili")) { signals.push(describe(c, "bili")); bio.push("bili"); }

  return {
    id: "cholestatic_biliary_pattern", name: "Bile-flow pattern",
    baseStrength: isHigh(c, "alp") && isHigh(c, "ggt") && isHigh(c, "bili") ? "strong"
      : isHigh(c, "alp") && (isHigh(c, "ggt") || isHigh(c, "bili")) ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: [
      "Biliary tract ultrasound — to visualise bile ducts and gallbladder",
      "ALP isoforms — if bone vs. liver origin is unclear (bone disease and pregnancy also raise ALP)",
    ],
    cautions: ["High ALP + GGT/bilirubin can point to bile duct or liver congestion — but bone growth, pregnancy, and medications can also raise ALP. Context is essential."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const liverMedicationSafety: Detector = (c) => {
  if (!isHigh(c, "alt") && !isHigh(c, "ast") && !isHigh(c, "ggt")) return null;

  const medRe = /statin|atorvastatin|rosuvastatin|simvastatin|red yeast|fertility|clomid|letrozole|isotretinoin|roaccutane|antifungal|fluconazole|methotrexate|amiodarone|valproate|augmentin|amoxicillin|paracetamol|acetaminophen|herbal|supplement/i;
  if (!hasActiveEvent(c, medRe, ["medication", "supplement"])) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  for (const id of ["alt", "ast", "ggt"] as const) {
    if (has(c, id) && isHigh(c, id)) { signals.push(describe(c, id)); bio.push(id); }
  }

  const activeMeds = c.lifeEvents
    .filter(e => ["medication", "supplement"].includes(e.kind) && medRe.test(e.label))
    .map(e => e.label);
  if (activeMeds.length > 0) signals.push(`Active: ${activeMeds.join(", ")}`);

  return {
    id: "liver_medication_safety", name: "Liver medication safety context",
    baseStrength: "moderate",
    matchedSignals: signals, missingEvidence: [],
    cautions: ["This flag is not a diagnosis — it notes that a rising liver enzyme while on this medication or supplement is a conversation to have with your prescriber before continuing."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

// ── Kidney ────────────────────────────────────────────────────────────────────

const kidneyFiltrationPattern: Detector = (c) => {
  if (!isLow(c, "egfr") && !isLow(c, "egfrc") && !isHigh(c, "creat")) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "egfr"))  { signals.push(describe(c, "egfr")); bio.push("egfr"); }
  if (has(c, "egfrc")) { signals.push(describe(c, "egfrc")); bio.push("egfrc"); }
  if (has(c, "creat")) { signals.push(describe(c, "creat")); bio.push("creat"); }
  if (has(c, "cysc") && (isHigh(c, "cysc") || isLow(c, "egfrc"))) { signals.push(describe(c, "cysc") + " — cystatin C-based eGFR"); bio.push("cysc"); }

  const missing: string[] = [];
  if (!has(c, "cysc")) missing.push("Cystatin C — a more accurate eGFR than creatinine alone, especially in lean or muscular individuals");
  if (!has(c, "ualb")) missing.push("Urine albumin/creatinine ratio — to check whether the kidney is leaking protein alongside the filtration issue");

  return {
    id: "kidney_filtration_pattern", name: "Kidney filtration signal",
    baseStrength: isLow(c, "egfr") || isLow(c, "egfrc") ? "strong" : isHigh(c, "creat") ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["eGFR from creatinine alone can be misleading in very muscular or very lean individuals — cystatin C gives a more accurate picture. A single reading may also reflect dehydration or recent high protein intake."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const kidneyLeakagePattern: Detector = (c) => {
  if (!isHigh(c, "ualb") && !isHigh(c, "uprot")) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (isHigh(c, "ualb") && has(c, "ualb")) { signals.push(describe(c, "ualb") + " — protein leaking through the kidney filter"); bio.push("ualb"); }
  if (isHigh(c, "uprot") && has(c, "uprot")) { signals.push(describe(c, "uprot")); bio.push("uprot"); }
  if (isLow(c, "egfr")) { signals.push(describe(c, "egfr") + " — filtration and leakage both impaired"); bio.push("egfr"); }

  const missing: string[] = [];
  if (!has(c, "ualb")) missing.push("Urine albumin/creatinine ratio — the most sensitive test for early kidney leakage; confirm with a second morning sample");
  if (!has(c, "egfr")) missing.push("eGFR — to assess filtration function alongside leakage");

  return {
    id: "kidney_leakage_pattern", name: "Kidney leakage signal",
    baseStrength: isHigh(c, "ualb") && isLow(c, "egfr") ? "strong" : isHigh(c, "ualb") ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["A single urine albumin reading can be elevated by exercise, fever, or concentrated urine — a confirmed result on two separate occasions is the clinical standard."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const cardioRenalRisk: Detector = (c) => {
  const kidneySignal = isLow(c, "egfr") || isHigh(c, "ualb") || isHigh(c, "uprot");
  if (!kidneySignal) return null;

  const cardioHits: string[] = [];
  const bioCont: string[] = [];
  if (isHigh(c, "sbp") || valAtLeast(c, "sbp", 130)) { cardioHits.push(describe(c, "sbp")); bioCont.push("sbp"); }
  if (valAtLeast(c, "hba1c", 5.7)) { cardioHits.push(describe(c, "hba1c")); bioCont.push("hba1c"); }
  if (isHigh(c, "ldl") || isHigh(c, "apob")) { cardioHits.push(describe(c, has(c, "apob") ? "apob" : "ldl")); bioCont.push(has(c, "apob") ? "apob" : "ldl"); }
  if (cardioHits.length < 1) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "egfr"))  { signals.push(describe(c, "egfr")); bio.push("egfr"); }
  if (has(c, "ualb"))  { signals.push(describe(c, "ualb")); bio.push("ualb"); }
  signals.push(...cardioHits); bio.push(...bioCont);

  const missing: string[] = [];
  if (!has(c, "ualb")) missing.push("Urine albumin/creatinine ratio — to confirm and quantify kidney leakage");

  return {
    id: "cardio_renal_risk", name: "Heart-kidney risk bridge",
    baseStrength: "moderate",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["When kidney and cardiovascular risk signals cluster together, their combined risk is greater than either alone. This cross-system pattern warrants a holistic treatment conversation, not isolated management."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

// ── Blood / Anaemia ───────────────────────────────────────────────────────────

const anemiaPattern: Detector = (c) => {
  if (!isLow(c, "hgb") && !isLow(c, "hct") && !isLow(c, "rbc")) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (isLow(c, "hgb") && has(c, "hgb")) { signals.push(describe(c, "hgb")); bio.push("hgb"); }
  if (isLow(c, "hct") && has(c, "hct")) { signals.push(describe(c, "hct")); bio.push("hct"); }
  if (isLow(c, "rbc") && has(c, "rbc")) { signals.push(describe(c, "rbc")); bio.push("rbc"); }

  return {
    id: "anemia_pattern", name: "Anaemia signal",
    baseStrength: isLow(c, "hgb") && isLow(c, "hct") ? "strong" : isLow(c, "hgb") ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: [
      "MCV and RDW — to determine the type of anaemia (small vs. large cells, uniform vs. mixed)",
      "Ferritin — to check iron stores",
      "B12 and folate — to check for macrocytic causes",
    ],
    cautions: ["The sub-type of anaemia (iron, B12/folate, chronic disease, haemolytic, inherited) determines the right action — this pattern catches that anaemia is present and needs a cause."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const microcyticAnemiaPattern: Detector = (c) => {
  if (!isLow(c, "mcv") && !isLow(c, "mch")) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (isLow(c, "mcv") && has(c, "mcv")) { signals.push(describe(c, "mcv") + " — small red cells"); bio.push("mcv"); }
  if (isLow(c, "mch") && has(c, "mch")) { signals.push(describe(c, "mch") + " — pale, underfilled cells"); bio.push("mch"); }
  if (isLow(c, "hgb") || lowNormal(c, "hgb", 0.2)) { signals.push(describe(c, "hgb")); bio.push("hgb"); }
  if (isHigh(c, "rdw")) { signals.push(describe(c, "rdw") + " — size variability, typical of iron deficiency"); bio.push("rdw"); }
  if (isLow(c, "fer") || lowNormal(c, "fer", 0.3)) { signals.push(describe(c, "fer")); bio.push("fer"); }
  if (isLow(c, "isat")) { signals.push(describe(c, "isat") + " — low iron saturation"); bio.push("isat"); }

  return {
    id: "microcytic_anemia_pattern", name: "Small-cell anaemia pattern",
    baseStrength: isLow(c, "mcv") && isLow(c, "fer") && isLow(c, "hgb") ? "strong"
      : isLow(c, "mcv") && signals.length >= 2 ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: [
      "Transferrin saturation — to distinguish iron deficiency from thalassaemia trait",
      "Haemoglobin electrophoresis — to screen for thalassaemia trait, especially in South/Southeast Asian, Mediterranean, Middle Eastern, and African populations",
    ],
    cautions: ["Low MCV has two main causes: iron deficiency (usually with high RDW) and thalassaemia trait (usually normal RDW and ferritin). In populations with higher thalassaemia prevalence, treating as iron deficiency without a diagnosis can mask the picture."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const macrocyticAnemiaPattern: Detector = (c) => {
  if (!isHigh(c, "mcv")) return null;

  const signals: string[] = [describe(c, "mcv") + " — enlarged red cells"];
  const bio: string[] = ["mcv"];
  const causes: string[] = [];

  if (isLow(c, "vb12") || lowNormal(c, "vb12", 0.25)) { signals.push(describe(c, "vb12")); bio.push("vb12"); causes.push("B12"); }
  if (isLow(c, "fol")  || lowNormal(c, "fol",  0.25)) { signals.push(describe(c, "fol")); bio.push("fol"); causes.push("folate"); }
  if (isHigh(c, "homo")) { signals.push(describe(c, "homo") + " — elevated homocysteine suggests functional B-vitamin deficiency"); bio.push("homo"); }
  if (isHigh(c, "alt") || isHigh(c, "ast")) { signals.push("Liver enzyme elevation — hepatic macrocytosis"); if (has(c, "alt")) bio.push("alt"); }
  if (isHigh(c, "tsh") || isLow(c, "tsh"))  { signals.push(describe(c, "tsh") + " — thyroid dysfunction can cause macrocytosis"); bio.push("tsh"); }

  const missing: string[] = [];
  if (!has(c, "vb12")) missing.push("Vitamin B12 — the most common correctable cause of large cells");
  if (!has(c, "fol"))  missing.push("Folate — especially relevant in pregnancy or with methotrexate / antifolate medications");

  return {
    id: "macrocytic_anemia_pattern", name: "Large-cell anaemia pattern",
    baseStrength: isHigh(c, "mcv") && causes.length > 0 ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["High MCV can reflect B12/folate deficiency, liver disease, hypothyroidism, alcohol, or certain medications (methotrexate, hydroxyurea). Identifying the cause determines the fix."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const whiteCellImmunePattern: Detector = (c) => {
  const wbcAbn  = isHigh(c, "wbc") || isLow(c, "wbc");
  const neutH   = isHigh(c, "neut");
  const lymphL  = isLow(c, "lymph");
  const monoH   = isHigh(c, "mono");
  if (!wbcAbn && !neutH && !lymphL && !monoH) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (wbcAbn  && has(c, "wbc"))   { signals.push(describe(c, "wbc")); bio.push("wbc"); }
  if (neutH   && has(c, "neut"))  { signals.push(describe(c, "neut") + " — neutrophilia suggests bacterial/stress response"); bio.push("neut"); }
  if (lymphL  && has(c, "lymph")) { signals.push(describe(c, "lymph") + " — lymphopaenia"); bio.push("lymph"); }
  if (monoH   && has(c, "mono"))  { signals.push(describe(c, "mono") + " — monocytosis"); bio.push("mono"); }

  const missing: string[] = [];
  if (!has(c, "neut") && !has(c, "lymph")) missing.push("WBC differential — to identify which cell line is abnormal and guide interpretation");

  return {
    id: "white_cell_immune_pattern", name: "White blood cell immune signal",
    baseStrength: wbcAbn && (neutH || lymphL) ? "strong" : wbcAbn ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["A single WBC reading is heavily influenced by recent illness, stress, medications, and time of draw. Trends across multiple readings and a full differential (neutrophils, lymphocytes, monocytes) are more informative than a single total WBC."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const plateletClottingInflammationPattern: Detector = (c) => {
  const pltH     = isHigh(c, "plt");
  const pltL     = isLow(c, "plt");
  const pltHighN = !pltH && !pltL && highNormal(c, "plt", 0.15);
  if (!pltH && !pltL && !pltHighN) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "plt")) { signals.push(describe(c, "plt") + (pltL ? " — low platelet count" : " — elevated platelet count")); bio.push("plt"); }
  if (isHigh(c, "crp")) { signals.push(describe(c, "crp") + " — inflammation co-signal"); bio.push("crp"); }
  if (isHigh(c, "fer") && !isLow(c, "fer")) { signals.push(describe(c, "fer") + " — elevated ferritin, possible inflammatory driver"); bio.push("fer"); }
  if (isLow(c, "fer") || lowNormal(c, "fer", 0.3)) { signals.push(describe(c, "fer") + " — iron deficiency can cause reactive thrombocytosis"); if (!bio.includes("fer")) bio.push("fer"); }

  const missing: string[] = [];
  if (!has(c, "crp")) missing.push("CRP — to check for an inflammatory driver of platelet changes");
  if (!has(c, "fer")) missing.push("Ferritin — iron deficiency is a common cause of reactive high platelets");

  return {
    id: "platelet_clotting_inflammation_pattern", name: "Platelet inflammation signal",
    baseStrength: (pltH || pltL) && isHigh(c, "crp") ? "strong" : pltH || pltL ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Reactive thrombocytosis (high platelets) is common with iron deficiency, infection, and inflammation — it usually resolves with the underlying cause. Persistently low platelets need clinical review."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

// ── Inflammation / Immune ─────────────────────────────────────────────────────

const acuteInflammationOrInfection: Detector = (c) => {
  const crpHigh  = isHigh(c, "crp");
  const neutHigh = isHigh(c, "neut");
  const wbcHigh  = isHigh(c, "wbc");
  if (!crpHigh && !(neutHigh && wbcHigh)) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (crpHigh && has(c, "crp"))  { signals.push(describe(c, "crp")); bio.push("crp"); }
  if (wbcHigh && has(c, "wbc"))  { signals.push(describe(c, "wbc")); bio.push("wbc"); }
  if (neutHigh && has(c, "neut")) { signals.push(describe(c, "neut") + " — neutrophilia consistent with acute response"); bio.push("neut"); }
  if (isHigh(c, "esr")) { signals.push(describe(c, "esr")); bio.push("esr"); }

  const symptomKeys = (["fever", "infection_recent"] as const).filter(k => sym(c, k));
  for (const k of symptomKeys) signals.push(symSig(k));

  return {
    id: "acute_inflammation_or_infection", name: "Short-term inflammation signal",
    baseStrength: crpHigh && neutHigh ? "strong" : crpHigh ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: [],
    cautions: ["An elevated CRP with recent illness or infection is expected — it reflects a healthy immune response. This pattern is concerning only if it persists well beyond recovery. Re-testing after 4–6 weeks of good health is most informative."],
    biomarkerIds: bio, symptomKeys: [...symptomKeys],
  };
};

const chronicLowGradeInflammation: Detector = (c) => {
  if (!isHigh(c, "crp") && !highNormal(c, "crp", 0.2)) return null;

  const signals: string[] = [describe(c, "crp")];
  const bio: string[] = ["crp"];
  const metabolicCo: string[] = [];

  if (isHigh(c, "fer") && !isLow(c, "fer")) { signals.push(describe(c, "fer") + " — elevated ferritin reflects chronic inflammatory state"); bio.push("fer"); metabolicCo.push("fer"); }
  if (isHigh(c, "trig") || highNormal(c, "trig", 0.15)) { signals.push(describe(c, "trig")); bio.push("trig"); metabolicCo.push("trig"); }
  if (valAtLeast(c, "bmi", 25) || isHigh(c, WC_ID)) { signals.push("Adiposity — excess adipose tissue is a chronic inflammatory driver"); metabolicCo.push("bmi"); }

  // Low CRP history CV (consistently elevated) suggests chronic rather than acute
  const crpCV = historyCV("crp");
  if (crpCV != null && crpCV < 0.4) signals.push("CRP has been consistently elevated across recent tests");

  const missing: string[] = [];
  if (!has(c, "fer")) missing.push("Ferritin — elevated ferritin alongside CRP strengthens the chronic inflammation picture");
  missing.push("hsCRP — high-sensitivity CRP gives more resolution at the low-normal range");

  return {
    id: "chronic_low_grade_inflammation", name: "Low-grade inflammation burden",
    baseStrength: isHigh(c, "crp") && metabolicCo.length >= 2 ? "strong"
      : isHigh(c, "crp") && metabolicCo.length >= 1 ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Low-grade inflammation is a risk modifier, not a diagnosis. The most common modifiable driver is metabolic excess — sleep quality, diet, and weight are the primary levers."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const allergyEosinophilPattern: Detector = (c) => {
  if (!has(c, "eosi") || (!isHigh(c, "eosi") && !highNormal(c, "eosi", 0.2))) return null;

  const signals: string[] = [describe(c, "eosi")];
  const bio: string[] = ["eosi"];
  const symptomKeys: string[] = [];

  for (const k of ["allergy", "eczema", "asthma", "rhinitis"] as const) {
    if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  }

  return {
    id: "allergy_eosinophil_pattern", name: "Allergy / eosinophil pattern",
    baseStrength: isHigh(c, "eosi") && symptomKeys.length > 0 ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: ["Total IgE — to quantify allergic sensitisation; specific IgE panel if the source is unclear"],
    cautions: ["Elevated eosinophils reflect allergy, atopy, or parasitic infection in most cases. Medications (some antibiotics, NSAIDs) can also cause eosinophilia. Very high eosinophils (hypereosinophilia) are uncommon but need specialist review."],
    biomarkerIds: bio, symptomKeys,
  };
};

// ── Nutrient / Protein ────────────────────────────────────────────────────────

const proteinNutritionPattern: Detector = (c) => {
  const albLow   = isLow(c, "alb") || lowNormal(c, "alb", 0.25);
  const tprotLow = isLow(c, "tprot");
  const globHigh = isHigh(c, "glob");
  if (!albLow && !tprotLow && !globHigh) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (albLow   && has(c, "alb"))   { signals.push(describe(c, "alb")); bio.push("alb"); }
  if (tprotLow && has(c, "tprot")) { signals.push(describe(c, "tprot")); bio.push("tprot"); }
  if (globHigh && has(c, "glob"))  { signals.push(describe(c, "glob") + " — high globulin may reflect immune activation or chronic infection"); bio.push("glob"); }

  const causes: string[] = [];
  if (isHigh(c, "crp")) { signals.push(describe(c, "crp") + " — acute inflammation is a major driver of low albumin (acute-phase reaction)"); bio.push("crp"); causes.push("inflammation"); }
  if (isLow(c, "egfr") || isHigh(c, "ualb")) { signals.push("Kidney signal — albumin can be lost in urine with kidney disease"); causes.push("kidney"); }
  if (isHigh(c, "alt") || isHigh(c, "ast"))  { signals.push("Liver enzyme elevation — liver makes albumin, so liver disease reduces it"); causes.push("liver"); }

  const missing: string[] = [];
  if (!has(c, "crp")) missing.push("CRP — essential to distinguish inflammation-driven low albumin from nutritional depletion; these require different responses");

  return {
    id: "protein_nutrition_pattern", name: "Protein / nutrition signal",
    baseStrength: albLow && causes.length >= 1 ? "strong" : albLow ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Low albumin is non-specific — acute illness, inflammation, kidney protein loss, liver disease, and malnutrition all lower it. CRP context is essential to guide the right next step."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const electrolyteHydrationPattern: Detector = (c) => {
  const naAbn = isHigh(c, "na") || isLow(c, "na");
  const kAbn  = isHigh(c, "k")  || isLow(c, "k");
  const clAbn = isHigh(c, "cl") || isLow(c, "cl");
  if (!naAbn && !kAbn && !clAbn) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (naAbn && has(c, "na")) { signals.push(describe(c, "na")); bio.push("na"); }
  if (kAbn  && has(c, "k"))  { signals.push(describe(c, "k")); bio.push("k"); }
  if (clAbn && has(c, "cl")) { signals.push(describe(c, "cl")); bio.push("cl"); }
  if (has(c, "co2")  && (isHigh(c, "co2")  || isLow(c, "co2")))  { signals.push(describe(c, "co2") + " — bicarbonate, acid-base context"); bio.push("co2"); }
  if (has(c, "urea") && isHigh(c, "urea"))  { signals.push(describe(c, "urea") + " — urea elevation may reflect dehydration or kidney concentrating"); bio.push("urea"); }

  const abnCount = [naAbn, kAbn, clAbn].filter(Boolean).length;
  const missing: string[] = [];
  if (!has(c, "co2")) missing.push("Bicarbonate (CO2) — to check acid-base balance; abnormal electrolytes without this are incomplete");

  return {
    id: "electrolyte_hydration_pattern", name: "Electrolyte / hydration signal",
    baseStrength: abnCount >= 2 ? "strong" : abnCount === 1 && (isHigh(c, "urea") || has(c, "creat")) ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Isolated electrolyte abnormalities often reflect sample handling, medications (diuretics, ACE inhibitors, NSAIDs), or hydration status at time of draw. Repeat testing in a well-hydrated, fasted, rested state is often needed before acting."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const uricAcidMetabolicPattern: Detector = (c) => {
  if (!has(c, "ua") || (!isHigh(c, "ua") && !highNormal(c, "ua", 0.15))) return null;

  const signals: string[] = [describe(c, "ua")];
  const bio: string[] = ["ua"];
  const metabolicCo: string[] = [];

  if (isLow(c, "egfr") || isHigh(c, "creat")) { signals.push(describe(c, "egfr") + " — reduced kidney clearance raises uric acid"); bio.push("egfr"); metabolicCo.push("egfr"); }
  if (isHigh(c, "trig") || highNormal(c, "trig", 0.15)) { signals.push(describe(c, "trig")); bio.push("trig"); metabolicCo.push("trig"); }
  if (valAtLeast(c, "hba1c", 5.7) || valAtLeast(c, "glu", 5.6)) { if (has(c, "hba1c")) { signals.push(describe(c, "hba1c")); bio.push("hba1c"); } else if (has(c, "glu")) { signals.push(describe(c, "glu")); bio.push("glu"); } metabolicCo.push("glu"); }
  if (isHigh(c, "sbp") || valAtLeast(c, "sbp", 130)) { signals.push(describe(c, "sbp")); bio.push("sbp"); metabolicCo.push("sbp"); }

  const missing: string[] = [];
  if (!has(c, "egfr") && !has(c, "creat")) missing.push("eGFR / creatinine — to determine if reduced kidney clearance is contributing to uric acid elevation");

  return {
    id: "uric_acid_metabolic_pattern", name: "Uric acid metabolic signal",
    baseStrength: isHigh(c, "ua") && metabolicCo.length >= 2 ? "strong" : isHigh(c, "ua") ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["A single high uric acid reading reflects diet (fructose, red meat, alcohol), hydration, kidney function, and genetics. Gout risk is cumulative over time, not from one reading."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const magnesiumMineralPattern: Detector = (c) => {
  if (!has(c, "mg") || (!isLow(c, "mg") && !lowNormal(c, "mg", 0.25) && !isHigh(c, "mg"))) return null;

  const signals: string[] = [describe(c, "mg") + (isLow(c, "mg") || lowNormal(c, "mg", 0.25) ? " — low serum magnesium" : " — elevated (possibly supplementation)")];
  const bio: string[] = ["mg"];
  if (has(c, "ca")   && (isHigh(c, "ca")   || isLow(c, "ca")))   { signals.push(describe(c, "ca")); bio.push("ca"); }
  if (has(c, "phos") && (isHigh(c, "phos") || isLow(c, "phos"))) { signals.push(describe(c, "phos")); bio.push("phos"); }

  return {
    id: "magnesium_mineral_pattern", name: "Magnesium / mineral context",
    baseStrength: "weak",
    matchedSignals: signals,
    missingEvidence: ["RBC magnesium — a more accurate measure of intracellular magnesium than serum; ask your doctor if symptoms suggest deficiency"],
    cautions: ["Serum magnesium is a poor proxy for intracellular magnesium — a normal serum level does not rule out functional deficiency, and a low level alone is a starting point, not a diagnosis. Context (diet, medication, symptoms) is essential."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

// ── Thyroid / Endocrine ───────────────────────────────────────────────────────

const subclinicalHypothyroidPattern: Detector = (c) => {
  if (!isHigh(c, "tsh") && !highNormal(c, "tsh", 0.2)) return null;
  // Skip if FT4 is low — thyroid_axis covers the full picture in that case
  if (isLow(c, "ft4")) return null;

  const signals: string[] = [describe(c, "tsh") + " — TSH elevated with normal or unmeasured T4"];
  const bio: string[] = ["tsh"];

  if (inRange(c, "ft4") && has(c, "ft4")) { signals.push(describe(c, "ft4") + " — free T4 still in range"); bio.push("ft4"); }
  if (isHigh(c, "tpoab")) { signals.push(describe(c, "tpoab") + " — autoimmune marker for thyroid inflammation"); bio.push("tpoab"); }
  if (isHigh(c, "ldl") || highNormal(c, "ldl", 0.1)) { signals.push(describe(c, "ldl") + " — mild hypothyroidism can raise LDL"); bio.push("ldl"); }

  const missing: string[] = [];
  if (!has(c, "ft4"))   missing.push("Free T4 — to confirm whether the gland is compensating adequately");
  if (!has(c, "tpoab")) missing.push("TPO antibodies — to check for autoimmune thyroid disease (Hashimoto's), which predicts progression");

  const caut = ["Subclinical hypothyroidism (TSH raised, normal T4) spontaneously resolves in ~50% of cases over 2 years. The decision to treat depends on TSH elevation degree, antibody status, symptoms, and fertility context."];
  if (c.profile?.fertility_goal) caut.push("For fertility, even mild TSH elevation above 2.5 is often treated — discuss with your reproductive specialist.");

  return {
    id: "subclinical_hypothyroid_pattern", name: "Mild thyroid slowdown pattern",
    baseStrength: isHigh(c, "tsh") && isHigh(c, "tpoab") ? "strong" : isHigh(c, "tsh") ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing, cautions: caut,
    biomarkerIds: bio, symptomKeys: [],
  };
};

const hyperthyroidPattern: Detector = (c) => {
  if ((!isLow(c, "tsh") && !lowNormal(c, "tsh", 0.15)) || (!isHigh(c, "ft4") && !isHigh(c, "ft3"))) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "tsh")) { signals.push(describe(c, "tsh") + " — suppressed TSH"); bio.push("tsh"); }
  if (isHigh(c, "ft4") && has(c, "ft4")) { signals.push(describe(c, "ft4")); bio.push("ft4"); }
  if (isHigh(c, "ft3") && has(c, "ft3")) { signals.push(describe(c, "ft3")); bio.push("ft3"); }
  if (isHigh(c, "tpoab")) { signals.push(describe(c, "tpoab") + " — TPO antibodies may indicate Graves' or Hashitoxicosis"); bio.push("tpoab"); }

  const missing: string[] = [];
  if (!has(c, "ft3")) missing.push("Free T3 — confirms the degree of thyroid overactivity");
  missing.push("TSH receptor antibodies (TRAb) — to check for Graves' disease if thyroid overactivity is confirmed");

  return {
    id: "hyperthyroid_pattern", name: "Thyroid overactivity pattern",
    baseStrength: isLow(c, "tsh") && isHigh(c, "ft4") && isHigh(c, "ft3") ? "strong"
      : isLow(c, "tsh") && (isHigh(c, "ft4") || isHigh(c, "ft3")) ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Thyroid overactivity has implications for heart rhythm (atrial fibrillation risk), bone density, and fertility — clinical confirmation before any action. Subclinical hyperthyroidism (low TSH only) may also warrant monitoring."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const prolactinReproductiveAxis: Detector = (c) => {
  // prl (prolactin) is not present in all panels — return null if absent
  if (!has(c, "prl")) return null;
  if (!isHigh(c, "prl") && !sym(c, "amenorrhea") && !sym(c, "irregular_cycles")) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (has(c, "prl") && isHigh(c, "prl")) { signals.push(describe(c, "prl") + " — elevated prolactin"); bio.push("prl"); }
  if (sym(c, "amenorrhea") || sym(c, "irregular_cycles")) signals.push("Cycle irregularity / amenorrhoea reported");
  if (isHigh(c, "tsh") || highNormal(c, "tsh", 0.2)) { signals.push(describe(c, "tsh") + " — hypothyroidism can drive prolactin elevation"); bio.push("tsh"); }

  return {
    id: "prolactin_reproductive_axis", name: "Prolactin reproductive signal",
    baseStrength: isHigh(c, "prl") ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: [
      "TSH — hypothyroidism is a common reversible cause of elevated prolactin",
      "Re-draw under fasting, unstressed conditions — prolactin is highly sensitive to stress, food, and recent breast stimulation",
    ],
    cautions: ["Mild prolactin elevations can result from stress, exercise, and the timing of the blood draw. A fasting, unstressed re-draw is often needed to confirm genuine hyperprolactinaemia."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const adrenalStressCortisolPattern: Detector = (c) => {
  // cort (cortisol) is not present in all panels — return null if absent or borderline
  if (!has(c, "cort") || (!isHigh(c, "cort") && !isLow(c, "cort"))) return null;

  const signals: string[] = [describe(c, "cort") + (isHigh(c, "cort") ? " — elevated cortisol" : " — low cortisol")];
  const bio: string[] = ["cort"];

  if (isLow(c, "dheas") || lowNormal(c, "dheas", 0.3)) { signals.push(describe(c, "dheas") + " — low DHEA-S may reflect adrenal under-activity"); bio.push("dheas"); }
  const symptomKeys: string[] = [];
  for (const k of ["fatigue", "brain_fog", "sleep_issues"] as const) {
    if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  }

  return {
    id: "adrenal_stress_cortisol_pattern", name: "Cortisol timing signal",
    baseStrength: "weak",
    matchedSignals: signals,
    missingEvidence: [
      "Time of draw — cortisol must be interpreted against the expected diurnal pattern (peak ~8am, nadir midnight)",
      "24h urine cortisol or salivary cortisol pattern — more informative than a single serum reading",
      "ACTH stimulation test — if adrenal insufficiency is suspected (consistently low cortisol)",
    ],
    cautions: ["Cortisol is highly sensitive to the exact time of draw, stress in the preceding hours, and whether the draw was fasting. A single serum cortisol value is rarely interpretable without collection time and clinical context."],
    biomarkerIds: bio, symptomKeys,
  };
};

// ── Female-specific / Reproductive ───────────────────────────────────────────

const estrogenDeficiencyBoneVascularPattern: Detector = (c) => {
  if (c.profile?.sex === "male") return null;

  const e2Low  = isLow(c, "e2") || lowNormal(c, "e2", 0.3);
  const fshH   = isHigh(c, "fsh") || highNormal(c, "fsh", 0.15);
  const periPost = /perimenopause|post.?menopause/i.test(c.profile?.life_stage ?? "");
  if (!e2Low && !periPost) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (e2Low  && has(c, "e2"))  { signals.push(describe(c, "e2") + " — low estradiol"); bio.push("e2"); }
  if (fshH   && has(c, "fsh")) { signals.push(describe(c, "fsh") + " — elevated FSH, ovaries responding less"); bio.push("fsh"); }
  if (periPost) signals.push("Perimenopausal / menopausal life stage — estrogen decline is expected");
  if (isLow(c, "vd") || lowNormal(c, "vd", 0.25)) { signals.push(describe(c, "vd") + " — bone protection context"); bio.push("vd"); }

  const missing: string[] = [];
  if (!has(c, "e2"))  missing.push("Estradiol — to directly measure estrogen level in this phase");
  if (!has(c, "fsh")) missing.push("FSH — to assess ovarian response and confirm transition stage");
  missing.push("DEXA bone density scan — estrogen withdrawal accelerates bone loss; a baseline is recommended at menopause");
  if (!has(c, "ldl") && !has(c, "apob")) missing.push("Lipid panel — estrogen decline shifts cardiovascular risk upward; a baseline is valuable at this stage");

  const protective = collectProtective(c, [
    ["ldl", "protective LDL at current level"],
    ["vd",  "protective vitamin D — bone context supported"],
  ]);

  return {
    id: "estrogen_deficiency_bone_vascular_pattern", name: "Low-estrogen transition signal",
    baseStrength: e2Low && fshH && periPost ? "strong" : (e2Low && periPost) || (e2Low && fshH) ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Estradiol values vary enormously across the menstrual cycle — interpretation requires knowing where this falls relative to cycle day or life stage. An E2 drawn randomly is rarely informative."],
    biomarkerIds: bio, symptomKeys: [],
    protectiveContext: protective.lines, protectiveBiomarkerIds: protective.ids,
  };
};

const lutealPhaseProgesteronePattern: Detector = (c) => {
  const prog = m(c, "prog");
  if (!prog) return null;
  const inLuteal = prog.cyclePhase === "Luteal"
    || (prog.cycleDay != null && prog.cycleDay >= 19 && prog.cycleDay <= 26);
  if (!inLuteal) return null;

  const progLow = isLow(c, "prog") || lowNormal(c, "prog", 0.3);
  const signals: string[] = [
    progLow
      ? describe(c, "prog") + " — low in the luteal phase suggests ovulation may not have occurred"
      : describe(c, "prog") + " — adequate luteal progesterone confirms ovulation occurred",
  ];
  if (prog.cycleDay != null) signals.push(`Drawn at cycle day ${prog.cycleDay}`);

  return {
    id: "luteal_phase_progesterone_pattern", name: "Ovulation confirmation signal",
    baseStrength: progLow ? "moderate" : "weak",
    matchedSignals: signals,
    missingEvidence: prog.cyclePhase !== "Luteal" && prog.cycleDay == null
      ? ["Cycle day confirmation — progesterone is only interpretable if drawn 5–10 days after confirmed ovulation (typically day 19–26 in a 28-day cycle)"]
      : [],
    cautions: ["Progesterone must be drawn at the right cycle phase (mid-luteal, ~day 21 in a 28-day cycle). An off-timing draw is uninterpretable for ovulation confirmation."],
    biomarkerIds: ["prog"], symptomKeys: [],
  };
};

const androgenExcessPattern: Detector = (c) => {
  const testoH  = isHigh(c, "testo") || highNormal(c, "testo", 0.2);
  const dheasH  = isHigh(c, "dheas");
  const shbgL   = isLow(c, "shbg") && has(c, "testo");
  if (!testoH && !dheasH && !shbgL) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (testoH && has(c, "testo")) { signals.push(describe(c, "testo")); bio.push("testo"); }
  if (dheasH && has(c, "dheas")) { signals.push(describe(c, "dheas") + " — adrenal androgen"); bio.push("dheas"); }
  if (shbgL  && has(c, "shbg"))  { signals.push(describe(c, "shbg") + " — low SHBG increases free androgen availability"); bio.push("shbg"); }
  if (isHigh(c, "ins") || highNormal(c, "ins", 0.2)) { signals.push(describe(c, "ins") + " — high insulin drives androgen production"); bio.push("ins"); }
  if (isHigh(c, "homa") || valAtLeast(c, "homa", 2.0)) { signals.push(describe(c, "homa")); bio.push("homa"); }

  const lhFshRatio = (m(c, "lh")?.value && m(c, "fsh")?.value)
    ? m(c, "lh")!.value / m(c, "fsh")!.value : null;
  if (lhFshRatio != null && lhFshRatio >= 2) { signals.push(`LH:FSH ratio elevated (${lhFshRatio.toFixed(1)})`); bio.push("lh", "fsh"); }

  const symptomKeys: string[] = [];
  for (const k of ["acne", "hirsutism", "hair_shedding"] as const) {
    if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  }

  const missing: string[] = [];
  if (!has(c, "shbg"))  missing.push("SHBG — needed to calculate free androgen index; total testosterone alone can understate androgen excess when SHBG is low");
  if (!has(c, "dheas")) missing.push("DHEA-S — to distinguish ovarian from adrenal source of androgen excess");

  return {
    id: "androgen_excess_pattern", name: "Androgen excess signal",
    baseStrength: (testoH && dheasH) || (testoH && shbgL) ? "strong" : testoH || dheasH ? "moderate" : "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Androgen excess has multiple causes: PCOS, adrenal hyperplasia, ovarian tumours (rare), and idiopathic hyperandrogenism. The pattern here is a starting point for clinical workup, not a diagnosis."],
    biomarkerIds: bio, symptomKeys,
  };
};

const lowAndrogenEnergyPattern: Detector = (c) => {
  const testoL = isLow(c, "testo") || lowNormal(c, "testo", 0.3);
  const dheasL = isLow(c, "dheas") || lowNormal(c, "dheas", 0.3);
  if (!testoL && !dheasL) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (testoL && has(c, "testo")) { signals.push(describe(c, "testo")); bio.push("testo"); }
  if (dheasL && has(c, "dheas")) { signals.push(describe(c, "dheas") + " — low adrenal androgen"); bio.push("dheas"); }
  if (isLow(c, "shbg") || lowNormal(c, "shbg", 0.25)) { signals.push(describe(c, "shbg")); bio.push("shbg"); }

  const symptomKeys: string[] = [];
  for (const k of ["fatigue", "brain_fog", "low_libido"] as const) {
    if (sym(c, k)) { signals.push(symSig(k)); symptomKeys.push(k); }
  }

  const missing: string[] = [];
  if (!has(c, "shbg"))  missing.push("SHBG — free testosterone (calculated from total testosterone + SHBG) is more clinically meaningful than total alone");
  if (!has(c, "dheas")) missing.push("DHEA-S — adrenal androgen reserve that often tracks with energy and vitality");

  return {
    id: "low_androgen_energy_pattern", name: "Low androgen / vitality signal",
    // Deliberately weak — female testosterone ranges vary widely across labs
    baseStrength: "weak",
    matchedSignals: signals, missingEvidence: missing,
    cautions: ["Female testosterone reference ranges vary significantly across laboratories and assay methods. A 'low' reading needs context: lab method, SHBG level (which determines free testosterone), symptoms, and phase of life. Do not supplement without clinical assessment."],
    biomarkerIds: bio, symptomKeys,
  };
};

// ── Cancer-screening guardrails ───────────────────────────────────────────────

const tumorMarkerContextGuardrail: Detector = (c) => {
  const present = (["ca125", "fobt"] as const).filter(id => has(c, id));
  if (present.length === 0) return null;

  const signals = present.map(id => describe(c, id) + " — tumour marker present in panel");

  return {
    id: "tumor_marker_context_guardrail", name: "Tumour marker context",
    baseStrength: "weak",
    matchedSignals: signals,
    missingEvidence: [
      "Clinical assessment — tumour markers require age, symptoms, risk factors, and imaging to interpret",
      "Imaging (where indicated) — blood markers alone cannot diagnose or rule out cancer",
    ],
    cautions: [
      "This marker is not a standalone cancer screen. It is only meaningful in the context of age, symptoms, risk factors, imaging, and clinical assessment.",
      "Many conditions other than cancer raise CA-125 (endometriosis, fibroids, ovarian cysts, peritonitis) and FOBT (haemorrhoids, NSAIDs, red meat). A positive result is a prompt for clinical review, not a diagnosis.",
    ],
    biomarkerIds: [...present], symptomKeys: [],
  };
};

const psaProstateContext: Detector = (c) => {
  // psa is not present in all panels — return null if absent
  if (!has(c, "psa")) return null;

  const signals: string[] = [describe(c, "psa") + " — prostate-specific antigen"];
  const bio: string[] = ["psa"];
  const psaVal = m(c, "psa")?.value ?? 0;
  if (psaVal > 4) signals.push("PSA above 4 ng/mL — a commonly used clinical threshold for further evaluation");

  return {
    id: "psa_prostate_context", name: "PSA prostate context",
    baseStrength: "weak",
    matchedSignals: signals,
    missingEvidence: [
      "Free PSA (% free PSA) — the ratio of free to total PSA improves specificity; ask if this was also measured",
      "PSA velocity (rate of rise from a prior reading) — a rapid rise is more informative than a single value",
      "Digital rectal examination — clinical context from your doctor is required",
    ],
    cautions: [
      "PSA is a prostate-specific antigen, not a prostate-cancer antigen. BPH (benign enlargement), prostatitis, recent ejaculation, bicycle riding, and urological procedures can all raise PSA.",
      "Age-specific reference ranges and PSA velocity matter more than a single reading.",
    ],
    biomarkerIds: bio, symptomKeys: [],
  };
};

// ── Longevity / Frailty ───────────────────────────────────────────────────────

const sarcopeniaFrailtyProxy: Detector = (c) => {
  const albLow   = isLow(c, "alb") || lowNormal(c, "alb", 0.3);
  // Low creatinine can paradoxically indicate reduced muscle mass in lean / sedentary individuals
  const creatLow = isLow(c, "creat") || lowNormal(c, "creat", 0.2);
  const testoL   = (isLow(c, "testo") || lowNormal(c, "testo", 0.25)) && (c.age ?? 0) >= 50;
  if (!albLow && !creatLow && !testoL) return null;

  const signals: string[] = [];
  const bio: string[] = [];
  if (albLow   && has(c, "alb"))   { signals.push(describe(c, "alb") + " — albumin as a broad marker of anabolic status"); bio.push("alb"); }
  if (creatLow && has(c, "creat")) { signals.push(describe(c, "creat") + " — low creatinine in context may reflect reduced muscle mass"); bio.push("creat"); }
  if (testoL   && has(c, "testo")) { signals.push(describe(c, "testo") + " — declining androgens accelerate muscle loss with age"); bio.push("testo"); }
  if (isLow(c, "vd") || lowNormal(c, "vd", 0.25)) { signals.push(describe(c, "vd") + " — vitamin D supports muscle function"); bio.push("vd"); }
  if (isHigh(c, "crp")) { signals.push(describe(c, "crp") + " — inflammation accelerates muscle catabolism"); bio.push("crp"); }
  if (c.age && c.age >= 50) signals.push(`Age ${c.age} — sarcopenia risk increases from the 50s onwards`);

  return {
    id: "sarcopenia_frailty_proxy", name: "Muscle and resilience proxy",
    baseStrength: "weak",
    matchedSignals: signals,
    missingEvidence: [
      "DEXA body composition scan — the gold standard for lean vs. fat mass; blood markers alone are imprecise for frailty",
      "Grip strength measurement — a validated frailty proxy; ask your clinician",
      "Gait speed or sit-to-stand test — functional assessment is more informative than blood tests alone",
    ],
    cautions: ["Blood markers are indirect proxies for muscle mass and frailty. This pattern is a 'worth exploring' flag, not a diagnosis. Functional measures (grip strength, gait speed, body composition) are far more informative."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const recoveryStressLoadPattern: Detector = (c) => {
  const signals: string[] = [];
  const bio: string[] = [];
  let hitCount = 0;

  if (isHigh(c, "crp") || highNormal(c, "crp", 0.2)) { signals.push(describe(c, "crp")); bio.push("crp"); hitCount++; }
  if (isHigh(c, "fer") && !isLow(c, "fer")) { signals.push(describe(c, "fer") + " — elevated ferritin may reflect inflammatory load"); bio.push("fer"); hitCount++; }
  if (isHigh(c, "wbc")) { signals.push(describe(c, "wbc") + " — raised WBC, immune activation"); bio.push("wbc"); hitCount++; }
  if (has(c, "cort") && isHigh(c, "cort")) { signals.push(describe(c, "cort") + " — cortisol elevated"); bio.push("cort"); hitCount++; }
  if (isHigh(c, "glu") || valAtLeast(c, "glu", 5.6)) { signals.push(describe(c, "glu") + " — stress can transiently raise glucose"); bio.push("glu"); hitCount++; }

  if (hitCount < 2) return null;

  return {
    id: "recovery_stress_load_pattern", name: "Recovery load signal",
    baseStrength: "weak",
    matchedSignals: signals,
    missingEvidence: [
      "Cortisol with time of draw — fasting morning cortisol is most interpretable",
      "Sleep quality data — sleep duration and quality confound all these markers simultaneously",
    ],
    cautions: ["Recovery load signals are highly variable day-to-day. Training volume, sleep, and acute stress confound all these markers simultaneously. This is a hypothesis-generating pattern, not a clinical finding."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const oxidativeStressProxy: Detector = (c) => {
  if (!isHigh(c, "ggt")) return null;

  const signals: string[] = [describe(c, "ggt") + " — GGT is a sensitive marker of hepatic oxidative stress and toxin exposure"];
  const bio: string[] = ["ggt"];
  let coCount = 0;

  if (isHigh(c, "ua") || highNormal(c, "ua", 0.15)) { signals.push(describe(c, "ua") + " — uric acid co-signal"); bio.push("ua"); coCount++; }
  if (isHigh(c, "crp")) { signals.push(describe(c, "crp")); bio.push("crp"); coCount++; }
  if (isHigh(c, "glu") || valAtLeast(c, "glu", 5.6)) { signals.push(describe(c, "glu")); bio.push("glu"); coCount++; }
  if (isHigh(c, "fer") && !isLow(c, "fer")) { signals.push(describe(c, "fer") + " — ferritin can reflect iron-mediated oxidative stress"); bio.push("fer"); coCount++; }

  if (coCount < 1) return null;

  return {
    id: "oxidative_stress_proxy", name: "Oxidative stress context",
    baseStrength: "weak",
    matchedSignals: signals, missingEvidence: [],
    cautions: ["GGT is a sensitive but non-specific marker — alcohol, fatty liver, medications, and metabolic excess all raise it independently. It is not a direct oxidative stress measurement; the framing here is investigational."],
    biomarkerIds: bio, symptomKeys: [],
  };
};

const DETECTORS: Detector[] = [
  // Iron / haematology
  ironDepletion,
  anemiaPattern, microcyticAnemiaPattern, macrocyticAnemiaPattern,
  // CBC / immune
  whiteCellImmunePattern, plateletClottingInflammationPattern, allergyEosinophilPattern,
  // Metabolic
  insulinResistance, hyperinsulinemiaPattern, prediabetesGlycemicDrift,
  metabolicSyndromeCluster, triglycerideMetabolicPattern,
  // Cardiovascular / lipid
  atherogenicLipidBurden, cardiometabolicRisk, inheritedLipidRisk, bloodPressureVascularLoad,
  // Glucose longevity / brain / bone
  dementiaPreventionRisk, boneMineralAxis, boneDensityTrajectory, magnesiumMineralPattern,
  // Liver
  fattyLiverRiskPattern, liverInjuryPattern, cholestaticBiliaryPattern, liverMedicationSafety,
  // Kidney
  kidneyFiltrationPattern, kidneyLeakagePattern, cardioRenalRisk,
  // Electrolytes / nutrition / uric acid
  electrolyteHydrationPattern, proteinNutritionPattern, uricAcidMetabolicPattern,
  // Inflammation
  acuteInflammationOrInfection, chronicLowGradeInflammation,
  // Thyroid
  thyroidAxis, subclinicalHypothyroidPattern, hyperthyroidPattern,
  // B vitamin
  functionalBVitamin,
  // Hormonal / reproductive
  ovarianReserve, ovulatoryDysfunction, pcosAndrogen,
  androgenExcessPattern, lowAndrogenEnergyPattern,
  prolactinReproductiveAxis, adrenalStressCortisolPattern,
  estrogenDeficiencyBoneVascularPattern, lutealPhaseProgesteronePattern,
  perimenopause, underFueling,
  // Cancer guardrails
  tumorMarkerContextGuardrail, psaProstateContext,
  // Longevity
  sarcopeniaFrailtyProxy, recoveryStressLoadPattern, oxidativeStressProxy,
];

const STRENGTH_ORDER: Record<Strength, number> = { strong: 0, moderate: 1, weak: 2 };

/** Run every detector against the context; strongest candidates first. */
export function detectPatterns(c: ClinicalContext): PatternCandidate[] {
  const out: PatternCandidate[] = [];
  for (const d of DETECTORS) {
    try {
      const cand = d(c);
      if (cand && cand.matchedSignals.length > 0) out.push(cand);
    } catch (err) {
      console.error("[patterns] detector failed:", err);
    }
  }
  return out.sort((a, b) => STRENGTH_ORDER[a.baseStrength] - STRENGTH_ORDER[b.baseStrength]);
}

// ── Standalone guardrails ("don't overreact") ──────────────────────────────────
// Deterministic interpretation cautions independent of whether a pattern fired.

export function detectGuardrails(c: ClinicalContext): GuardrailSeed[] {
  const out: GuardrailSeed[] = [];

  // Hormones drawn during IVF stim are expected to be extreme.
  for (const id of ["e2", "lh", "fsh", "prog"]) {
    if (drawnDuringStim(c, id)) {
      out.push({ biomarkerId: id, note: `${m(c, id)!.name} was drawn during an IVF stim cycle — expected to be far outside normal ranges and not interpretable against them.` });
    }
  }

  // FSH/E2 off-timing (only if not already covered by IVF stim).
  for (const id of ["fsh", "e2"]) {
    const s = m(c, id);
    if (s && s.cyclePhase !== IVF_STIM_PHASE && !cleanFollicularDraw(c, id)) {
      out.push({ biomarkerId: id, note: `${s.name} is only a clean ovarian-reserve signal on a cycle day 2–5 draw — don't make fertility decisions from this value alone.` });
    }
  }

  // Progesterone outside the luteal phase can't confirm ovulation.
  const prog = m(c, "prog");
  if (prog && prog.cyclePhase !== "Luteal" && prog.cyclePhase !== IVF_STIM_PHASE) {
    out.push({ biomarkerId: "prog", note: "Progesterone outside the luteal phase can't confirm ovulation — a draw ~7 days after ovulation is what counts." });
  }

  // High B12 while supplementing is expected.
  if (isHigh(c, "vb12") && hasActiveEvent(c, /b12|cobalamin|methylcobalamin/i, ["supplement", "medication"])) {
    out.push({ biomarkerId: "vb12", note: "A high B12 is expected while supplementing and isn't concerning on its own; homocysteine/MMA is the better functional check." });
  }

  // Isolated AST elevation with a clean rest-of-LFT panel.
  if (isHigh(c, "ast") && inRange(c, "alt") && inRange(c, "ggt") && (m(c, "bili") == null || inRange(c, "bili"))) {
    out.push({ biomarkerId: "ast", note: "AST is up but ALT, GGT and bilirubin are normal — recent intense exercise or muscle can raise AST; recheck only if it persists." });
  }

  return out;
}

// ── Conflict detection ────────────────────────────────────────────────────────
// Each ConflictRule inspects detected pattern IDs + clinical context and returns
// a hint when a recommended treatment or action conflicts with the user's goals,
// active conditions, supplements, or mobility limitations.

type ConflictRule = (detectedIds: Set<string>, c: ClinicalContext) => ConflictHint | null;

const FERTILITY_LIFE_STAGES = new Set([
  "fertility_planning", "egg_freezing_ivf", "pregnancy_prep",
]);

const statinFertilityConflict: ConflictRule = (detectedIds, c) => {
  const lipidPattern =
    detectedIds.has("cardiometabolic_risk") || detectedIds.has("insulin_resistance");
  if (!lipidPattern) return null;

  const fertilityActive =
    c.profile?.fertility_goal === "trying_to_conceive" ||
    FERTILITY_LIFE_STAGES.has(c.profile?.life_stage ?? "") ||
    hasActiveEvent(c, /ivf|egg.freez|embryo.transfer/i, ["fertility"]);
  if (!fertilityActive) return null;

  const patternId = detectedIds.has("cardiometabolic_risk")
    ? "cardiometabolic_risk"
    : "insulin_resistance";

  const evidence: string[] = [];
  if (c.profile?.fertility_goal === "trying_to_conceive") evidence.push("Fertility goal: trying to conceive");
  if (FERTILITY_LIFE_STAGES.has(c.profile?.life_stage ?? "")) evidence.push(`Life stage: ${c.profile!.life_stage}`);
  if (isHigh(c, "ldl") || highNormal(c, "ldl", 0.1)) evidence.push(describe(c, "ldl"));
  if (isHigh(c, "apob") || highNormal(c, "apob", 0.15)) evidence.push(describe(c, "apob"));
  if (isHigh(c, "lpa")) evidence.push(describe(c, "lpa"));

  return {
    patternId,
    conflictType: "treatment_contraindication",
    treatmentOrAction: "statins (HMG-CoA reductase inhibitors)",
    contraindication:
      "pregnancy planning or active fertility treatment — statins are FDA Category X (teratogenic) and must be stopped before conception",
    evidence,
    severity: "avoid",
  };
};

const exerciseMobilityConflict: ConflictRule = (detectedIds, c) => {
  const exercisePattern =
    detectedIds.has("cardiometabolic_risk") ||
    detectedIds.has("insulin_resistance") ||
    detectedIds.has("bone_mineral_axis");
  if (!exercisePattern) return null;

  const mobilityCondition = hasActiveEvent(
    c,
    /knee|acl|pcl|meniscus|hip replacement|back injury|spinal|fracture|mobility|lower limb/i,
    ["condition", "surgery"],
  );
  if (!mobilityCondition) return null;

  const patternId = detectedIds.has("cardiometabolic_risk")
    ? "cardiometabolic_risk"
    : detectedIds.has("insulin_resistance")
      ? "insulin_resistance"
      : "bone_mineral_axis";

  return {
    patternId,
    conflictType: "mobility_exercise_conflict",
    treatmentOrAction: "high-intensity or weight-bearing exercise",
    contraindication:
      "an active mobility-limiting condition or recent joint/orthopaedic surgery is logged — exercise type and intensity should be cleared with a physiotherapist first",
    evidence: ["Active mobility condition or orthopaedic surgery in life events"],
    severity: "discuss",
  };
};

const ironOverSupplementConflict: ConflictRule = (detectedIds, c) => {
  if (detectedIds.has("iron_depletion")) return null;

  const onIron = hasActiveEvent(c, /iron|ferrous|ferric|spatone/i, ["supplement", "medication"]);
  if (!onIron) return null;

  const ferHighOrNormal = isHigh(c, "fer") || highNormal(c, "fer", 0.25);
  if (!ferHighOrNormal) return null;

  const relevantPattern =
    detectedIds.has("bone_mineral_axis") ||
    detectedIds.has("functional_b_vitamin") ||
    detectedIds.has("thyroid_axis");
  if (!relevantPattern) return null;

  const patternId = detectedIds.has("thyroid_axis")
    ? "thyroid_axis"
    : detectedIds.has("bone_mineral_axis")
      ? "bone_mineral_axis"
      : "functional_b_vitamin";

  return {
    patternId,
    conflictType: "supplement_interaction",
    treatmentOrAction: "iron supplementation",
    contraindication:
      "an active iron supplement is logged and ferritin is already normal or elevated — continuing or adding more iron risks overload; check with your doctor before adjusting dose",
    evidence: ["Active iron supplement in life events", describe(c, "fer")],
    severity: "caution",
  };
};

const caloricRestrictionGoalConflict: ConflictRule = (detectedIds, c) => {
  const weightPattern =
    detectedIds.has("insulin_resistance") || detectedIds.has("cardiometabolic_risk");
  if (!weightPattern) return null;

  const bulkingGoal =
    c.profile?.life_stage === "performance" ||
    hasActiveEvent(c, /bulk|muscle.gain|hypertrophy|mass.gain|strength.training/i, [
      "condition", "supplement", "fertility",
    ]);
  if (!bulkingGoal) return null;

  const patternId = detectedIds.has("insulin_resistance")
    ? "insulin_resistance"
    : "cardiometabolic_risk";

  return {
    patternId,
    conflictType: "goal_action_conflict",
    treatmentOrAction: "caloric restriction or weight-loss diet",
    contraindication:
      "user's stated goal is muscle gain / performance — blanket caloric restriction conflicts with hypertrophy; a sports dietitian can design a body-recomposition approach that addresses metabolic markers without sacrificing muscle growth",
    evidence: [
      c.profile?.life_stage === "performance"
        ? "Life stage: performance / athlete"
        : "Active bulking or muscle-gain goal in life events",
    ],
    severity: "discuss",
  };
};

const CONFLICT_RULES: ConflictRule[] = [
  statinFertilityConflict,
  exerciseMobilityConflict,
  ironOverSupplementConflict,
  caloricRestrictionGoalConflict,
];

/** Run all conflict rules against detected patterns + context; returns any triggered hints. */
export function detectConflicts(
  detectedPatterns: PatternCandidate[],
  c: ClinicalContext,
): ConflictHint[] {
  const detectedIds = new Set(detectedPatterns.map(p => p.id));
  const out: ConflictHint[] = [];
  for (const rule of CONFLICT_RULES) {
    try {
      const hint = rule(detectedIds, c);
      if (hint) out.push(hint);
    } catch (err) {
      console.error("[patterns] conflict rule failed:", err);
    }
  }
  return out;
}
