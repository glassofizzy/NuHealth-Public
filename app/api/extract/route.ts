import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import path from "path";
import fs from "fs/promises";

export const maxDuration = 300;
import { getDb, getReport } from "@/lib/db";
import { extractBiomarkers } from "@/lib/biomarkerExtract";
import { v4 as uuid } from "uuid";

// Extraction is LLM-first for every input (see lib/extractDocument.ts). The deterministic
// pdfParser runs only as a fallback when the LLM fails or returns nothing. Ollama is used
// only when no cloud provider is configured. PII consent for images/PDFs is gated inside
// extractBiomarkers → extractStructured (returns { needsConsent } until the user agrees).
export async function POST(req: NextRequest) {
  const body = await req.json() as { reportId?: string; text?: string; forceClaude?: boolean; consent?: boolean };

  // ── Text-paste mode ────────────────────────────────────────────────────────
  if (body.text) {
    const text = body.text.trim();
    if (!text) return NextResponse.json({ error: "Empty text" }, { status: 400 });

    const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
    const uploadsDir = path.join(process.cwd(), "data", "uploads");
    await fs.mkdir(uploadsDir, { recursive: true });
    const filePath = path.join(uploadsDir, `${hash}.txt`);
    await fs.writeFile(filePath, text, "utf8");

    const db = getDb();
    const existing = db.prepare("SELECT id FROM lab_reports WHERE file_hash = ?")
      .get(hash) as { id: string } | undefined;
    let reportId: string;
    if (existing) {
      reportId = existing.id;
    } else {
      reportId = uuid();
      db.prepare(
        "INSERT INTO lab_reports (id, report_date, file_path, file_hash) VALUES (?, ?, ?, ?)"
      ).run(reportId, new Date().toISOString().slice(0, 10), filePath, hash);
    }

    try {
      const outcome = await extractBiomarkers({ text }, { forceClaude: body.forceClaude, consent: body.consent });
      if ("geminiAuthError" in outcome) {
        return NextResponse.json({ geminiAuthError: true, claudeAvailable: outcome.claudeAvailable, reportId });
      }
      if ("needsConsent" in outcome) {
        return NextResponse.json({ needsConsent: true, piiFields: outcome.piiFields, reportId });
      }
      return NextResponse.json({ ...outcome.result, reportId });
    } catch (e) {
      const msg = String(e);
      const status = msg.includes("Ollama is not running") ? 503 : 500;
      return NextResponse.json({ error: msg }, { status });
    }
  }

  // ── File-based mode ──────────────────────────────────────────────────────────
  const { reportId, forceClaude, consent } = body;
  if (!reportId) return NextResponse.json({ error: "Missing reportId or text" }, { status: 400 });

  const report = getReport(reportId);
  if (!report?.file_path) return NextResponse.json({ error: "Report not found" }, { status: 404 });

  try {
    const outcome = await extractBiomarkers({ filePath: report.file_path }, { forceClaude, consent });
    if ("geminiAuthError" in outcome) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: outcome.claudeAvailable });
    }
    if ("needsConsent" in outcome) {
      return NextResponse.json({ needsConsent: true, piiFields: outcome.piiFields });
    }
    return NextResponse.json(outcome.result);
  } catch (e) {
    const msg = String(e);
    const status = msg.includes("Ollama is not running") ? 503 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
