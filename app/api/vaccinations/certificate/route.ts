import { NextRequest, NextResponse } from "next/server";
import path from "path";
import { scrubAndStore } from "@/lib/privacy";

export async function POST(req: NextRequest) {
  const contentType = req.headers.get("content-type") ?? "";
  let buf: Buffer;
  let originalName = "certificate";

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });
    buf = Buffer.from(await file.arrayBuffer());
    originalName = file.name;
  } else {
    // Raw binary or base64 body
    buf = Buffer.from(await req.arrayBuffer());
    originalName = req.headers.get("x-filename") ?? "certificate";
  }

  // scrubAndStore strips EXIF, transcodes HEIC/HEIF→PNG, and stores scrubbed bytes (no OCR).
  const { filePath, hash } = await scrubAndStore(buf, originalName);

  return NextResponse.json({ fileHash: hash, filePath: `data/uploads/${path.basename(filePath)}` });
}
