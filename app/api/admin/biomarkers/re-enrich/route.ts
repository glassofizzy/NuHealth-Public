import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { enrichNewBiomarker } from "@/lib/biomarkerEnrich";

export async function POST(req: NextRequest) {
  const { biomarkerId } = await req.json() as { biomarkerId: string };
  const db = getDb();
  const bio = db
    .prepare("SELECT id, name, unit FROM biomarkers WHERE id = ?")
    .get(biomarkerId) as { id: string; name: string; unit: string | null } | undefined;
  if (!bio) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Remove any existing pending row so enrichNewBiomarker() doesn't skip
  db.prepare("DELETE FROM pending_biomarkers WHERE biomarker_id = ? AND status = 'pending'").run(biomarkerId);

  // Fire-and-forget (same pattern as the reports route)
  enrichNewBiomarker(bio.id, bio.name, bio.unit).catch(err =>
    console.error("[re-enrich]", err)
  );

  return NextResponse.json({ ok: true });
}
