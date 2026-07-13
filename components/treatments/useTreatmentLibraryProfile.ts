"use client";
import { useEffect, useState } from "react";
import type { DrugLibraryEntry } from "@/lib/drugLibraryEnrich";
import type { ProcedureLibraryEntry } from "@/lib/procedureLibraryEnrich";

/**
 * Drawer-level fetch of the reviewed drug OR procedure/therapy library entry for a
 * treatment, by catalog id. The API returns reviewed=1 rows only, so nothing an
 * unreviewed enrichment emits ever renders in the drawer (the safety gate).
 */
export function useDrugLibraryProfile(catalogId: string | null, enabled: boolean) {
  const [entry, setEntry] = useState<DrugLibraryEntry | null>(null);
  useEffect(() => {
    if (!enabled || !catalogId) { setEntry(null); return; }
    let stale = false;
    fetch(`/api/drug-library?catalogId=${encodeURIComponent(catalogId)}`)
      .then(r => r.json())
      .then(j => { if (!stale) setEntry((j.entry ?? null) as DrugLibraryEntry | null); })
      .catch(() => { if (!stale) setEntry(null); });
    return () => { stale = true; };
  }, [enabled, catalogId]);
  return entry;
}

export function useProcedureLibraryProfile(catalogId: string | null, enabled: boolean) {
  const [entry, setEntry] = useState<ProcedureLibraryEntry | null>(null);
  useEffect(() => {
    if (!enabled || !catalogId) { setEntry(null); return; }
    let stale = false;
    fetch(`/api/procedure-library?catalogId=${encodeURIComponent(catalogId)}`)
      .then(r => r.json())
      .then(j => { if (!stale) setEntry((j.entry ?? null) as ProcedureLibraryEntry | null); })
      .catch(() => { if (!stale) setEntry(null); });
    return () => { stale = true; };
  }, [enabled, catalogId]);
  return entry;
}
