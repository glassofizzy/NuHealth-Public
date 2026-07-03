import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { randomUUID } from "crypto";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await request.json();
  const { life_event_kind, label_pattern, flags, description } = body;
  if (!flags) return NextResponse.json({ error: "flags required" }, { status: 400 });

  const db = getDb();
  const id = randomUUID();
  db.prepare(`
    INSERT INTO vaccine_condition_rules (id, life_event_kind, label_pattern, flags, description)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, life_event_kind ?? null, label_pattern ?? null, flags, description ?? null);

  return NextResponse.json({ id });
}
