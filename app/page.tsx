import { getLatestResults, getBiomarkers, getCategories, getResultsForBiomarker, resolveRanges } from "@/lib/db";
import { getTimelineEvents } from "@/lib/clinicalEvents";
import { getRecentObservationLogs } from "@/lib/observationDb";
import DashboardClient from "./DashboardClient";

export const dynamic = "force-dynamic";

export default function DashboardPage() {
  const latestResults = getLatestResults();
  const biomarkers    = getBiomarkers();
  const categories    = getCategories();
  const lifeEvents    = getTimelineEvents();

  let optimal = 0, borderline = 0, atrisk = 0;
  for (const r of latestResults) {
    if (r.status === "optimal")         optimal++;
    else if (r.status === "borderline") borderline++;
    else if (r.status === "atrisk")     atrisk++;
  }

  const outOfRange = latestResults
    .filter(r => r.status !== "optimal")
    .sort((a, b) => (a.status === "atrisk" ? -1 : 1))
    .slice(0, 6)
    .map(r => {
      const bio = biomarkers.find(b => b.id === r.biomarker_id);
      const history = getResultsForBiomarker(r.biomarker_id);
      return { result: r, bio, history };
    })
    .filter(x => x.bio) as { result: ReturnType<typeof getLatestResults>[0]; bio: NonNullable<ReturnType<typeof getBiomarkers>[0]>; history: ReturnType<typeof getResultsForBiomarker> }[];

  const heroIds = ["apob", "ldl", "hba1c", "crp", "fer", "vd"];
  const heroData = heroIds.map(id => {
    const bio = biomarkers.find(b => b.id === id);
    if (!bio) return null;
    const history = getResultsForBiomarker(id);
    const latest  = history[history.length - 1];
    if (!latest) return null;
    const range = resolveRanges(id, latest.cycle_phase);
    return { bio, history, latest, range };
  }).filter(Boolean) as NonNullable<{ bio: ReturnType<typeof getBiomarkers>[0]; history: ReturnType<typeof getResultsForBiomarker>; latest: ReturnType<typeof getResultsForBiomarker>[0]; range: ReturnType<typeof resolveRanges> }>[];

  const allDates = lifeEvents.flatMap(e => [e.start_date, e.end_date]).filter(Boolean) as string[];
  const timelineStart = allDates.length ? allDates.reduce((a, b) => a < b ? a : b) : "2024-01-01";
  const timelineEnd   = new Date().toISOString().slice(0, 10);

  return (
    <DashboardClient
      summary={{ optimal, borderline, atrisk, total: latestResults.length }}
      outOfRange={outOfRange}
      heroData={heroData}
      lifeEvents={lifeEvents}
      categories={categories}
      timelineStart={timelineStart}
      timelineEnd={timelineEnd}
      recentLogs={getRecentObservationLogs(8)}
    />
  );
}
