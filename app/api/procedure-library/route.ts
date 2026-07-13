import { NextRequest, NextResponse } from "next/server";
import { getAllProcedureLibraryEntries, getProcedureLibraryByCatalog, createProcedureLibraryEntry, getProcedureLibraryById, type ProcCategory } from "@/lib/procedureLibraryEnrich";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const catalogId = searchParams.get("catalogId");
    if (catalogId) {
      const entry = getProcedureLibraryByCatalog(catalogId, true);
      return NextResponse.json({ entry: entry ?? null });
    }
    return NextResponse.json({ entries: getAllProcedureLibraryEntries() });
  } catch (err) {
    console.error("[GET /api/procedure-library]", err);
    return NextResponse.json({ error: "Failed to load procedure library" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { name, category } = await req.json() as { name?: string; category?: ProcCategory };
    if (!name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
    const result = createProcedureLibraryEntry(name, category === "therapy" ? "therapy" : "procedure");
    if (!result.ok) return NextResponse.json({ error: result.reason === "already exists" ? "Already exists in library" : result.reason }, { status: result.reason === "already exists" ? 409 : 400 });
    return NextResponse.json({ entry: getProcedureLibraryById(result.id!) }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/procedure-library]", err);
    return NextResponse.json({ error: "Failed to create entry" }, { status: 500 });
  }
}
