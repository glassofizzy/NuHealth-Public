import { NextRequest, NextResponse } from "next/server";
import { getDb, lookupAlias } from "@/lib/db";
import { BIOMARKER_ALIASES, aliasKeyCandidates } from "@/lib/biomarkerAliases";
import { findFuzzyMatches } from "@/lib/biomarkerEnrich";

export interface SuggestResult {
  id: string;
  name: string;
  unit: string | null;
  distance: number;
  matchType: "exact" | "alias" | "fuzzy";
}

/**
 * GET /api/biomarkers/suggest?q=<name>
 *
 * Returns up to 3 existing biomarkers that are close matches for the given name.
 * Used by the upload review page to let users map an unrecognized biomarker to an
 * existing canonical one before saving, instead of silently creating a duplicate.
 *
 * Response:
 *   { suggestions: SuggestResult[] }
 *   Empty array = no plausible matches, the biomarker is genuinely new.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q")?.trim();
  if (!q) return NextResponse.json({ suggestions: [] });

  const db = getDb();
  const normalized = q.toLowerCase();

  // 1. Exact name match (case-insensitive)
  const exactBio = db.prepare("SELECT id, name, unit FROM biomarkers WHERE LOWER(name) = ?")
    .get(normalized) as { id: string; name: string; unit: string | null } | undefined;
  if (exactBio) {
    return NextResponse.json({
      suggestions: [{ ...exactBio, distance: 0, matchType: "exact" as const }],
    });
  }

  // 2. Alias match — DB aliases take priority over static file. Try each high-precision
  // name variant (full name, then the parenthetical abbreviation) so "Long Name (ABBR)"
  // forms map to the existing marker instead of being offered as a brand-new one.
  for (const key of aliasKeyCandidates(q)) {
    const aliasId = lookupAlias(key) ?? BIOMARKER_ALIASES[key];
    if (aliasId) {
      const bio = db.prepare("SELECT id, name, unit FROM biomarkers WHERE id = ?")
        .get(aliasId) as { id: string; name: string; unit: string | null } | undefined;
      if (bio) {
        return NextResponse.json({
          suggestions: [{ ...bio, distance: 0, matchType: "alias" as const }],
        });
      }
    }
  }

  // 3. Fuzzy matches — top 3 candidates
  const fuzzy = findFuzzyMatches(q, 3);
  const suggestions: SuggestResult[] = fuzzy.map(f => {
    const bio = db.prepare("SELECT unit FROM biomarkers WHERE id = ?")
      .get(f.id) as { unit: string | null } | undefined;
    return { id: f.id, name: f.name, unit: bio?.unit ?? null, distance: f.distance, matchType: "fuzzy" as const };
  });

  return NextResponse.json({ suggestions });
}
