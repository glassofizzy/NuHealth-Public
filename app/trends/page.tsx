import { getBiomarkers, getCategories, getResultsForBiomarker, resolveRanges, computeStatus } from "@/lib/db";
import { getTimelineEvents } from "@/lib/clinicalEvents";
import TrendsClient from "./TrendsClient";

export const dynamic = "force-dynamic";

export default function TrendsPage() {
  const biomarkers  = getBiomarkers();
  const categories  = getCategories();
  const lifeEvents  = getTimelineEvents();

  // Pre-build readings for all markers (lightweight — just latest status for picker dots)
  const markerMeta = biomarkers.map(b => {
    const history = getResultsForBiomarker(b.id);
    const latest  = history.at(-1);
    const range   = latest ? resolveRanges(b.id, latest.cycle_phase) : null;
    const status  = latest && range ? computeStatus(latest.value, range) : null;
    return { id: b.id, name: b.name, categoryId: b.category_id, unit: b.unit, phaseDependent: !!b.phase_dependent, latestStatus: status, description: b.description ?? null };
  });

  return (
    <TrendsClient
      biomarkers={biomarkers}
      categories={categories}
      markerMeta={markerMeta}
      lifeEvents={lifeEvents}
    />
  );
}
