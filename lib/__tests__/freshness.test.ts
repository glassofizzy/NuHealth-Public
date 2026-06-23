import { describe, it, expect } from "vitest";
import {
  computeFreshness, computeTemporalCompatibility,
  DEFAULT_FRESHNESS_WINDOWS, resolveWindows, isVolatilityClass,
  type TemporalSnapshot,
} from "../freshness";

const TODAY = "2026-06-01";

describe("computeFreshness", () => {
  it("stable_genetic markers are always timeless regardless of asOfDate", () => {
    expect(computeFreshness("stable_genetic", "2010-01-01", TODAY)).toBe("timeless");
    expect(computeFreshness("stable_genetic", TODAY, TODAY)).toBe("timeless");
  });

  it("nutrient markers: current ≤12mo, recent ≤24mo, stale ≤48mo, historical beyond", () => {
    expect(computeFreshness("nutrient", "2026-05-01", TODAY)).toBe("current");       // 31d
    expect(computeFreshness("nutrient", "2025-08-01", TODAY)).toBe("current");       // ~304d
    expect(computeFreshness("nutrient", "2024-11-01", TODAY)).toBe("recent");        // ~577d (>365, ≤730)
    expect(computeFreshness("nutrient", "2023-06-01", TODAY)).toBe("stale");         // ~1096d (>730, ≤1460)
    expect(computeFreshness("nutrient", "2021-01-01", TODAY)).toBe("historical");    // ~1977d
  });

  it("reproductive_hormone: 6mo current baseline, 12mo recent", () => {
    expect(computeFreshness("reproductive_hormone", "2026-02-01", TODAY)).toBe("current");  // ~120d
    expect(computeFreshness("reproductive_hormone", "2025-09-01", TODAY)).toBe("recent");   // ~273d (>180, ≤365)
    expect(computeFreshness("reproductive_hormone", "2025-01-01", TODAY)).toBe("stale");    // ~516d (>365, ≤730)
  });

  it("inflammation has the tightest window: 8w current, 12w recent", () => {
    expect(computeFreshness("inflammation", "2026-05-01", TODAY)).toBe("current");  // 31d
    expect(computeFreshness("inflammation", "2026-04-01", TODAY)).toBe("recent");   // 61d (>56, ≤90)
    expect(computeFreshness("inflammation", "2026-02-01", TODAY)).toBe("stale");    // 120d (>90, ≤180)
  });

  it("urine is even tighter: 4w current, 8w recent", () => {
    expect(computeFreshness("urine", "2026-05-20", TODAY)).toBe("current");   // 12d
    expect(computeFreshness("urine", "2026-04-25", TODAY)).toBe("recent");    // 37d (>28, ≤60)
    expect(computeFreshness("urine", "2026-03-01", TODAY)).toBe("stale");     // 92d (>60, ≤120)
  });

  it("null class falls back to nutrient (conservative)", () => {
    expect(computeFreshness(null, "2024-11-01", TODAY)).toBe("recent");
  });
});

describe("computeTemporalCompatibility", () => {
  function snap(id: string, cls: TemporalSnapshot["volatilityClass"], asOfDate: string): TemporalSnapshot {
    return { biomarkerId: id, volatilityClass: cls, asOfDate, freshness: computeFreshness(cls, asOfDate, TODAY) };
  }

  it("identical dates → same_snapshot", () => {
    const ctx = computeTemporalCompatibility([
      snap("vd", "nutrient", "2026-05-01"),
      snap("fer", "nutrient", "2026-05-01"),
      snap("crp", "inflammation", "2026-05-01"),
    ]);
    expect(ctx.compatibility).toBe("same_snapshot");
    expect(ctx.spanDays).toBe(0);
  });

  it("tight span with all current markers → compatible_window", () => {
    const ctx = computeTemporalCompatibility([
      snap("vd", "nutrient", "2026-05-15"),
      snap("fer", "nutrient", "2026-05-20"),
    ]);
    expect(ctx.compatibility).toBe("compatible_window");
  });

  it("2-year-old vitamin D + recent FSH → mixed_age", () => {
    const ctx = computeTemporalCompatibility([
      snap("vd", "nutrient", "2024-08-01"),
      snap("fsh", "reproductive_hormone", "2026-05-01"),
    ]);
    expect(ctx.compatibility).toBe("mixed_age");
    expect(ctx.oldestMarker?.id).toBe("vd");
    expect(ctx.newestMarker?.id).toBe("fsh");
  });

  it("two CRPs spanning 18 mo (both fast-moving) → incompatible", () => {
    const ctx = computeTemporalCompatibility([
      snap("crp", "inflammation", "2024-12-01"),
      snap("wbc", "inflammation", "2026-05-15"),
    ]);
    expect(ctx.compatibility).toBe("incompatible");
  });

  it("all markers stale/timeless → historical_context_only", () => {
    const ctx = computeTemporalCompatibility([
      snap("lpa", "stable_genetic", "2018-01-01"),
      snap("ldl", "lipid", "2023-01-01"),  // ~3 yr ago → stale
    ]);
    expect(ctx.compatibility).toBe("historical_context_only");
  });

  it("single snapshot → same_snapshot", () => {
    const ctx = computeTemporalCompatibility([snap("lpa", "stable_genetic", "2018-01-01")]);
    expect(ctx.compatibility).toBe("same_snapshot");
    expect(ctx.spanDays).toBe(0);
  });

  it("empty input → same_snapshot, no markers", () => {
    const ctx = computeTemporalCompatibility([]);
    expect(ctx.compatibility).toBe("same_snapshot");
    expect(ctx.oldestMarker).toBeNull();
    expect(ctx.newestMarker).toBeNull();
  });
});

describe("resolveWindows", () => {
  it("null override returns defaults", () => {
    expect(resolveWindows(null)).toBe(DEFAULT_FRESHNESS_WINDOWS);
  });

  it("partial override merges with defaults; missing classes fall back", () => {
    const merged = resolveWindows({
      nutrient: { currentMaxDays: 100, recentMaxDays: 200 },
    });
    expect(merged.nutrient).toEqual({ currentMaxDays: 100, recentMaxDays: 200 });
    expect(merged.glycemic).toEqual(DEFAULT_FRESHNESS_WINDOWS.glycemic);
  });

  it("malformed override entries are ignored", () => {
    const merged = resolveWindows({
      // @ts-expect-error invalid shape — verifies the runtime guard
      lipid: { currentMaxDays: "bogus" },
    });
    expect(merged.lipid).toEqual(DEFAULT_FRESHNESS_WINDOWS.lipid);
  });
});

describe("isVolatilityClass", () => {
  it("accepts every documented class", () => {
    for (const k of Object.keys(DEFAULT_FRESHNESS_WINDOWS)) {
      expect(isVolatilityClass(k)).toBe(true);
    }
  });

  it("rejects unknown / null / empty values", () => {
    expect(isVolatilityClass(null)).toBe(false);
    expect(isVolatilityClass(undefined)).toBe(false);
    expect(isVolatilityClass("")).toBe(false);
    expect(isVolatilityClass("bogus")).toBe(false);
  });
});
