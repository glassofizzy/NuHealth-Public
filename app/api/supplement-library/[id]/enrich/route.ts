import { NextRequest, NextResponse } from "next/server";
import { enrichSupplementLibrary } from "@/lib/supplementLibraryEnrich";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  // id here is the supplement_library id — find the first catalog entry linked to it.
  const db = getDb();
  const cat = db.prepare("SELECT id FROM treatment_catalog WHERE library_id = ? AND type = 'supplement' LIMIT 1").get(id) as { id: string } | undefined;

  // If no catalog entry linked yet, try matching by compound name.
  let catalogId = cat?.id;
  if (!catalogId) {
    const lib = db.prepare("SELECT compound FROM supplement_library WHERE id = ?").get(id) as { compound: string } | undefined;
    if (!lib) return NextResponse.json({ error: "Library entry not found" }, { status: 404 });
    const catByName = db.prepare("SELECT id FROM treatment_catalog WHERE type = 'supplement' AND lower(name) LIKE lower(?) LIMIT 1").get(`%${lib.compound}%`) as { id: string } | undefined;
    catalogId = catByName?.id;
  }

  if (!catalogId) {
    // No catalog entry — enriching without one. We can still run enrichment directly.
    const lib = db.prepare("SELECT compound FROM supplement_library WHERE id = ?").get(id) as { compound: string } | undefined;
    if (!lib) return NextResponse.json({ error: "Library entry not found" }, { status: 404 });

    // Create a temporary stub catalog entry for enrichment.
    const tempId = `tmp_${id}`;
    db.prepare("INSERT OR IGNORE INTO treatment_catalog (id, type, name, library_id) VALUES (?, 'supplement', ?, ?)").run(tempId, lib.compound, id);
    const result = await enrichSupplementLibrary(tempId);
    // Clean up temp entry.
    db.prepare("DELETE FROM treatment_catalog WHERE id = ?").run(tempId);
    return NextResponse.json(result);
  }

  const result = await enrichSupplementLibrary(catalogId);
  return NextResponse.json(result);
}
