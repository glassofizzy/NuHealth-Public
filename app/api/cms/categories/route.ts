import { NextRequest, NextResponse } from "next/server";
import { getAllCategories, createCategory } from "@/lib/db";

export async function GET() {
  return NextResponse.json(getAllCategories());
}

export async function POST(req: NextRequest) {
  const body = await req.json() as { name?: string; description?: string | null };
  if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
  try {
    const cat = createCategory({ name: body.name.trim(), description: body.description ?? null });
    return NextResponse.json(cat, { status: 201 });
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 400 });
  }
}
