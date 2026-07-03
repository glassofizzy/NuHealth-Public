import { NextRequest, NextResponse } from "next/server";
import { getChapters, createChapter } from "@/lib/healthChapterDb";
import { getEntityLinks } from "@/lib/entityLinks";
import { getObservationLogs } from "@/lib/observationDb";
import { computeEntityFlags, flagsForEntity } from "@/lib/interactionFlagsService";
import { CHAPTER_DOMAINS, type ChapterDomain, type NewChapter } from "@/lib/healthChapterTypes";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const interactionFlags = computeEntityFlags();   // Tier-1 flags for the whole user (S5)
    return NextResponse.json({ chapters: getChapters().map(c => ({ ...c, links: getEntityLinks("health_chapter", c.id, c.start_date), logs: getObservationLogs("health_chapter", c.id), flags: flagsForEntity(interactionFlags, "health_chapter", c.id) })) });
  } catch (err) {
    console.error("[GET /api/health-chapters] fatal:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json() as Record<string, unknown>;
  const domain = body.domain as ChapterDomain;
  const label = (body.label as string | undefined)?.trim();
  if (!label) return NextResponse.json({ error: "label is required" }, { status: 400 });
  if (!CHAPTER_DOMAINS.includes(domain)) return NextResponse.json({ error: "invalid domain" }, { status: 400 });

  const input: NewChapter = {
    domain, label,
    subtype:       (body.subtype as string | null) ?? null,
    status:        (body.status as NewChapter["status"]) ?? "active",
    start_date:    (body.start_date as string | null) ?? null,
    end_date:      (body.end_date as string | null) ?? null,
    severity:      (body.severity as string | null) ?? null,
    provider:      (body.provider as string | null) ?? null,
    notes:         (body.notes as string | null) ?? null,
    parent_id:     (body.parent_id as string | null) ?? null,
    allergen:      (body.allergen as string | null) ?? null,
    reaction_type: (body.reaction_type as NewChapter["reaction_type"]) ?? null,
  };
  return NextResponse.json({ id: createChapter(input) });
}
