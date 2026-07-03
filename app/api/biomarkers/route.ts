import { NextRequest, NextResponse } from "next/server";
import { getDb, getBiomarkers, getCategories } from "@/lib/db";
import { v4 as uuid } from "uuid";

export async function GET() {
  const biomarkers = getBiomarkers();
  const categories = getCategories();
  return NextResponse.json({ biomarkers, categories });
}

export async function POST(req: NextRequest) {
  const body = await req.json() as { name: string; categoryId: string; unit?: string; description?: string };
  const db = getDb();
  const id = uuid();
  db.prepare("INSERT INTO biomarkers (id, category_id, name, unit, description) VALUES (?, ?, ?, ?, ?)")
    .run(id, body.categoryId, body.name, body.unit || null, body.description || null);
  return NextResponse.json({ id });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json() as { id: string; name?: string; unit?: string; description?: string; categoryId?: string };
  const db = getDb();
  if (body.name)        db.prepare("UPDATE biomarkers SET name = ? WHERE id = ?").run(body.name, body.id);
  if (body.unit)        db.prepare("UPDATE biomarkers SET unit = ? WHERE id = ?").run(body.unit, body.id);
  if (body.description) db.prepare("UPDATE biomarkers SET description = ? WHERE id = ?").run(body.description, body.id);
  if (body.categoryId)  db.prepare("UPDATE biomarkers SET category_id = ? WHERE id = ?").run(body.categoryId, body.id);
  return NextResponse.json({ ok: true });
}
