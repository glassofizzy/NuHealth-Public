import { describe, expect, it } from "vitest";
import { getChapterDrawerCards } from "../healthChapterDrawerCards";
import type { ChapterView } from "../healthChapterTypes";

function chapter(overrides: Partial<ChapterView>): ChapterView {
  return {
    id: "hc_test",
    domain: "condition",
    subtype: null,
    parent_id: null,
    label: "TEST Chapter",
    status: "active",
    start_date: null,
    end_date: null,
    severity: null,
    provider: null,
    notes: null,
    attributes: {},
    created_at: "2026-01-01",
    allergy: null,
    episodes: [],
    links: [],
    logs: [],
    flags: [],
    ...overrides,
  };
}

describe("healthChapterDrawerCards", () => {
  it("builds condition cards with Details and Episodes folded into Overview", () => {
    const cards = getChapterDrawerCards(chapter({ episodes: [chapter({ id: "ep_1", parent_id: "hc_test" })] }), { includeRelated: false });
    expect(cards.map(c => c.id)).toEqual(["overview", "treatments", "biomarkers"]);
    expect(cards[0]).toMatchObject({ id: "overview", defaultOpen: true });
  });

  it("adds Microbiology for infections with culture data", () => {
    const cards = getChapterDrawerCards(chapter({
      domain: "infection",
      infection: {
        culture: { organism_name: "E. coli", specimen_type: "urine", growth_result: "Growth", viable_count: null, viable_count_unit: "CFU/mL", notes: null },
        sensitivities: [],
      },
    }), { includeRelated: false });
    expect(cards.map(c => c.id)).toEqual(["overview", "microbiology", "treatments", "biomarkers"]);
  });

  it("keeps related collapsed when included", () => {
    const cards = getChapterDrawerCards(chapter({ domain: "goal" }), { includeRelated: true });
    expect(cards.map(c => c.id)).toEqual(["overview", "treatments", "biomarkers", "related"]);
    expect(cards.find(c => c.id === "related")).toMatchObject({ defaultOpen: false });
  });

  it("adds allergy safety card last when flags or avoid rules exist", () => {
    const cards = getChapterDrawerCards(chapter({
      domain: "allergy",
      allergy: {
        health_chapter_id: "hc_test",
        allergen: "penicillin",
        reaction_type: "IgE",
        severity: "severe",
        confirmed: 1,
        avoid_flags: ["beta-lactam"],
        notes: null,
      },
    }), { includeRelated: false });
    expect(cards.map(c => c.id)).toEqual(["overview", "treatments", "biomarkers", "safety"]);
    expect(cards.at(-1)).toMatchObject({ id: "safety", alert: true });
  });
});
