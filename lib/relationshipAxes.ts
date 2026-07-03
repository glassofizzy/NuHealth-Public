// Deterministic pre-filter that groups the patient's snapshot by biological-system
// cluster (RelationshipAxis). The insights cross-system stage receives this as its
// primary relationship input instead of flat pairwise correlations — the model
// reasons cluster-first; pairwise data supports observations within or across clusters.

import { RELATIONSHIP_AXES, CORRELATIONS } from "./biomarkerRelations";
import type { ClinicalContext } from "./patterns";

export interface AxisBiomarker {
  id: string;
  name: string;
  value: number;
  unit: string | null;
  status: string | null;
  direction: "high" | "low" | null;
}

export interface AxisCorrelation {
  a: string;
  aName: string;
  b: string;
  bName: string;
  direction: "positive" | "negative";
  note: string;
}

export interface ActiveAxis {
  axisId: string;
  axisName: string;
  description: string;
  presentBiomarkers: AxisBiomarker[];
  presentSymptomKeys: string[];
  presentLifeEvents: Array<{ label: string; kind: string }>;
  /** Pairwise correlations whose BOTH endpoints belong to this axis and are present. */
  axisCorrelations: AxisCorrelation[];
  /** Sprint U W1 — full member list (tested OR untested) so the LLM can see which markers are missing from this axis. */
  allMemberIds: string[];
}

export interface CrossAxisCorrelation extends AxisCorrelation {
  /** axisIds (≥2) that this pair bridges — boundary signals across clusters. */
  axes: string[];
}

export interface ActiveAxesResult {
  activeAxes: ActiveAxis[];
  crossAxisCorrelations: CrossAxisCorrelation[];
}

/**
 * Pre-compute the axis view of the current snapshot.
 *
 * An axis is "active" if ANY of:
 *   - ≥1 of its biomarkerIds is present
 *   - ≥1 of its symptomKeys is present
 *   - ≥1 of its cyclePhases matches the current snapshot's cycle_phase (Sprint U W7)
 *
 * Each active axis carries its present markers, symptoms, life events, and the pairwise
 * correlations that fall inside it. Correlations bridging two active axes are surfaced
 * separately in `crossAxisCorrelations` — these are the most clinically interesting
 * boundary signals (e.g. crp↔fer bridging inflammation_immune and blood_iron_energy).
 */
