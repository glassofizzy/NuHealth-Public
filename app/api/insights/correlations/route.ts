import { NextResponse } from "next/server";
import { computeCorrelations } from "@/lib/correlationEngine";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ entries: computeCorrelations() });
}
