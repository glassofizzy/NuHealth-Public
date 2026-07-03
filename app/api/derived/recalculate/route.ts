import { NextResponse } from "next/server";
import { recomputeAllDerived } from "@/lib/derivedBiomarkers";

export async function POST() {
  recomputeAllDerived();
  return NextResponse.json({ ok: true });
}
