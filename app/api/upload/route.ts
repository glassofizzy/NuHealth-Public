import { NextRequest, NextResponse } from "next/server";
import { scrubAndStore } from "@/lib/privacy";
import { getDb } from "@/lib/db";
import { v4 as uuid } from "uuid";

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const file = form.get("file") as File | null;
  if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });

  const buf = Buffer.from(await file.arrayBuffer());

  try {
    const { filePath, hash } = await scrubAndStore(buf, file.name);

    // Check for duplicate
    const db = getDb();
    const existing = db.prepare("SELECT id FROM lab_reports WHERE file_hash = ?").get(hash) as { id: string } | undefined;
    if (existing) {
      return NextResponse.json({ reportId: existing.id, duplicate: true });
    }

    const reportId = uuid();
    db.prepare(
      "INSERT INTO lab_reports (id, report_date, file_path, file_hash) VALUES (?, ?, ?, ?)"
    ).run(reportId, new Date().toISOString().slice(0, 10), filePath, hash);

    return NextResponse.json({ reportId, filePath, duplicate: false });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
