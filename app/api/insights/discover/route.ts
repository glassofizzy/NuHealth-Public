import { NextResponse } from "next/server";
import { isLLMEnabled, isClaudeEnabled, GeminiAuthError } from "@/lib/aiProvider";
import { runDiscovery } from "@/lib/discovery/discover";

export const dynamic = "force-dynamic";

// Manual "deep research" pass (Workstream G, G2) — runs all lenses (incl. L5) at a
// heavier setting, then the caller re-fetches /api/insights to show the new
// "Worth exploring" items blended in.
export async function POST() {
  if (!isLLMEnabled()) {
    return NextResponse.json({ error: "No LLM provider configured" }, { status: 503 });
  }
  try {
    const result = await runDiscovery({ mode: "deep" });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof GeminiAuthError) {
      return NextResponse.json({ geminiAuthError: true, claudeAvailable: isClaudeEnabled() });
    }
    console.error("[discover] failed:", err);
    return NextResponse.json({ error: "Discovery failed" }, { status: 500 });
  }
}