export function computeActiveAxes(ctx: ClinicalContext): ActiveAxesResult {
  const lifeEventsByKind = new Map<string, Array<{ label: string; kind: string }>>();
  // C2: interventions (medication/supplement/surgery) come from ctx.treatments, everything
  // else (condition/fertility) from ctx.lifeEvents — union so med/supp axes see the user's meds.
  for (const e of [...ctx.lifeEvents, ...(ctx.treatments ?? [])]) {
    const arr = lifeEventsByKind.get(e.kind) ?? [];
    arr.push({ label: e.label, kind: e.kind });
    lifeEventsByKind.set(e.kind, arr);
  }

  // Sprint U W7 — set of cycle phases present anywhere in the snapshot.
  const presentCyclePhases = new Set<string>();
  for (const m of ctx.markers.values()) {
    if (m.cyclePhase) presentCyclePhases.add(m.cyclePhase);
  }

  // Name-based reverse lookup: lowercased biomarker name → actual DB id.
  // Enables axes with biomarkerNames[] to match UUID-id biomarkers (e.g. biometrics
  // uploaded from PDFs) without requiring short IDs.
  const markersByName = new Map<string, string>();
  for (const [id, m] of ctx.markers) {
    markersByName.set(m.name.toLowerCase(), id);
  }

  const activeAxes: ActiveAxis[] = [];
  const activeAxisIdSet = new Set<string>();
  // axisId → Set<biomarkerId> for fast cross-axis classification
  const axisIdToMarkerSet = new Map<string, Set<string>>();

  for (const axis of RELATIONSHIP_AXES) {
    const presentBiomarkers: AxisBiomarker[] = [];
    for (const bid of axis.biomarkerIds) {
      const m = ctx.markers.get(bid);
      if (m) {
        presentBiomarkers.push({
          id: m.id, name: m.name, value: m.value, unit: m.unit,
          status: m.status, direction: m.direction,
        });
      }
    }

    // Resolve name-based entries (biomarkerNames) to actual DB ids.
    const resolvedNameIds: string[] = [];
    for (const name of axis.biomarkerNames ?? []) {
      const resolvedId = markersByName.get(name.toLowerCase());
      if (resolvedId && !axis.biomarkerIds.includes(resolvedId)) {
        resolvedNameIds.push(resolvedId);
        const m = ctx.markers.get(resolvedId);
        if (m) {
          presentBiomarkers.push({
            id: m.id, name: m.name, value: m.value, unit: m.unit,
            status: m.status, direction: m.direction,
          });
        }
      }
    }

    const presentSymptomKeys = (axis.symptomKeys ?? []).filter(k => ctx.symptoms.has(k));
    const presentLifeEvents = (axis.lifeEventKinds ?? []).flatMap(k => lifeEventsByKind.get(k) ?? []);
    const phaseActivation = (axis.cyclePhases ?? []).some(p => presentCyclePhases.has(p));

    const isActive = presentBiomarkers.length > 0 || presentSymptomKeys.length > 0 || phaseActivation;
    if (!isActive) continue;

    // Include resolved name-IDs in the axis member set so cross-axis correlation
    // matching works correctly for these biomarkers.
    const effectiveIds = new Set([...axis.biomarkerIds, ...resolvedNameIds]);
    axisIdToMarkerSet.set(axis.id, effectiveIds);
    activeAxisIdSet.add(axis.id);

    activeAxes.push({
      axisId: axis.id,
      axisName: axis.name,
      description: axis.description,
      presentBiomarkers,
      presentSymptomKeys,
      presentLifeEvents,
      axisCorrelations: [],   // filled in below
      allMemberIds: [...axis.biomarkerIds, ...resolvedNameIds],
    });
  }

  // Walk CORRELATIONS once: classify each pair as intra-axis (assign to all axes that
  // contain BOTH endpoints) or cross-axis (≥2 active axes contain one endpoint each).
  const crossAxisCorrelations: CrossAxisCorrelation[] = [];
  const seenCross = new Set<string>();           // dedupe by "a|b" key

  for (const c of CORRELATIONS) {
    const aPresent = ctx.markers.has(c.a);
    const bPresent = ctx.markers.has(c.b);
    if (!aPresent || !bPresent) continue;

    const aName = ctx.markers.get(c.a)!.name;
    const bName = ctx.markers.get(c.b)!.name;
    const base: AxisCorrelation = {
      a: c.a, aName, b: c.b, bName, direction: c.direction, note: c.note,
    };

    // Axes that contain BOTH endpoints → intra-axis
    const intraAxes = activeAxes.filter(ax => {
      const ids = axisIdToMarkerSet.get(ax.axisId)!;
      return ids.has(c.a) && ids.has(c.b);
    });
    for (const ax of intraAxes) ax.axisCorrelations.push(base);

    if (intraAxes.length > 0) continue;          // intra-axis only; not a bridge

    // Cross-axis: collect each axis that contains either endpoint
    const bridgedAxes = new Set<string>();
    for (const ax of activeAxes) {
      const ids = axisIdToMarkerSet.get(ax.axisId)!;
      if (ids.has(c.a) || ids.has(c.b)) bridgedAxes.add(ax.axisId);
    }
    if (bridgedAxes.size < 2) continue;          // needs to bridge ≥2 active axes

    const key = `${c.a}|${c.b}`;
    if (seenCross.has(key)) continue;
    seenCross.add(key);
    crossAxisCorrelations.push({ ...base, axes: [...bridgedAxes] });
  }

  return { activeAxes, crossAxisCorrelations };
}
