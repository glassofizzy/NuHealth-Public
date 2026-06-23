import crypto from "crypto";
import path from "path";
import fs from "fs";
import sharp from "sharp";
import { execSync } from "child_process";
import os from "os";

const UPLOADS_DIR = path.join(process.cwd(), "data", "uploads");

export function hashBuffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export async function scrubImage(buf: Buffer): Promise<Buffer> {
  return sharp(buf)
    .rotate()                          // apply EXIF orientation then strip
    .withMetadata({ exif: {} })
    .toBuffer();
}

export async function pdfExtractText(buf: Buffer): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pdfParse = require("pdf-parse") as (buf: Buffer) => Promise<{ text: string }>;
  const data = await pdfParse(buf);
  return data.text;
}

/**
 * Run Apple Vision framework OCR on a saved image file.
 * Uses an inline Swift script — no installation required, macOS 10.15+ only.
 * Returns extracted text, or "" if on non-macOS or if extraction fails.
 */
export function imageOcr(imagePath: string): string {
  if (process.platform !== "darwin") return "";

  const script = `
import Vision
import Foundation

let url = URL(fileURLWithPath: CommandLine.arguments[1])
let handler = VNImageRequestHandler(url: url, options: [:])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = ["en-US", "zh-Hans", "zh-Hant"]
try? handler.perform([request])
let text = (request.results ?? [])
  .compactMap { $0.topCandidates(1).first?.string }
  .joined(separator: "\\n")
print(text)
`.trim();

  const swiftFile = path.join(os.tmpdir(), "tide_ocr.swift");
  try {
    // Only write the script file if it doesn't already exist (reuse across uploads)
    if (!fs.existsSync(swiftFile)) {
      fs.writeFileSync(swiftFile, script, "utf8");
    }
    const out = execSync(`swift "${swiftFile}" "${imagePath}"`, {
      timeout: 30_000,
    }).toString().trim();
    return out;
  } catch {
    return "";
  }
}

export async function scrubAndStore(
  originalBuf: Buffer,
  originalName: string
): Promise<{ filePath: string; hash: string; ext: string }> {
  const ext = path.extname(originalName).toLowerCase() || ".bin";
  const isPdf = ext === ".pdf";

  const hash = hashBuffer(originalBuf);

  if (isPdf) {
    // Always preserve PDF bytes for Gemini Vision — text extraction via pdf-parse
    // can return garbled binary content that causes LLM hallucinations.
    const pdfPath = path.join(UPLOADS_DIR, `${hash}.pdf`);
    if (!fs.existsSync(pdfPath)) {
      fs.writeFileSync(pdfPath, originalBuf);
    }
    return { filePath: pdfPath, hash, ext: ".pdf" };
  } else {
    const pngPath = path.join(UPLOADS_DIR, `${hash}.png`);
    const txtPath = path.join(UPLOADS_DIR, `${hash}.txt`);

    // Save the scrubbed image (idempotent)
    if (!fs.existsSync(pngPath)) {
      const scrubbed = await scrubImage(originalBuf);
      fs.writeFileSync(pngPath, scrubbed);
    }

    // Try native macOS OCR — if it returns usable text, store as .txt and use the
    // fast text pipeline (llama3.2) instead of the slow vision model (llama3.2-vision)
    if (!fs.existsSync(txtPath)) {
      const ocrText = imageOcr(pngPath);
      if (ocrText.length > 50) {
        fs.writeFileSync(txtPath, ocrText, "utf8");
      }
    }

    // Return .txt path if OCR succeeded; otherwise fall back to .png → Ollama vision
    if (fs.existsSync(txtPath)) {
      return { filePath: txtPath, hash, ext: ".txt" };
    }
    return { filePath: pngPath, hash, ext: ".png" };
  }
}
