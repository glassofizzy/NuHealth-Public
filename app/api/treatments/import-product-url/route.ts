import { NextRequest, NextResponse } from "next/server";
import { importFromProductUrl } from "@/lib/supplementProductImport";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { url, imageUrl } = await req.json() as { url?: string; imageUrl?: string };
    if (!url?.trim()) return NextResponse.json({ error: "url is required" }, { status: 400 });
    const result = await importFromProductUrl(url.trim(), imageUrl?.trim() ? { imageUrl: imageUrl.trim() } : undefined);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 422 });
    return NextResponse.json({ data: result.data, source: result.source, needsVerify: result.needsVerify });
  } catch (err) {
    console.error("[POST /api/treatments/import-product-url]", err);
    return NextResponse.json({ error: "Import failed" }, { status: 500 });
  }
}
