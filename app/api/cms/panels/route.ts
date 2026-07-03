import { NextRequest, NextResponse } from "next/server";
import { getAllPanels, createPanel } from "@/lib/db";

export async function GET() {
  return NextResponse.json(getAllPanels());
}

export async function POST(req: NextRequest) {
  const { name, description } = await req.json() as { name: string; description?: string | null };
  if (!name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
  try {
    const panel = createPanel(name.trim(), description);
    return NextResponse.json(panel, { status: 201 });
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 400 });
  }
}
