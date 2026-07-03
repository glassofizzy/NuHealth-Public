import { NextRequest, NextResponse } from "next/server";
import {
  getExpenseItems,
  createExpenseItem,
  getIvfCycleById,
} from "@/lib/db";
import type { IvfExpenseItemInput } from "@/lib/db";

interface Params { params: Promise<{ id: string }> }

/** GET /api/ivf/cycles/[id]/expenses — returns { expenses } */
export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    const expenses = getExpenseItems(id);
    return NextResponse.json({ expenses });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** POST /api/ivf/cycles/[id]/expenses — add an expense item */
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    if (!getIvfCycleById(id)) {
      return NextResponse.json({ error: "IVF cycle not found" }, { status: 404 });
    }
    const body = (await req.json()) as IvfExpenseItemInput;
    if (!body.category || !body.name || body.total_amount == null) {
      return NextResponse.json({ error: "category, name, and total_amount are required" }, { status: 400 });
    }
    const item = createExpenseItem(id, body);
    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
