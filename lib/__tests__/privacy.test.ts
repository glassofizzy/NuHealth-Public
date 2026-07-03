/**
 * scrubAndStore v2 — stores scrubbed original bytes and NEVER runs OCR.
 *
 * Contract: PDFs are stored verbatim as `${hash}.pdf`; images are EXIF-scrubbed and
 * transcoded to `${hash}.png`. The returned `ext` is always ".pdf" or ".png" — never
 * ".txt" — so extraction always runs on the original pixels/PDF via the vision model.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import sharp from "sharp";
import { scrubAndStore, hashBuffer } from "../privacy";

const UPLOADS_DIR = path.join(process.cwd(), "data", "uploads");

describe("scrubAndStore v2 (no OCR)", () => {
  it("stores a PDF verbatim and returns ext '.pdf' (no .txt sibling)", async () => {
    const buf = Buffer.from("%PDF-1.4\n%fake pdf bytes\n");
    const { filePath, hash, ext } = await scrubAndStore(buf, "report.pdf");

    expect(ext).toBe(".pdf");
    expect(filePath.endsWith(`${hash}.pdf`)).toBe(true);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.existsSync(path.join(UPLOADS_DIR, `${hash}.txt`))).toBe(false);
  });

  it("scrubs an image to PNG and returns ext '.png' (no .txt sibling)", async () => {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } },
    }).png().toBuffer();
    const hash = hashBuffer(png);

    const { filePath, ext } = await scrubAndStore(png, "photo.jpg");

    expect(ext).toBe(".png");
    expect(filePath.endsWith(`${hash}.png`)).toBe(true);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.existsSync(path.join(UPLOADS_DIR, `${hash}.txt`))).toBe(false);
  });
});
