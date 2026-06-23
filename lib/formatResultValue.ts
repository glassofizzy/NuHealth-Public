/** Caps a numeric biomarker value at 2 decimal places; integers and 1-decimal values are unchanged. */
export function formatBioValue(value: number | string): string {
  const n = typeof value === "string" ? parseFloat(value) : value;
  if (!isFinite(n)) return String(value);
  return String(parseFloat(n.toFixed(2)));
}

/**
 * Returns a human-readable string for a test result value.
 *
 * Priority:
 *  1. qualitativeResult (non-numeric) → return as-is (e.g. "Negative", "Trace", "Clear")
 *  2. valueOperator prefix → prepend to numeric value (e.g. "<3 cells/µL")
 *  3. Normal numeric value with unit (e.g. "5.2 mmol/L")
 *
 * Examples:
 *   formatResultValue(3, "<", "cells/µL", null)     → "<3 cells/µL"
 *   formatResultValue(0, null, "", "Negative")       → "Negative"
 *   formatResultValue(5.2, null, "mmol/L", null)     → "5.2 mmol/L"
 *   formatResultValue(3649.6, null, "pmol/L", null)  → "3649.6 pmol/L"
 */
export function formatResultValue(
  value: number,
  operator: string | null | undefined,
  unit: string | null | undefined,
  qualitativeResult: string | null | undefined
): string {
  if (qualitativeResult) return qualitativeResult;
  const prefix = operator ?? "";
  const suffix = unit ? ` ${unit}` : "";
  return `${prefix}${formatBioValue(value)}${suffix}`.trim();
}
