import { describe, it, expect } from "vitest";
import { scrubTextForCloud } from "../piiScrubber";

const EUROFINS_SAMPLE = `EUROFINS
Patient Name: Jane Doe
NRIC/FIN: S1234567A
DOB: 01/01/1988
Date Received: 2026-04-10

Haemoglobin      14.5   g/dL    (12.0 - 16.0)
Ferritin         45.0   μg/L    (13.0 - 150.0)
TSH              2.1    mIU/L   (0.27 - 4.2)

Medical Director
Dr. John Smith
MBBS, MRCPUK`;

describe("scrubTextForCloud", () => {
  it("removes patient name line", () => {
    const result = scrubTextForCloud(EUROFINS_SAMPLE);
    expect(result).not.toContain("Jane Doe");
  });

  it("removes NRIC", () => {
    const result = scrubTextForCloud(EUROFINS_SAMPLE);
    expect(result).not.toContain("S1234567A");
  });

  it("removes DD/MM/YYYY date of birth", () => {
    const result = scrubTextForCloud(EUROFINS_SAMPLE);
    expect(result).not.toContain("01/01/1988");
  });

  it("preserves biomarker result lines", () => {
    const result = scrubTextForCloud(EUROFINS_SAMPLE);
    expect(result).toContain("Haemoglobin");
    expect(result).toContain("14.5");
    expect(result).toContain("Ferritin");
    expect(result).toContain("TSH");
  });

  it("redacts email addresses", () => {
    const withEmail = `Haemoglobin 14.5 g/dL\nContact: jane@clinic.com`;
    const result = scrubTextForCloud(withEmail);
    expect(result).not.toContain("jane@clinic.com");
    expect(result).toContain("[EMAIL]");
  });

  it("redacts phone numbers", () => {
    const withPhone = `Haemoglobin 14.5 g/dL\nTel: +65 9123 4567`;
    const result = scrubTextForCloud(withPhone);
    expect(result).not.toContain("9123 4567");
  });

  it("preserves plain text with no PII", () => {
    const clean = `Haemoglobin 14.5 g/dL (12.0-16.0)\nFerritin 45.0 μg/L`;
    const result = scrubTextForCloud(clean);
    expect(result).toContain("Haemoglobin");
    expect(result).toContain("Ferritin");
  });
});
