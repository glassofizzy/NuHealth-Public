import { NextRequest, NextResponse } from "next/server";
import { enrichProcedureLibrary } from "@/lib/procedureLibraryEnrich";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const db = getDb();
  const cat = db.prepare("SELECT id FROM treatment_catalog WHERE proc_library_id = ? AND type IN ('procedure','physio') LIMIT 1").get(id) as { id: string } | undefined;

  let catalogId = cat?.id;
  if (!catalogId) {
    const lib = db.prepare("SELECT name FROM procedure_library WHERE id = ?").get(id) as { name: string } | undefined;
    if (!lib) return NextResponse.json({ error: "Library entry not found" }, { status: 404 });
    const catByName = db.prepare("SELECT id FROM treatment_catalog WHERE type IN ('procedure','physio') AND lower(name) LIKE lower(?) LIMIT 1").get(`%${lib.name}%`) as { id: string } | undefined;
    catalogId = catByName?.id;
  }

  if (!catalogId) {
    const lib = db.prepare("SELECT name, category FROM procedure_library WHERE id = ?").get(id) as { name: string; category: string } | undefined;
    if (!lib) return NextResponse.json({ error: "Library entry not found" }, { status: 404 });
    const tempType = lib.category === "therapy" ? "physio" : "procedure";
    const tempId = `tmp_${id}`;
    db.prepare("INSERT OR IGNORE INTO treatment_catalog (id, type, name, proc_library_id) VALUES (?, ?, ?, ?)").run(tempId, tempType, lib.name, id);
    const result = await enrichProcedureLibrary(tempId);
    db.prepare("DELETE FROM treatment_catalog WHERE id = ?").run(tempId);
    return NextResponse.json(result);
  }

  const result = await enrichProcedureLibrary(catalogId);
  return NextResponse.json(result);
}
