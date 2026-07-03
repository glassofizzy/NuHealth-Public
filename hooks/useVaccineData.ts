"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { UserProfile } from "@/lib/db";
import type { Vaccine, VaccineSchedule, VaccineDose, VaccineBiomarkerLink, VaccineConditionRule, VaccineGuideline } from "@/lib/vaccineTypes";
import { getUserGuidelineId } from "@/lib/vaccineTypes";
import {
  vaxStatus, vaxContraindications, vaxGuidance, dosesFor,
  type VaxStatusResult, type ContraFlag, type ActiveCondition, type ConditionRule,
  type BiomarkerEvidenceItem,
  type Vaccine as RawVaccine, type VaccineDose as RawVaccineDose,
} from "@/lib/vaccineEngine";

interface ApiResponse {
  vaccines: Vaccine[];
  guidelines: VaccineGuideline[];
  schedules: VaccineSchedule[];
  doses: VaccineDose[];
  biomarkerLinks: VaccineBiomarkerLink[];
  conditionRules: VaccineConditionRule[];
  activeConditions: ActiveCondition[];
  biomarkerEvidence: Record<string, Record<string, BiomarkerEvidenceItem>>;
}

// vaccineDb returns hydrated types (arrays); vaccineEngine expects raw JSON strings.
function toRaw(v: Vaccine): RawVaccine {
  return {
    ...v,
    diseases: JSON.stringify(v.diseases),
    side_effects: JSON.stringify(v.side_effects),
    interactions: JSON.stringify(v.interactions),
    contraindications: JSON.stringify(v.contraindications),
    flags_contraindicated: JSON.stringify(v.flags_contraindicated),
    about: v.about ?? null,
    formulation: v.formulation ?? null,
  };
}
function toRawDose(d: VaccineDose): RawVaccineDose {
  return {
    ...d,
    effects: JSON.stringify(d.effects),
    flagged: JSON.stringify(d.flagged),
  };
}
function userAge(profile: UserProfile | null): number {
  if (!profile?.birth_year) return 35;
  return new Date().getFullYear() - profile.birth_year;
}

export interface VaccineData {
  data: ApiResponse | null;
  loading: boolean;
  vaccines: Vaccine[];
  schedules: VaccineSchedule[];
  doses: VaccineDose[];
  biomarkerLinks: VaccineBiomarkerLink[];
  conditionRules: VaccineConditionRule[];
  guidelineId: string;
  guideline: VaccineGuideline | undefined;
  statuses: Map<string, VaxStatusResult>;
  guidanceMap: Map<string, ReturnType<typeof vaxGuidance>>;
  flags: ContraFlag[];
  counts: { complete: number; due: number; overdue: number };
  reload: () => Promise<void>;
}

/**
 * Loads `/api/vaccinations` and derives per-vaccine schedule status, guidance, and
 * contraindication flags for the given user profile. Lifted from VaccinationsClient so the
 * Treatments list can re-surface immunizations inline (S10c).
 */
export function useVaccineData(profile: UserProfile | null): VaccineData {
  const [data, setData] = useState<ApiResponse | null>(null);

  const reload = useCallback(() =>
    fetch("/api/vaccinations").then(r => {
      if (!r.ok) return r.text().then(t => { throw new Error(`API ${r.status}: ${t}`); });
      return r.json();
    }).then(setData).catch(err => console.error("[vaccinations] load failed:", err)),
  []);

  useEffect(() => { reload(); }, [reload]);

  const guidelineId = getUserGuidelineId(profile);
  const age = userAge(profile);
  const sex = profile?.sex ?? "F";

  const { statuses, flags, guidanceMap } = useMemo(() => {
    if (!data) return { statuses: new Map<string, VaxStatusResult>(), flags: [] as ContraFlag[], guidanceMap: new Map<string, ReturnType<typeof vaxGuidance>>() };
    const guidelineSchedules = data.schedules.filter(s => s.guideline_id === guidelineId);
    const schedMap = new Map(guidelineSchedules.map(s => [s.vaccine_id, s]));
    const statuses = new Map<string, VaxStatusResult>();
    const guidanceMap = new Map<string, ReturnType<typeof vaxGuidance>>();

    const rawDoses = data.doses.map(toRawDose);

    for (const v of data.vaccines) {
      const raw = toRaw(v);
      const sched = schedMap.get(v.id) ?? null;
      const vDoses = dosesFor(v.id, rawDoses);
      const evidence = data.biomarkerEvidence?.[v.id];
      statuses.set(v.id, vaxStatus(raw, sched, vDoses, new Date(), age, evidence));
      const links = data.biomarkerLinks.filter(l => l.vaccine_id === v.id);
      guidanceMap.set(v.id, vaxGuidance(raw, sched, age, sex, links as Parameters<typeof vaxGuidance>[4]));
    }

    // Active conditions come pre-shaped from the API (life_events ∪ health_chapters,
    // mapped by getActiveConditions). Previously hardcoded to [] — which silently
    // disabled every personalized contraindication callout.
    const conditions = data.activeConditions ?? [];
    const conditionRules = data.conditionRules.map(r => ({
      ...r, flags: JSON.stringify(r.flags),
    })) as ConditionRule[];
    const rawVaccines = data.vaccines.map(toRaw);
    const flags = vaxContraindications(
      rawVaccines, guidelineSchedules, rawDoses, conditions, conditionRules, new Date(), age,
    );

    return { statuses, flags, guidanceMap };
  }, [data, guidelineId, age, sex]);

  const counts = useMemo(() => {
    if (!data) return { complete: 0, due: 0, overdue: 0 };
    return data.vaccines.reduce((acc, v) => {
      const s = statuses.get(v.id)?.state;
      if (s === "complete") acc.complete++;
      else if (s === "due") acc.due++;
      else if (s === "overdue") acc.overdue++;
      return acc;
    }, { complete: 0, due: 0, overdue: 0 });
  }, [data, statuses]);

  return {
    data,
    loading: data === null,
    vaccines: data?.vaccines ?? [],
    schedules: data?.schedules ?? [],
    doses: data?.doses ?? [],
    biomarkerLinks: data?.biomarkerLinks ?? [],
    conditionRules: data?.conditionRules ?? [],
    guidelineId,
    guideline: data?.guidelines.find(g => g.id === guidelineId),
    statuses,
    guidanceMap,
    flags,
    counts,
    reload,
  };
}
