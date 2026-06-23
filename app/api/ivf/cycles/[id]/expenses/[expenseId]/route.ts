import { NextRequest, NextResponse } from "next/server";
import { updateExpenseItem, deleteExpenseItem } from "@/lib/db";
import type { IvfExpenseItemInput } from "@/lib/db";

interface Params { params: Promise<{ id: string; expenseId: string }> }

/** PUT /api/ivf/cycles/[id]/expenses/[expenseId] — update an expense item */
export async function PUT(req: NextRequest, { params }: Params) {
  const { expenseId } = await params;
  try {
    const body = (await req.json()) as Partial<IvfExpenseItemInput>;
    const item = updateExpenseItem(expenseId, body);
    if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ item });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** DELETE /api/ivf/cycles/[id]/expenses/[expenseId] — delete an expense item */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { expenseId } = await params;
  try {
    deleteExpenseItem(expenseId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
