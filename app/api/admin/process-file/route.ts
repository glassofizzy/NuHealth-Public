/**
 * Dev/test helper — processes a local file path through the full upload + extract + save pipeline.
 * Accepts a filePath on the server's filesystem. Used for testing the new biomarker enrichment flow.
 * NOT exposed in production (no auth risk here since it's local-only).
 */
import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { scrubAndStore } from "@/lib/privacy";
import { getDb, getUserProfile, computeStatus, resolveRanges } from "@/lib/db";
import { BIOMARKER_ALIASES } from "@/lib/biomarkerAliases";
import { extractBiomarkers } from "@/lib/biomarkerExtract";
import { generateReportInsights } from "@/lib/insights";
import { enrichNewBiomarker } from "@/lib/biomarkerEnrich";
import { v4 as uuid } from "uuid";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const { filePath } = await req.json() as { filePath: string };
  if (!filePath || !fs.existsSync(filePath)) {
    return NextResponse.json({ error: "File not found: " + filePath }, { status: 400 });
  }

  const buf = fs.readFileSync(filePath);
  const fileName = filePath.split("/").pop() ?? "test.pdf";

  // 1. Store + scrub
  const { filePath: storedPath, hash } = await scrubAndStore(buf, fileName);

  const db = getDb();
  const existing = db.prepare("SELECT id FROM lab_reports WHERE file_hash = ?").get(hash) as { id: string } | undefined;
  if (existing) {
    return NextResponse.json({ reportId: existing.id, duplicate: true });
  }

  const reportId = uuid();
  db.prepare("INSERT INTO lab_reports (id, report_date, file_path, file_hash) VALUES (?, ?, ?, ?)")
    .run(reportId, new Date().toISOString().slice(0, 10), storedPath, hash);

  // 2. Extract (server-side test helper → consent:true bypasses the PII gate)
  let extraction;
  try {
    const outcome = await extractBiomarkers({ filePath: storedPath }, { consent: true });
    if ("geminiAuthError" in outcome) {
      return NextResponse.json({ error: "Gemini auth required — run gcloud auth application-default login" }, { status: 401 });
    }
    if ("needsConsent" in outcome) {
      return NextResponse.json({ error: "PII consent required (unexpected for admin route)" }, { status: 409 });
    }
    extraction = outcome.result;
  } catch (e) {
    return NextResponse.json({ error: "Extraction failed: " + String(e) }, { status: 500 });
  }

  if (!extraction.results?.length) {
    return NextResponse.json({ reportId, extracted: 0, message: "No results extracted" });
  }

  // 3. Save results (same logic as POST /api/reports)
  const profile = getUserProfile();
  const userSex = profile?.sex ?? null;
  const userAge = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;

  db.prepare("UPDATE lab_reports SET report_date = ?, lab_name = ? WHERE id = ?")
    .run(extraction.reportDate ?? new Date().toISOString().slice(0, 10), extraction.labName ?? null, reportId);

  const enrichQueue: { biomarkerId: string; rawName: string; unit: string }[] = [];
  const seenBiomarkerIds = new Set<string>();

  db.transaction(() => {
    for (const r of extraction.results) {
      if (!r.biomarkerName || r.value == null || r.value < 0) continue;

      let cat = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER(?)").get(r.category ?? "") as { id: string } | undefined;
      if (!cat) {
        const catId = (r.category ?? "unknown").toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
        db.prepare("INSERT OR IGNORE INTO categories (id, name) VALUES (?, ?)").run(catId, r.category ?? "Unknown");
        cat = { id: catId };
      }

      let bio = db.prepare("SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?)").get(r.biomarkerName) as { id: string } | undefined;
      if (!bio) {
        const canonicalId = BIOMARKER_ALIASES[r.biomarkerName.toLowerCase().trim()];
        if (canonicalId) bio = db.prepare("SELECT id FROM biomarkers WHERE id = ?").get(canonicalId) as { id: string } | undefined;
      }

      if (!bio) {
        const bioId = uuid();
        db.prepare("INSERT INTO biomarkers (id, category_id, name, unit) VALUES (?, ?, ?, ?)")
          .run(bioId, cat.id, r.biomarkerName, r.unit ?? null);
        bio = { id: bioId };
        enrichQueue.push({ biomarkerId: bioId, rawName: r.biomarkerName, unit: r.unit ?? "" });
      }

      if (seenBiomarkerIds.has(bio.id)) continue;
      seenBiomarkerIds.add(bio.id);

      const range = resolveRanges(bio.id, null, null, userSex, userAge);
      const status = range ? computeStatus(r.value, range) : null;
      const labFlag = r.status === "high" ? "H" : r.status === "low" ? "L" : null;

      db.prepare(`INSERT INTO test_results
        (id, report_id, biomarker_id, value, status, cycle_phase, lab_ref_text, lab_flag, lab_unit)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uuid(), reportId, bio.id, r.value, status, null,
          r.referenceText ?? null, labFlag, r.unit ?? null);
    }
  })();

  for (const item of enrichQueue) {
    enrichNewBiomarker(item.biomarkerId, item.rawName, item.unit).catch(err =>
      console.error("[process-file] enrichment failed for", item.rawName, err)
    );
  }

  generateReportInsights(reportId)
    .then(r => {
      if (!r.ok) console.warn(`[process-file] insights gen failed at ${r.stage}: ${r.reason}`);
    })
    .catch(err => console.error("[process-file] insights threw:", err));

  return NextResponse.json({
    reportId,
    extracted: extraction.results.length,
    saved: seenBiomarkerIds.size,
    newBiomarkers: enrichQueue.map(e => e.rawName),
    labName: extraction.labName,
    reportDate: extraction.reportDate,
  });
}
