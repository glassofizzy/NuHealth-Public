import { NextRequest, NextResponse } from "next/server";
import { approveDrugLibraryEntry } from "@/lib/drugLibraryEnrich";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const result = await approveDrugLibraryEntry(id);
    if (!result.ok) return NextResponse.json({ error: "Entry not found" }, { status: 404 });
    return NextResponse.json({
      ok: true,
      geminiAuthError: result.geminiAuthError ?? false,
      claudeAvailable: result.claudeAvailable ?? false,
    });
  } catch (err) {
    console.error("[POST /api/drug-library/[id]/review]", err);
    return NextResponse.json({ error: "Approval failed" }, { status: 500 });
  }
}
