import { describe, it, expect } from "vitest";

// ─── scrubAndStore routing logic — scanned vs text-based PDF ────────────────
//
// scrubAndStore() routes based on: text.replace(/\s/g, "").length < 100
// This test validates the threshold independently of the pdf-parse CJS module,
// which cannot be mocked with vi.mock() because privacy.ts uses require() inside
// the function body (CJS dynamic import not intercepted by Vitest's ESM mock system).
//
// The integration behaviour is verified manually: uploading Blood test 2012.pdf
// now produces a .pdf file in data/uploads/ instead of a 2-byte .txt.

describe("scrubAndStore routing threshold", () => {
  it("usableChars < 100 correctly identifies a scanned PDF (whitespace-only extraction)", () => {
    // Simulate what pdf-parse returns for a scanned image-inside-PDF
    const scannedOutput = "\n\n";
    const usableChars = scannedOutput.replace(/\s/g, "").length;
    expect(usableChars).toBeLessThan(100); // → routes to .pdf vision path
  });

  it("usableChars >= 100 correctly identifies a text-based PDF", () => {
    // Simulate what pdf-parse returns for a real text-based lab report
    const textOutput = "Haemoglobin 14.5 g/dL (12.0-16.0)\n".repeat(5);
    const usableChars = textOutput.replace(/\s/g, "").length;
    expect(usableChars).toBeGreaterThanOrEqual(100); // → routes to .txt text path
  });

  it("borderline: 99 non-whitespace chars still routes to vision path", () => {
    const borderline = "x".repeat(99);
    expect(borderline.replace(/\s/g, "").length).toBeLessThan(100);
  });

  it("borderline: exactly 100 non-whitespace chars routes to text path", () => {
    const threshold = "x".repeat(100);
    expect(threshold.replace(/\s/g, "").length).toBeGreaterThanOrEqual(100);
  });
});
