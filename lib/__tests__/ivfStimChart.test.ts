import { describe, it, expect } from "vitest";
import {
  buildChartSeries,
  buildAllSeries,
  clusterFollicles,
  maturityBucket,
  getPalette,
  generatePalette,
  colorForSize,
  FOLLICLE_PALETTES,
} from "../ivfChartUtils";
import type { StimDayRow } from "../db";

// ── Shared fixtures ────────────────────────────────────────────────────────────

function makeDay(overrides: Partial<StimDayRow>): StimDayRow {
  return {
    id: null,
    date: "2026-05-15",
    cycle_day: 1,
    day_type: "monitoring",
    medications: [],
    follicles: [],
    endo_thickness: null,
    trigger_data: null,
    clinical_notes: [],
    source: "none",
    labs: {},
    ...overrides,
  } as StimDayRow;
}

const DAY_1 = makeDay({ id: "d1", date: "2026-05-15", cycle_day: 1, source: "manual", follicles: [6, 6, 6, 7, 7] });
const DAY_5 = makeDay({ id: "d5", date: "2026-05-19", cycle_day: 5, source: "manual", follicles: [13, 12, 12, 12, 11, 11, 10, 10] });
const DAY_8 = makeDay({
  id: "d8", date: "2026-05-22", cycle_day: 8, source: "manual",
  follicles: [21, 17, 17, 16, 16, 15, 15, 12],
  trigger_data: {
    time: "22:00",
    meds: [{ name: "Ovidrel", dose: 250, unit: "mcg" }],
    isDual: false,
    retrievalDatetime: "2026-05-24T08:00:00",
  },
});

const ALPHA_DAYS = [DAY_1, DAY_5, DAY_8];

// ── buildChartSeries ──────────────────────────────────────────────────────────

describe("buildChartSeries", () => {
  it("T-CHART-1: correct visit count for days with follicle data", () => {
    const series = buildChartSeries(ALPHA_DAYS, { label: "Cycle 1", paletteIndex: 0 });
    // All 3 ALPHA_DAYS have follicles and source='manual'
    expect(series.visits).toHaveLength(3);
  });

  it("T-CHART-2: visit cycle days match stim day cycle_day values", () => {
    const series = buildChartSeries(ALPHA_DAYS, { label: "Cycle 1", paletteIndex: 0 });
    expect(series.visits.map(v => v.cycleDay)).toEqual([1, 5, 8]);
  });

  it("T-CHART-3: trigger day is correctly detected via trigger_data", () => {
    const series = buildChartSeries(ALPHA_DAYS, { label: "Cycle 1", paletteIndex: 0 });
    expect(series.triggerDay).toBe(8);
  });

  it("trigger visit has isTrigger=true", () => {
    const series = buildChartSeries(ALPHA_DAYS, { label: "Cycle 1", paletteIndex: 0 });
    const triggerVisit = series.visits.find(v => v.cycleDay === 8);
    expect(triggerVisit?.isTrigger).toBe(true);
  });

  it("non-trigger visits have isTrigger=false", () => {
    const series = buildChartSeries(ALPHA_DAYS, { label: "Cycle 1", paletteIndex: 0 });
    const d1 = series.visits.find(v => v.cycleDay === 1);
    expect(d1?.isTrigger).toBe(false);
  });

  it("source='none' days are excluded from visits", () => {
    const withSynthetic = [
      ...ALPHA_DAYS,
      makeDay({ date: "2026-05-16", cycle_day: 2, source: "none", follicles: [7, 7] }),
    ];
    const series = buildChartSeries(withSynthetic, { label: "Cycle 1", paletteIndex: 0 });
    expect(series.visits).toHaveLength(3);
  });

  it("days with empty follicles are excluded from visits even if source=manual", () => {
    const dayNoFollicles = makeDay({ id: "d9", date: "2026-05-23", cycle_day: 9, source: "manual", follicles: [] });
    const series = buildChartSeries([...ALPHA_DAYS, dayNoFollicles], { label: "Cycle 1", paletteIndex: 0 });
    expect(series.visits).toHaveLength(3);
  });

  it("returns empty visits when no days have follicle data", () => {
    const noFollicleDays = [makeDay({ source: "manual", follicles: [] })];
    const series = buildChartSeries(noFollicleDays, { label: "Empty", paletteIndex: 0 });
    expect(series.visits).toHaveLength(0);
    expect(series.triggerDay).toBeNull();
  });

  it("T-CHART-SUS: suspicious follicle sizes generate warnings", () => {
    const dayWithHuge = makeDay({
      id: "d-huge", date: "2026-05-15", cycle_day: 1, source: "manual",
      follicles: [40], // > 35mm threshold
    });
    const series = buildChartSeries([dayWithHuge], { label: "Test", paletteIndex: 0 });
    expect(series.warnings.length).toBeGreaterThan(0);
    expect(series.warnings[0].size).toBe(40);
  });
});

