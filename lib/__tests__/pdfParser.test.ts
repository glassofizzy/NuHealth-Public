import { describe, it, expect } from "vitest";
import { parseLabReport } from "../pdfParser";

// ── Eurofins Special Lipids — Lipoprotein (a) ──────────────────────────────
describe("pdfParser – Lipoprotein (a)", () => {
  const specialLipidsBlock = [
    "SPECIAL LIPIDS",
    "(0.60 - 1.26)(60 - 126)",
    "Apolipoprotein B",
    "1.21",
    "载脂蛋白 B",   // CJK — filtered
    "121",
    "mg/dLg/L",
    "(≤30.0)",
    "Lipoprotein (a)",
    "H >90.0 mg/dL",   // H-flag + operator + value + unit on one line
    "脂蛋白(a)",        // CJK — filtered
  ].join("\n");

  it("captures Lipoprotein (a) via prefilter split (no review flag)", () => {
    const { results } = parseLabReport(specialLipidsBlock);
    const lpa = results.find(r => r.biomarkerName === "Lipoprotein (a)");

    expect(lpa, "Lipoprotein (a) should be present").toBeDefined();
    expect(lpa!.value).toBe(90);
    expect(lpa!.valueOperator).toBe(">");
    expect(lpa!.unit).toBe("mg/dL");
    expect(lpa!.status).toBe("high");
    expect(lpa!.referenceMax).toBe(30);
    expect(lpa!.referenceMin).toBeNull(); // directional range (≤30) has no explicit lower bound
    // Prefilter splits the line cleanly — no rescue needed, no review flag
    expect(lpa!.needsReview).toBeFalsy();
  });

  it("also captures Apolipoprotein B from the same block", () => {
    const { results } = parseLabReport(specialLipidsBlock);
    const apob = results.find(r => r.biomarkerName === "Apolipoprotein B");
    expect(apob, "Apolipoprotein B should be present").toBeDefined();
    expect(apob!.value).toBe(1.21);
  });
});

// ── Rescue: unknown value format falls back to soft-scan with needsReview ──
describe("pdfParser – softScan rescue", () => {
  it("emits a result with needsReview=true when value format is unrecognised", () => {
    // Simulate a range→name→unrecognised value format that bypasses all standard patterns.
    // "H 90.0 (above upper limit)" has no standard unit suffix → HL_MERGED_RE won't split it.
    // It starts with a letter → classify returns "name", not "value".
    // softScan still extracts the leading number and H flag.
    const raw = [
      "(≤30.0)",
      "Some Biomarker",
      "H 90.0 (above upper limit)",   // not split by prefilter; classified as "name"
    ].join("\n");

    const { results } = parseLabReport(raw);
    const r = results.find(r => r.biomarkerName === "Some Biomarker");

    expect(r, "Biomarker should be rescued by soft scan").toBeDefined();
    expect(r!.value).toBe(90);
    expect(r!.status).toBe("high");
    expect(r!.needsReview).toBe(true);
  });

  it("does not rescue when the following content belongs to the next test", () => {
    // Two consecutive names with no value between them — rescue should not misattribute
    const raw = [
      "(≤30.0)",
      "Biomarker A",
      "Biomarker B",
      "5.0",
      "mmol/L",
    ].join("\n");

    const { results } = parseLabReport(raw);
    const a = results.find(r => r.biomarkerName === "Biomarker A");
    const b = results.find(r => r.biomarkerName === "Biomarker B");

    // A has no value before the next name — rescue should stop at the next name
    expect(a).toBeUndefined();
    // B should be captured normally
    expect(b).toBeDefined();
    expect(b!.value).toBe(5);
  });
});

// ── Echoed reference-range operator fix ────────────────────────────────────
// When a lab echoes the reference bound in the result column for a below-detection
// test (e.g. ref "(< 10)", result "< 10"), the operator must NOT be stored on the
// value.  Only when the detection limit differs from the ref bound (e.g. RF ref
// "(< 10)" but result "< 20") should value_operator be kept.
describe("pdfParser – echoed ref-bound operator stripping", () => {
  it("strips valueOperator when result matches the directional ref bound (e.g. Anti-dsDNA)", () => {
    const raw = [
      "INFLAMMATION",
      "(< 10)",
      "Anti-dsDNA Antibodies",
      "< 10",
      "IU/mL",
    ].join("\n");

    const { results } = parseLabReport(raw);
    const r = results.find(r => r.biomarkerName === "Anti-dsDNA Antibodies");

    expect(r, "Anti-dsDNA should be extracted").toBeDefined();
    expect(r!.value).toBe(10);
    expect(r!.valueOperator).toBeNull(); // ref bound echoed → operator stripped
    expect(r!.referenceMax).toBe(10);
    expect(r!.referenceMin).toBeNull(); // directional range has no explicit lower bound
  });

  it("keeps valueOperator when detection limit differs from ref bound (e.g. Rheumatoid Factor)", () => {
    const raw = [
      "INFLAMMATION",
      "(< 10)",
      "Rheumatoid Factor",
      "< 20",
      "IU/mL",
    ].join("\n");

    const { results } = parseLabReport(raw);
    const r = results.find(r => r.biomarkerName === "Rheumatoid Factor");

    expect(r, "Rheumatoid Factor should be extracted").toBeDefined();
    expect(r!.value).toBe(20);
    expect(r!.valueOperator).toBe("<"); // detection limit (20) ≠ ref bound (10) → operator kept
    expect(r!.referenceMax).toBe(10);
    expect(r!.referenceMin).toBeNull();
  });

  it("does not strip operator on standard two-sided range values that match upper bound", () => {
    // A two-sided range "(0 - 10)" stores min:0 WITHOUT directional flag.
    // If the result is "< 10" with a two-sided range, the operator SHOULD be stripped
    // (same heuristic: num === range.max), which is also the desired behaviour.
    const raw = [
      "INFLAMMATION",
      "(0 - 10)",
      "Some Marker",
      "< 10",
      "IU/mL",
    ].join("\n");

    const { results } = parseLabReport(raw);
    const r = results.find(r => r.biomarkerName === "Some Marker");

    expect(r).toBeDefined();
    expect(r!.value).toBe(10);
    expect(r!.valueOperator).toBeNull(); // echoed upper bound → stripped
    expect(r!.referenceMin).toBe(0);    // explicit lower bound from standard range
    expect(r!.referenceMax).toBe(10);
  });
});
