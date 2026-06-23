import { getDisplayBiomarkers, getDisplayCategories, getLatestResults, resolveRanges } from "@/lib/db";
import BiomearkersClient from "./BiomearkersClient";

export const dynamic = "force-dynamic";

export default function BiomearkersPage() {
  const biomarkers    = getDisplayBiomarkers();
  const categories    = getDisplayCategories();
  const latestResults = getLatestResults();

  const resultMap = new Map(latestResults.map(r => [r.biomarker_id, r]));

  const enriched = biomarkers.map(b => {
    const r = resultMap.get(b.id);
    const range = r ? resolveRanges(b.id, r.cycle_phase) : null;
    return { biomarker: b, result: r || null, range };
  });

  return <BiomearkersClient enriched={enriched} categories={categories} />;
}
