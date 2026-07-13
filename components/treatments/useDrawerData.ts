"use client";
import { useEffect, useState, useCallback } from "react";
import {
  parseArr,
  type DosageInsight, type InsightResult, type LibraryEntry, type MatchedDosing,
} from "./drawerTypes";

export interface UseCaseView { label: string; evidence: string }
export interface IntakeRuleView { rule: string; reason?: string }
export interface RelationView { compound: string; benefit?: string; effect?: string }
export interface BrandAlertView { brand: string; date?: string; type: string; note: string }

/** One drawer-level fetch of the supplement-library entry + matched dosing,
 *  feeding the What-it's-for / Dosage / How-to-take-it / Side-effects cards. */
export function useSupplementLibrary(catalogId: string | null, treatmentId: string, enabled: boolean) {
  const [lib, setLib] = useState<LibraryEntry | null>(null);
  const [matchedDosing, setMatchedDosing] = useState<MatchedDosing | null>(null);
  const [loading, setLoading] = useState(enabled && !!catalogId);

  useEffect(() => {
    if (!enabled || !catalogId) { setLib(null); setMatchedDosing(null); setLoading(false); return; }
    let stale = false;
    setLoading(true);
    fetch(`/api/supplement-library?catalogId=${encodeURIComponent(catalogId)}&treatmentId=${encodeURIComponent(treatmentId)}`)
      .then(r => r.json())
      .then(j => { if (stale) return; setLib(j.entry ?? null); setMatchedDosing(j.matched_dosing ?? null); setLoading(false); })
      .catch(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [enabled, catalogId, treatmentId]);

  return {
    lib, matchedDosing, loading,
    useCases: lib ? parseArr<UseCaseView>(lib.use_cases) : [],
    intakeRules: lib ? parseArr<IntakeRuleView>(lib.intake_guidance) : [],
    synergies: lib ? parseArr<RelationView>(lib.synergies) : [],
    antagonists: lib ? parseArr<RelationView>(lib.antagonists) : [],
    brandAlerts: lib ? parseArr<BrandAlertView>(lib.brand_alerts) : [],
  };
}

export type SupplementLibraryData = ReturnType<typeof useSupplementLibrary>;

/** Dosage insight: GET on mount (seeded from the cached attribute), refresh = POST. */
export function useDosageInsight(treatmentId: string, initialInsight: DosageInsight | undefined, enabled: boolean) {
  const [insight, setInsight] = useState<InsightResult | null>(
    initialInsight ? { type: "insight", data: initialInsight } : null
  );
  const [loading, setLoading] = useState(enabled && !initialInsight);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    let stale = false;
    fetch(`/api/treatments/${treatmentId}/dosage-insight`)
      .then(r => r.json())
      .then((j: InsightResult) => { if (stale) return; setInsight(j); setLoading(false); })
      .catch(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [enabled, treatmentId]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const j = await fetch(`/api/treatments/${treatmentId}/dosage-insight`, { method: "POST" }).then(r => r.json()) as InsightResult;
      setInsight(j);
    } finally {
      setRefreshing(false);
    }
  }, [treatmentId]);

  return { insight, loading, refreshing, refresh };
}
