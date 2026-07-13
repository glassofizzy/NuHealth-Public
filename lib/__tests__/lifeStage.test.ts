import { describe, it, expect } from "vitest";
import { resolveLifeStage, type LifeStageEvent, type LifeStageProfile } from "../lifeStage";

const TODAY = "2026-06-01";

function event(label: string, kind: string, start: string, end: string | null = null, cyclePhase: string | null = null): LifeStageEvent {
  return { label, kind, start_date: start, end_date: end, cycle_phase: cyclePhase };
}

/** An ivf_cycles-derived event as produced by ivfCycleEvents() (C4/C1). */
function ivfCycleEvent(label: string, start: string, retrieval: string | null = null): LifeStageEvent {
  return event(label, "fertility", start, retrieval, "IVF stim");
}

describe("resolveLifeStage", () => {
  it("active IVF-stim window (cycle-derived) → egg_freezing_ivf (life_event provenance)", () => {
    const intake: LifeStageProfile = { life_stage: "cycle_optimization" };
    const events = [ivfCycleEvent("ER1 - Clinic - May 2026", "2026-04-01")];
    const r = resolveLifeStage(intake, events, TODAY);
    expect(r.stage).toBe("egg_freezing_ivf");
    expect(r.derivedFrom).toBe("life_event");
    expect(r.derivationEventLabel).toContain("ER1");
  });

  it("C1 decision: IVF-looking label WITHOUT the phase enum no longer triggers egg_freezing_ivf", () => {
    const intake: LifeStageProfile = { life_stage: "cycle_optimization" };
    const events = [event("IVF Round 3", "fertility", "2026-04-01", null)];
    const r = resolveLifeStage(intake, events, TODAY);
    expect(r.stage).toBe("cycle_optimization");
    expect(r.derivedFrom).toBe("intake");
  });

  it("past retrieval_date = completed cycle = not active → falls through to intake", () => {
    const intake: LifeStageProfile = { life_stage: "perimenopause" };
    const events = [ivfCycleEvent("ER1", "2026-01-05", "2026-01-19")];
    const r = resolveLifeStage(intake, events, TODAY);
    expect(r.stage).toBe("perimenopause");
    expect(r.derivedFrom).toBe("intake");
  });

  it("active pregnancy event → pregnancy_prep", () => {
    const r = resolveLifeStage(null, [event("Pregnancy - first trimester", "fertility", "2026-02-15", null)], TODAY);
    expect(r.stage).toBe("pregnancy_prep");
    expect(r.derivedFrom).toBe("life_event");
  });

  it("pregnancy ended within 12 months → postpartum", () => {
    const events = [event("Pregnancy", "fertility", "2024-09-01", "2025-12-01")];
    const r = resolveLifeStage(null, events, TODAY);
    expect(r.stage).toBe("postpartum");
    expect(r.derivedFrom).toBe("life_event");
  });

  it("pregnancy ended >12 months ago → falls through to intake", () => {
    const intake: LifeStageProfile = { life_stage: "longevity" };
    const events = [event("Pregnancy", "fertility", "2023-09-01", "2024-05-01")];
    const r = resolveLifeStage(intake, events, TODAY);
    expect(r.stage).toBe("longevity");
    expect(r.derivedFrom).toBe("intake");
  });

  it("fertility_goal=trying_to_conceive (no intake life_stage) → pregnancy_prep from intake", () => {
    const intake: LifeStageProfile = { fertility_goal: "trying_to_conceive" };
    const r = resolveLifeStage(intake, [], TODAY);
    expect(r.stage).toBe("pregnancy_prep");
    expect(r.derivedFrom).toBe("intake");
  });

  it("no events + no intake → null", () => {
    const r = resolveLifeStage(null, [], TODAY);
    expect(r.stage).toBeNull();
    expect(r.derivedFrom).toBeNull();
  });

  it("intake value passes through when no fertility event applies", () => {
    const intake: LifeStageProfile = { life_stage: "perimenopause" };
    const r = resolveLifeStage(intake, [], TODAY);
    expect(r.stage).toBe("perimenopause");
    expect(r.derivedFrom).toBe("intake");
  });

  it("intake says perimenopause but active IVF-stim window → event wins (egg_freezing_ivf)", () => {
    const intake: LifeStageProfile = { life_stage: "perimenopause" };
    const events = [ivfCycleEvent("Egg freezing cycle", "2026-05-01")];
    const r = resolveLifeStage(intake, events, TODAY);
    expect(r.stage).toBe("egg_freezing_ivf");
    expect(r.derivedFrom).toBe("life_event");
  });

  it("non-fertility event kinds are ignored", () => {
    const intake: LifeStageProfile = { life_stage: "cycle_optimization" };
    const events = [event("Statin start", "medication", "2026-01-01", null)];
    const r = resolveLifeStage(intake, events, TODAY);
    expect(r.stage).toBe("cycle_optimization");
    expect(r.derivedFrom).toBe("intake");
  });
});
