import { NextRequest, NextResponse } from "next/server";
import { createLink } from "@/lib/entityLinks";
import { ENTITY_LINK_TYPES, LINK_RELATIONS } from "@/lib/entityLinkTypes";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const b = await req.json() as Record<string, string | null>;
  const source_type = b.source_type ?? "", source_id = b.source_id ?? "";
  const target_type = b.target_type ?? "", target_id = b.target_id ?? "";
  const relation = b.relation ?? "";

  if (!(ENTITY_LINK_TYPES as readonly string[]).includes(source_type) ||
      !(ENTITY_LINK_TYPES as readonly string[]).includes(target_type)) {
    return NextResponse.json({ error: "invalid entity type" }, { status: 400 });
  }
  if (!(LINK_RELATIONS as readonly string[]).includes(relation)) {
    return NextResponse.json({ error: "invalid relation" }, { status: 400 });
  }
  try {
    const id = createLink({ source_type, source_id, target_type, target_id, relation, role: b.role ?? null, note: b.note ?? null });
    return NextResponse.json({ id });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 400 });
  }
}
