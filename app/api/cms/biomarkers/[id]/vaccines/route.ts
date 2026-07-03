import { NextRequest, NextResponse } from "next/server";
import { getVaccineLinksForBiomarker } from "@/lib/vaccineDb";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return NextResponse.json(getVaccineLinksForBiomarker(id));
}
