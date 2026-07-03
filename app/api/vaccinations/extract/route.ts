import { NextRequest, NextResponse } from "next/server";
import path from "path";
import fs from "fs";
import { getVaccines } from "@/lib/vaccineDb";
import { VACCINE_SYSTEM_PROMPT, mapVaccineDoses, type VaccineDoseExtraction } from "@/lib/vaccineExtractor";
import { extractStructured } from "@/lib/extractDocument";
import { isLLMEnabled, type LLMMetrics } from "@/lib/aiProvider";
import { newGenerationId, makeTraceCallback, writeFailureTrace } from "@/lib/insightTracer";

export const maxDuration = 300;

const UPLOADS_DIR = path.join(process.cwd(), "data", "uploads");

export async function POST(req: NextRequest) {
  const body = await req.json() as { fileHash: string; forceClaude?: boolean; consent?: boolean };
  const { fileHash, forceClaude, consent } = body;
  if (!fileHash) return NextResponse.json({ error: "fileHash required" }, { status: 400 });

  if (!isLLMEnabled()) {
    return NextResponse.json(
      { error: "No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)", doses: [] },
      { status: 503 },
    );
  }

  let filePath: string | null = null;
  try {
    const files = fs.readdirSync(UPLOADS_DIR);
    const match = files.find(f => f.startsWith(fileHash));
    if (match) filePath = path.join(UPLOADS_DIR, match);
  } catch {
    return NextResponse.json({ error: "Uploads directory not accessible", doses: [] }, { status: 500 });
  }
  if (!filePath || !fs.existsSync(filePath)) {
    return NextResponse.json({ error: "File not found", doses: [] }, { status: 404 });
  }

  const vaccineNames = getVaccines().map(v => v.name);

  // Trace logging (stage 'vaccine_extraction') — capture provider metrics via onMetrics.
  const traceOpts = {
    generationId: newGenerationId(),
    reportId: null,
    stage: "vaccine_extraction" as const,
    systemPrompt: VACCINE_SYSTEM_PROMPT,
    userMessage: "[vaccine certificate image]",
  };
  let stageMetrics: LLMMetrics | null = null;

  try {
    const outcome = await extractStructured<VaccineDoseExtraction[]>({
      filePath,
      textPrompt: VACCINE_SYSTEM_PROMPT,
      visionPrompt: VACCINE_SYSTEM_PROMPT,
      coerce: parsed => mapVaccineDoses(parsed, vaccineNames),
      forceClaude,
      consent,
      onMetrics: m => { stageMetrics = m; },
    });

    if (stageMetrics) {
      makeTraceCallback(traceOpts)(stageMetrics);
    }

    if ("geminiAuthError" in outcome) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: outcome.claudeAvailable, doses: [] });
    }
    if ("needsConsent" in outcome) {
      return NextResponse.json({ needsConsent: true, piiFields: outcome.piiFields, doses: [] });
    }
    return NextResponse.json({ doses: outcome.result });
  } catch (err) {
    writeFailureTrace(traceOpts, err);
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[vaccinations/extract] extraction failed:", msg);
    return NextResponse.json({ error: msg, doses: [] }, { status: 500 });
  }
}
