import { NextRequest, NextResponse } from "next/server";
import { enrichDrugLibrary } from "@/lib/drugLibraryEnrich";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const db = getDb();
  // id is the drug_library id — find a linked medication/injection catalog entry.
  const cat = db.prepare("SELECT id FROM treatment_catalog WHERE drug_library_id = ? AND type IN ('medication','injection') LIMIT 1").get(id) as { id: string } | undefined;

  let catalogId = cat?.id;
  if (!catalogId) {
    const lib = db.prepare("SELECT generic_name FROM drug_library WHERE id = ?").get(id) as { generic_name: string } | undefined;
    if (!lib) return NextResponse.json({ error: "Library entry not found" }, { status: 404 });
    const catByName = db.prepare("SELECT id FROM treatment_catalog WHERE type IN ('medication','injection') AND lower(name) LIKE lower(?) LIMIT 1").get(`%${lib.generic_name}%`) as { id: string } | undefined;
    catalogId = catByName?.id;
  }

  if (!catalogId) {
    // No catalog entry — enrich via a temporary stub linked to this library row.
    const lib = db.prepare("SELECT generic_name FROM drug_library WHERE id = ?").get(id) as { generic_name: string } | undefined;
    if (!lib) return NextResponse.json({ error: "Library entry not found" }, { status: 404 });
    const tempId = `tmp_${id}`;
    db.prepare("INSERT OR IGNORE INTO treatment_catalog (id, type, name, drug_library_id) VALUES (?, 'medication', ?, ?)").run(tempId, lib.generic_name, id);
    const result = await enrichDrugLibrary(tempId);
    db.prepare("DELETE FROM treatment_catalog WHERE id = ?").run(tempId);
    return NextResponse.json(result);
  }

  const result = await enrichDrugLibrary(catalogId);
  return NextResponse.json(result);
}