// ── buildAllSeries ────────────────────────────────────────────────────────────

describe("buildAllSeries", () => {
  it("T-CHART-4: assigns paletteIndex = input array index", () => {
    const allSeries = buildAllSeries([
      { days: ALPHA_DAYS, label: "Cycle 1" },
      { days: [DAY_5, DAY_8], label: "Cycle 2" },
      { days: [DAY_8], label: "Cycle 3" },
    ]);
    expect(allSeries[0].paletteIndex).toBe(0);
    expect(allSeries[1].paletteIndex).toBe(1);
    expect(allSeries[2].paletteIndex).toBe(2);
  });

  it("single-element input uses paletteIndex=0", () => {
    const allSeries = buildAllSeries([{ days: ALPHA_DAYS, label: "Only Cycle" }]);
    expect(allSeries[0].paletteIndex).toBe(0);
    expect(allSeries[0].label).toBe("Only Cycle");
  });
});

// ── clusterFollicles ──────────────────────────────────────────────────────────

describe("clusterFollicles", () => {
  it("T-CHART-5: groups identical sizes and counts correctly", () => {
    const clusters = clusterFollicles([12, 12, 12, 15, 15], 5);
    const c15 = clusters.find(c => c.size === 15);
    const c12 = clusters.find(c => c.size === 12);
    expect(c15?.count).toBe(2);
    expect(c12?.count).toBe(3);
  });

  it("sorts descending by size", () => {
    const clusters = clusterFollicles([10, 15, 12], 5);
    expect(clusters[0].size).toBe(15);
    expect(clusters[1].size).toBe(12);
    expect(clusters[2].size).toBe(10);
  });

  it("attaches the cycleDay to each cluster entry", () => {
    const clusters = clusterFollicles([12, 12], 7);
    expect(clusters[0].cycleDay).toBe(7);
  });

  it("single follicle returns count=1", () => {
    const clusters = clusterFollicles([18], 8);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].count).toBe(1);
    expect(clusters[0].size).toBe(18);
  });

  it("empty array returns empty clusters", () => {
    expect(clusterFollicles([], 1)).toEqual([]);
  });
});

// ── maturityBucket ────────────────────────────────────────────────────────────

describe("maturityBucket", () => {
  it("T-CHART-6: boundary — 9 is small", () => expect(maturityBucket(9)).toBe("small"));
  it("T-CHART-6: boundary — 10 is growing", () => expect(maturityBucket(10)).toBe("growing"));
  it("T-CHART-6: boundary — 13 is growing", () => expect(maturityBucket(13)).toBe("growing"));
  it("T-CHART-6: boundary — 14 is approaching", () => expect(maturityBucket(14)).toBe("approaching"));
  it("T-CHART-6: boundary — 17 is approaching", () => expect(maturityBucket(17)).toBe("approaching"));
  it("T-CHART-6: boundary — 18 is mature", () => expect(maturityBucket(18)).toBe("mature"));
  it("very large follicle is mature", () => expect(maturityBucket(25)).toBe("mature"));
  it("very small follicle is small", () => expect(maturityBucket(3)).toBe("small"));
});

// ── Palette system ────────────────────────────────────────────────────────────

describe("getPalette", () => {
  it("returns hand-tuned palette for index 0", () => {
    expect(getPalette(0)).toBe(FOLLICLE_PALETTES[0]);
  });

  it("returns hand-tuned palette for index 5", () => {
    expect(getPalette(5)).toBe(FOLLICLE_PALETTES[5]);
  });

  it("generates oklch palette for index 6", () => {
    const palette = getPalette(6);
    expect(palette.mature).toMatch(/oklch/);
  });

  it("generated palettes have different hues for index 6 vs 7", () => {
    const p6 = generatePalette(6);
    const p7 = generatePalette(7);
    expect(p6.mature).not.toBe(p7.mature);
  });
});

describe("colorForSize", () => {
  it("returns the mature color for a 20mm follicle", () => {
    const color = colorForSize(20, 0);
    expect(color).toBe(FOLLICLE_PALETTES[0].mature);
  });

  it("returns the small color for a 7mm follicle", () => {
    const color = colorForSize(7, 0);
    expect(color).toBe(FOLLICLE_PALETTES[0].small);
  });

  it("returns the growing color for a 12mm follicle", () => {
    const color = colorForSize(12, 1);
    expect(color).toBe(FOLLICLE_PALETTES[1].growing);
  });
});
