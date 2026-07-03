import { NextResponse } from "next/server";
import { computeRetests } from "@/lib/retestEngine";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ entries: computeRetests() });
}
