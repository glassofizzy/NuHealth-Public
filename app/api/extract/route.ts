import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import path from "path";
import fs from "fs/promises";

export const maxDuration = 300;
import { getDb, getReport } from "@/lib/db";
import { extractFromImage } from "@/lib/ollama";
import { GeminiAuthError, isClaudeEnabled } from "@/lib/aiProvider";
import { v4 as uuid } from "uuid";

// Note: Ollama availability is checked lazily inside extractFromImage() —
// only when the Ollama path is actually needed (i.e. OCR/PDF parser produced no results).
export async function POST(req: NextRequest) {
  const body = await req.json() as { reportId?: string; text?: string; forceAI?: boolean; forceClaude?: boolean };

  // ── Text-paste mode ────────────────────────────────────────────────────────
  // User pasted raw lab report text instead of uploading a file.
  // Write it to a .txt file (same pipeline as PDF→OCR→.txt), create a lab_reports row.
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
      const extraction = await extractFromImage(filePath, { forceAI: body.forceAI, forceClaude: body.forceClaude });
      return NextResponse.json({ ...extraction, reportId });
    } catch (e) {
      if (e instanceof GeminiAuthError) {
        return NextResponse.json({ geminiAuthError: true, claudeAvailable: isClaudeEnabled(), reportId });
      }
      const msg = String(e);
      const status = msg.includes("Ollama is not running") ? 503 : 500;
      return NextResponse.json({ error: msg }, { status });
    }
  }

  // ── File-based mode (existing) ────────────────────────────────────────────
  const { reportId, forceAI, forceClaude } = body;
  if (!reportId) return NextResponse.json({ error: "Missing reportId or text" }, { status: 400 });

  const report = getReport(reportId);
  if (!report?.file_path) return NextResponse.json({ error: "Report not found" }, { status: 404 });

  try {
    const extraction = await extractFromImage(report.file_path, { forceAI, forceClaude });
    return NextResponse.json(extraction);
  } catch (e) {
    if (e instanceof GeminiAuthError) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: isClaudeEnabled() });
    }
    const msg = String(e);
    const status = msg.includes("Ollama is not running") ? 503 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
