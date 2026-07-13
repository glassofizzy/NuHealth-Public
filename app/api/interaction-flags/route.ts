import { NextRequest, NextResponse } from "next/server";
import { dismissFlag, restoreFlag, getDismissedFlags } from "@/lib/dismissedFlags";

export const dynamic = "force-dynamic";

/** GET → the list of dismissed flags (audit / future settings view). */
export async function GET() {
  return NextResponse.json({ dismissed: getDismissedFlags() });
}

/**
 * POST { flagId, ruleId?, reason?, action? } — dismiss a flag as not-applicable,
 * or restore it (action: "restore"). Presentation-only; the engine is unaffected.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as { flagId?: string; ruleId?: string | null; reason?: string | null; action?: string };
    if (!body.flagId?.trim()) return NextResponse.json({ error: "flagId is required" }, { status: 400 });
    if (body.action === "restore") {
      restoreFlag(body.flagId);
      return NextResponse.json({ ok: true });
    }
    const r = dismissFlag(body.flagId, body.ruleId ?? null, body.reason ?? null);
    return NextResponse.json({ ok: r.ok });
  } catch (err) {
    console.error("[POST /api/interaction-flags]", err);
    return NextResponse.json({ error: "Failed to update flag" }, { status: 500 });
  }
}

/** DELETE ?flagId= — restore (un-dismiss) a flag. */
export async function DELETE(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const flagId = searchParams.get("flagId");
  if (!flagId) return NextResponse.json({ error: "flagId query param required" }, { status: 400 });
  const r = restoreFlag(flagId);
  return NextResponse.json({ ok: r.ok });
}
