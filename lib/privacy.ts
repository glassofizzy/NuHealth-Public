import crypto from "crypto";
import path from "path";
import fs from "fs";
import sharp from "sharp";

const UPLOADS_DIR = path.join(process.cwd(), "data", "uploads");

export function hashBuffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Normalise an uploaded image to a scrubbed PNG:
 *  - applies EXIF orientation then drops all metadata (PNG carries no EXIF)
 *  - transcodes HEIC/HEIF/JPEG → PNG so every downstream consumer sees one format
 */
export async function scrubImage(buf: Buffer): Promise<Buffer> {
  return sharp(buf)
    .rotate()   // bake in EXIF orientation, then re-encode without metadata
    .png()
    .toBuffer();
}

/**
 * Store an uploaded document as scrubbed original bytes and return its path.
 *
 * IMPORTANT — extraction always runs on the ORIGINAL pixels/PDF via the cloud vision
 * model. This function never runs OCR: OCR text is strictly worse than vision and must
 * not become the LLM's input. (Pre-cloud PII detection is handled separately by
 * lib/piiVisionScan.ts inside lib/extractDocument.ts, not here.)
 *
 *  - PDF  → stored verbatim as `${hash}.pdf` (preserve bytes for Gemini/Claude Vision).
 *  - image (jpg/png/heic/heif/…) → scrubbed + transcoded to `${hash}.png`.
 *
 * Always returns `ext` of ".pdf" or ".png" — never ".txt". Idempotent by content hash.
 */
export async function scrubAndStore(
  originalBuf: Buffer,
  originalName: string
): Promise<{ filePath: string; hash: string; ext: string }> {
  const rawExt = path.extname(originalName).toLowerCase();
  const hash = hashBuffer(originalBuf);
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });

  if (rawExt === ".pdf") {
    const pdfPath = path.join(UPLOADS_DIR, `${hash}.pdf`);
    if (!fs.existsSync(pdfPath)) {
      fs.writeFileSync(pdfPath, originalBuf);
    }
    return { filePath: pdfPath, hash, ext: ".pdf" };
  }

  // Everything else is treated as an image and normalised to a scrubbed PNG.
  const pngPath = path.join(UPLOADS_DIR, `${hash}.png`);
  if (!fs.existsSync(pngPath)) {
    const scrubbed = await scrubImage(originalBuf);
    fs.writeFileSync(pngPath, scrubbed);
  }
  return { filePath: pngPath, hash, ext: ".png" };
}
