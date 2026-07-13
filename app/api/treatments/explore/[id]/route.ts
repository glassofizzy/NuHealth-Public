import { NextRequest, NextResponse } from "next/server";
import {
  getExploration, updateExploration, setExplorationStatus, deleteExploration,
  fireExplorationPipeline,
} from "@/lib/treatmentExplorer";
import { isClaudeEnabled, isGeminiEnabled, verifyGeminiAuth } from "@/lib/aiProvider";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const row = getExploration(id);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ exploration: row });
}

/**
 * PATCH { action: "rerun" | "archive" | "unarchive", forceClaude? }
 *  - rerun: re-evaluates against CURRENT health data (new generation_id; earlier
 *    traces persist). Powers the card's FAILED → Retry and the drawer's re-run.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const row = getExploration(id);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });

  const body = await req.json() as { action?: string; forceClaude?: boolean };
  switch (body.action) {
    case "rerun": {
      const forceClaude = body.forceClaude === true;
      const geminiAuthError = !forceClaude && isGeminiEnabled() && (await verifyGeminiAuth()) === "auth";
      if (geminiAuthError) {
        updateExploration(id, { run_status: "error", narrative_error: "gemini_auth" });
        return NextResponse.json({ ok: false, run_status: "error", geminiAuthError: true, claudeAvailable: isClaudeEnabled() });
      }
      updateExploration(id, { run_status: "running", narrative_error: null });
      fireExplorationPipeline(id, { forceClaude });
      return NextResponse.json({ ok: true, run_status: "running" });
    }
    case "archive":
      setExplorationStatus(id, "archived");
      return NextResponse.json({ ok: true });
    case "unarchive":
      setExplorationStatus(id, "explored");
      return NextResponse.json({ ok: true });
    default:
      return NextResponse.json({ error: "invalid action" }, { status: 400 });
  }
}

/** The drawer's Discard — removes the exploration; LLM traces are kept. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return deleteExploration(id)
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "not found" }, { status: 404 });
}
