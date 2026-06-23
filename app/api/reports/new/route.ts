import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { v4 as uuid } from "uuid";

/**
 * POST /api/reports/new
 *
 * Creates a bare lab_reports row with no associated file — used by the manual
 * single-value entry tab on the upload page. Returns a reportId that the client
 * can store an ExtractionResponse against in sessionStorage, then route to the
 * review page exactly like the file-upload and text-paste flows.
 */
export async function POST() {
  const db = getDb();
  const id = uuid();
  db.prepare(
    "INSERT INTO lab_reports (id, report_date, file_path, file_hash) VALUES (?, ?, ?, ?)"
  ).run(id, new Date().toISOString().slice(0, 10), null, null);
  return NextResponse.json({ reportId: id });
}
