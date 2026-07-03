import { NextRequest, NextResponse } from "next/server";
import { getAllSupplementLibraryEntries, getSupplementLibraryByCatalog, lookupRdaForProfile } from "@/lib/supplementLibraryEnrich";
import { getDb, getUserProfile } from "@/lib/db";
import { randomUUID } from "crypto";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const catalogId = searchParams.get("catalogId");
    if (catalogId) {
      const entry = getSupplementLibraryByCatalog(catalogId, true);
      if (!entry) return NextResponse.json({ entry: null, matched_rda: null });
      const profile = getUserProfile();
      const matched_rda = lookupRdaForProfile(entry.rda_ranges, profile);
      return NextResponse.json({ entry, matched_rda });
    }
    return NextResponse.json({ entries: getAllSupplementLibraryEntries() });
  } catch (err) {
    console.error("[GET /api/supplement-library]", err);
    return NextResponse.json({ error: "Failed to load supplement library" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { compound } = await req.json() as { compound?: string };
    if (!compound?.trim()) return NextResponse.json({ error: "compound is required" }, { status: 400 });
    const db = getDb();
    const existing = db.prepare("SELECT id FROM supplement_library WHERE lower(compound) = lower(?)").get(compound.trim());
    if (existing) return NextResponse.json({ error: "Compound already exists in library" }, { status: 409 });
    const id = `supl_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    db.prepare("INSERT INTO supplement_library (id, compound) VALUES (?, ?)").run(id, compound.trim());
    const entry = db.prepare("SELECT * FROM supplement_library WHERE id = ?").get(id);
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/supplement-library]", err);
    return NextResponse.json({ error: "Failed to create entry" }, { status: 500 });
  }
}
