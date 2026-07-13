import { NextRequest, NextResponse } from "next/server";
import { backfillProcedureLibrary } from "@/lib/procedureLibraryEnrich";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({})) as { force?: boolean };
    const results = await backfillProcedureLibrary({ force: body.force });
    const enriched = results.filter(r => r.ok).length;
    const skipped = results.filter(r => !r.ok).length;
    return NextResponse.json({ ok: true, enriched, skipped, total: results.length, results });
  } catch (err) {
    console.error("[POST /api/procedure-library/backfill]", err);
    return NextResponse.json({ error: "Backfill failed" }, { status: 500 });
  }
}
