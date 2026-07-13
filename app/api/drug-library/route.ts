import { NextRequest, NextResponse } from "next/server";
import { getAllDrugLibraryEntries, getDrugLibraryByCatalog, createDrugLibraryEntry, getDrugLibraryById } from "@/lib/drugLibraryEnrich";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const catalogId = searchParams.get("catalogId");
    if (catalogId) {
      const entry = getDrugLibraryByCatalog(catalogId, true);
      return NextResponse.json({ entry: entry ?? null });
    }
    return NextResponse.json({ entries: getAllDrugLibraryEntries() });
  } catch (err) {
    console.error("[GET /api/drug-library]", err);
    return NextResponse.json({ error: "Failed to load drug library" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { generic_name } = await req.json() as { generic_name?: string };
    if (!generic_name?.trim()) return NextResponse.json({ error: "generic_name is required" }, { status: 400 });
    const result = createDrugLibraryEntry(generic_name);
    if (!result.ok) return NextResponse.json({ error: result.reason === "already exists" ? "Drug already exists in library" : result.reason }, { status: result.reason === "already exists" ? 409 : 400 });
    return NextResponse.json({ entry: getDrugLibraryById(result.id!) }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/drug-library]", err);
    return NextResponse.json({ error: "Failed to create entry" }, { status: 500 });
  }
}
