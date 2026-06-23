import { describe, it, expect } from "vitest";
import { parseDirectionalRange } from "../parseRefText";

describe("parseDirectionalRange", () => {
  it('parses "<20" → max exclusive', () =>
    expect(parseDirectionalRange("<20")).toEqual({ bound: 20, side: "max", inclusive: false }));

  it('parses "≤29" → max inclusive', () =>
    expect(parseDirectionalRange("≤29")).toEqual({ bound: 29, side: "max", inclusive: true }));

  it('parses ">40" → min exclusive', () =>
    expect(parseDirectionalRange(">40")).toEqual({ bound: 40, side: "min", inclusive: false }));

  it('parses "≥30" → min inclusive', () =>
    expect(parseDirectionalRange("≥30")).toEqual({ bound: 30, side: "min", inclusive: true }));

  it('handles whitespace: "< 20.5"', () =>
    expect(parseDirectionalRange("< 20.5")).toEqual({ bound: 20.5, side: "max", inclusive: false }));

  it('handles decimals: "≤1.15"', () =>
    expect(parseDirectionalRange("≤1.15")).toEqual({ bound: 1.15, side: "max", inclusive: true }));

  it('returns null for two-sided range "3.5 - 5.5"', () =>
    expect(parseDirectionalRange("3.5 - 5.5")).toBeNull());

  it('returns null for plain number "20"', () =>
    expect(parseDirectionalRange("20")).toBeNull());

  it('returns null for empty string', () =>
    expect(parseDirectionalRange("")).toBeNull());
});
