import "server-only";
import { ivfCycleEvents, type LifeEvent } from "./db";
import { getChapters } from "./healthChapterDb";
import type { HealthChapter } from "./healthChapterTypes";

/**
 * C5 — canonical clinical-event read models. `life_events` is retired (archived
 * by migration 54); the event stream is derived from the canonical spine:
 * condition/infection health_chapters + ivf_cycles-derived IVF-stim windows.
 * Interventions are NOT events — they live on treatment_records
 * (getActiveInterventions) and travel as `ctx.treatments`.
 */

function chapterEvent(c: HealthChapter): LifeEvent {
  return {
    id: c.id, parent_id: c.parent_id, label: c.label, start_date: c.start_date ?? "",
    end_date: c.end_date, kind: c.domain, dose: null, notes: c.notes, cycle_phase: null,
  };
}

/** THE canonical non-intervention event union — feeds buildClinicalContext,
 *  resolveLifeStage callers, and the correlation engine. */
export function getClinicalEvents(): LifeEvent[] {
  return [
    ...getChapters()
      .filter(c => c.domain === "condition" || c.domain === "infection")
      .map(chapterEvent),
    ...ivfCycleEvents(),
  ];
}

/** Dashboard / trend-chart timeline read model. Strict parity with the retired
 *  life_events strip (decision 2026-07-02): infection episodes + IVF windows only —
 *  conditions stay off the strip pending the dashboard rethink (§23 backlog). */
export function getTimelineEvents(): (LifeEvent & { children: LifeEvent[] })[] {
  const infections = getChapters()
    .filter(c => c.domain === "infection" && c.start_date)
    .map(c => ({
      ...chapterEvent(c),
      children: c.episodes.filter(e => e.start_date).map(chapterEvent),
    }));
  return [
    ...infections,
    ...ivfCycleEvents().map(e => ({ ...e, children: [] as LifeEvent[] })),
  ].sort((a, b) => a.start_date.localeCompare(b.start_date));
}
