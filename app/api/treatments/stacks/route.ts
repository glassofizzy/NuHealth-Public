import { NextRequest, NextResponse } from "next/server";
import { getStacks, createStack } from "@/lib/treatmentDb";
import { STACK_TYPES, type StackType } from "@/lib/treatmentTypes";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ stacks: getStacks() });
}

export async function POST(req: NextRequest) {
  const body = await req.json() as Record<string, unknown>;
  const label = (body.label as string | undefined)?.trim();
  if (!label) {
    return NextResponse.json({ error: "label is required" }, { status: 400 });
  }
  const type = STACK_TYPES.includes(body.type as StackType) ? (body.type as StackType) : "stack";
  const id = createStack({ label, type, notes: (body.notes as string | null) ?? null });
  return NextResponse.json({ id });
}
