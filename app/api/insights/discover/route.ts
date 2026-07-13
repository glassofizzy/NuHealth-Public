import { NextRequest, NextResponse } from "next/server";
import { isLLMEnabled, isClaudeEnabled, GeminiAuthError } from "@/lib/aiProvider";
import { runDiscovery } from "@/lib/discovery/discover";

export const dynamic = "force-dynamic";

// Manual "deep research" pass (Workstream G, G2) — runs all lenses (incl. L5) at a
// heavier setting, then the caller re-fetches /api/insights to show the new
// "Worth exploring" items blended in.
//
// Optional JSON body { mode, forceClaude } lets the Gemini-reauth CTA re-run the
// baseline pass a trigger skipped (treatment add with expired ADC) or run it on
// Claude via "Use Claude Instead". No body keeps the original behaviour (deep, Gemini).
export async function POST(req: NextRequest) {
  if (!isLLMEnabled()) {
    return NextResponse.json({ error: "No LLM provider configured" }, { status: 503 });
  }
  const body = await req.json().catch(() => ({})) as { mode?: string; forceClaude?: boolean };
  const mode = body.mode === "baseline" ? "baseline" : "deep";
  try {
    const result = await runDiscovery({ mode, forceClaude: body.forceClaude === true });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof GeminiAuthError) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: isClaudeEnabled() });
    }
    console.error("[discover] failed:", err);
    return NextResponse.json({ error: "Discovery failed" }, { status: 500 });
  }
}
