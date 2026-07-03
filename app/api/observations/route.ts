import { NextRequest, NextResponse } from "next/server";
import { createObservationLog } from "@/lib/observationDb";
import { fireDiscovery } from "@/lib/discovery/discover";
import { OBSERVATION_KINDS, OBSERVATION_SEVERITIES } from "@/lib/observationTypes";
import type { ObservationKind, ObservationSeverity } from "@/lib/observationTypes";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const b = await req.json() as Record<string, string | null>;
  const subject_type = b.subject_type ?? "";
  const subject_id = b.subject_id ?? "";
  const kind = b.kind ?? "";
  const text = (b.text ?? "").trim();
  const severity = b.severity || null;
  const logged_at = b.logged_at || new Date().toISOString().slice(0, 10);

  if (subject_type !== "treatment_record" && subject_type !== "health_chapter") {
    return NextResponse.json({ error: "invalid subject_type" }, { status: 400 });
  }
  if (!subject_id) return NextResponse.json({ error: "subject_id required" }, { status: 400 });
  if (!(OBSERVATION_KINDS as readonly string[]).includes(kind)) {
    return NextResponse.json({ error: "invalid kind" }, { status: 400 });
  }
  if (!text) return NextResponse.json({ error: "text required" }, { status: 400 });
  if (severity && !(OBSERVATION_SEVERITIES as readonly string[]).includes(severity)) {
    return NextResponse.json({ error: "invalid severity" }, { status: 400 });
  }

  const id = createObservationLog({
    subject_type, subject_id,
    kind: kind as ObservationKind, text,
    severity: severity as ObservationSeverity | null,
    logged_at, duration: b.duration ?? null,
  });
  // Tier-2 exploratory discovery baseline on a new symptom/side-effect (Workstream G).
  if (kind === "symptom" || kind === "side_effect") fireDiscovery();
  return NextResponse.json({ id });
}
