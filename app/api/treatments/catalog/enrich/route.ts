import { NextRequest, NextResponse } from "next/server";
import { enrichCatalogEntry, backfillCatalog } from "@/lib/treatmentEnrich";

export const dynamic = "force-dynamic";

/**
 * Workstream B — trigger catalog enrichment.
 *   POST { catalogId }        → enrich one entry
 *   POST { all: true, force?} → backfill all unenriched (force re-runs enriched)
 * Output lands reviewed=0; curate via /api/treatments/catalog/review.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { catalogId?: string; all?: boolean; force?: boolean };
  try {
    if (body.catalogId) {
      return NextResponse.json(await enrichCatalogEntry(body.catalogId));
    }
    if (body.all) {
      const results = await backfillCatalog({ force: body.force });
      const enriched = results.filter(r => r.ok).length;
      return NextResponse.json({ enriched, total: results.length, results });
    }
    return NextResponse.json({ error: "provide { catalogId } or { all: true }" }, { status: 400 });
  } catch (err) {
    console.error("[POST /api/treatments/catalog/enrich] fatal:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
