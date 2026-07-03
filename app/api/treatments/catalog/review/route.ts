import { NextRequest, NextResponse } from "next/server";
import { getPendingEnrichments, approveEnrichment } from "@/lib/treatmentEnrich";

export const dynamic = "force-dynamic";

/** GET — list catalog entries with unreviewed (reviewed=0) LLM enrichment. */
export async function GET() {
  try {
    return NextResponse.json({ pending: getPendingEnrichments() });
  } catch (err) {
    console.error("[GET /api/treatments/catalog/review] fatal:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** POST { catalogId } — approve an entry's enrichment → reviewed=1 (engine now evaluates it). */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { catalogId?: string };
  if (!body.catalogId) return NextResponse.json({ error: "catalogId required" }, { status: 400 });
  try {
    return NextResponse.json(approveEnrichment(body.catalogId));
  } catch (err) {
    console.error("[POST /api/treatments/catalog/review] fatal:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
