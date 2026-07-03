/**
 * Sprint U Workstream 4 — life_stage consolidation.
 *
 * `user_profile.life_stage` (set via Settings → Health Context) and the
 * `life_events` table both encode the patient's current clinical chapter.
 * For event-derivable stages (active IVF, pregnancy, postpartum) the event
 * wins; the intake field is used as a fallback for stages with no canonical
 * event (cycle_optimization, perimenopause, performance, longevity,
 * endo_pcos_support).
 *
 * Returns the effective stage + provenance so the UI can show "derived from
 * your active IVF cycle" and the LLM can see which signal drove the value.
 */

export type LifeStage =
  | "cycle_optimization"
  | "fertility_planning"
  | "egg_freezing_ivf"
  | "pregnancy_prep"
  | "postpartum"
  | "perimenopause"
  | "performance"
  | "longevity"
  | "endo_pcos_support";

export type LifeStageDerivedFrom = "life_event" | "intake" | null;

export interface ResolvedLifeStage {
  stage: LifeStage | null;
  derivedFrom: LifeStageDerivedFrom;
  /** Set when `derivedFrom === "life_event"`; the label of the event that drove it. */
  derivationEventLabel?: string;
}

// Minimal subtypes — keep this module decoupled from db.ts schema types so it can
// be imported by tests + browser-side code without pulling in better-sqlite3.
export interface LifeStageProfile {
  life_stage?: string | null;
  fertility_goal?: string | null;
}

export interface LifeStageEvent {
  label: string;
  kind: string;
  start_date: string;
  end_date: string | null;
  /** C1 — 'IVF stim' on cycle-derived events; the enum (not the label) drives egg_freezing_ivf. */
  cycle_phase?: string | null;
}

// Substring matches (no trailing word-boundary so "trying" matches "trying to conceive").
const PREGNANCY_LABEL_RX = /\b(pregnan|gestational|trimester|expecting)/i;
const TTC_LABEL_RX = /\b(ttc|trying|conceiv|conception)/i;

function isActive(event: LifeStageEvent, todayISO: string): boolean {
  if (event.start_date > todayISO) return false;
  if (event.end_date && event.end_date < todayISO) return false;
  return true;
}

function endedWithinDays(event: LifeStageEvent, days: number, todayISO: string): boolean {
  if (!event.end_date) return false;
  const end = Date.parse(event.end_date);
  const today = Date.parse(todayISO);
  if (Number.isNaN(end) || Number.isNaN(today)) return false;
  return today - end <= days * 86_400_000 && end <= today;
}

export function resolveLifeStage(
  profile: LifeStageProfile | null,
  lifeEvents: LifeStageEvent[],
  today: string = new Date().toISOString().slice(0, 10),
): ResolvedLifeStage {
  const fertilityEvents = lifeEvents.filter(e => e.kind === "fertility");

  // 1. Active IVF-stim window → egg_freezing_ivf. C1: phase-enum, not label-regex — the
  //    canonical windows are ivf_cycles-derived events carrying cycle_phase='IVF stim'
  //    (past retrieval_date = completed = not active, preserving the fall-through).
  for (const e of fertilityEvents) {
    if (!isActive(e, today)) continue;
    if (e.cycle_phase === "IVF stim") {
      return { stage: "egg_freezing_ivf", derivedFrom: "life_event", derivationEventLabel: e.label };
    }
  }

  // 2. Active pregnancy event → pregnancy_prep
  for (const e of fertilityEvents) {
    if (!isActive(e, today)) continue;
    if (PREGNANCY_LABEL_RX.test(e.label)) {
      return { stage: "pregnancy_prep", derivedFrom: "life_event", derivationEventLabel: e.label };
    }
  }

  // 3. Pregnancy ended in last 12 months → postpartum
  for (const e of fertilityEvents) {
    if (!PREGNANCY_LABEL_RX.test(e.label)) continue;
    if (endedWithinDays(e, 365, today)) {
      return { stage: "postpartum", derivedFrom: "life_event", derivationEventLabel: e.label };
    }
  }

  // 4. Active trying-to-conceive event OR fertility_goal=trying_to_conceive → pregnancy_prep
  for (const e of fertilityEvents) {
    if (isActive(e, today) && TTC_LABEL_RX.test(e.label)) {
      return { stage: "pregnancy_prep", derivedFrom: "life_event", derivationEventLabel: e.label };
    }
  }
  if (profile?.fertility_goal === "trying_to_conceive" && !profile.life_stage) {
    return { stage: "pregnancy_prep", derivedFrom: "intake" };
  }

  // 5. Fall back to the intake value.
  const intake = profile?.life_stage;
  if (intake && isLifeStage(intake)) {
    return { stage: intake, derivedFrom: "intake" };
  }
  return { stage: null, derivedFrom: null };
}

function isLifeStage(s: string): s is LifeStage {
  return s === "cycle_optimization" || s === "fertility_planning" || s === "egg_freezing_ivf"
    || s === "pregnancy_prep" || s === "postpartum" || s === "perimenopause"
    || s === "performance" || s === "longevity" || s === "endo_pcos_support";
}
