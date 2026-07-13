import type { ChapterView } from "./healthChapterTypes";

export type ChapterDrawerCardId =
  | "overview"
  | "microbiology"
  | "treatments"
  | "biomarkers"
  | "related"
  | "safety";

export interface ChapterDrawerCardModel {
  id: ChapterDrawerCardId;
  title: string;
  defaultOpen: boolean;
  alert?: boolean;
}

export function hasChapterSafety(c: Pick<ChapterView, "domain" | "flags" | "allergy">): boolean {
  if (c.domain !== "allergy") return false;
  return (c.flags?.length ?? 0) > 0 || (c.allergy?.avoid_flags?.length ?? 0) > 0;
}

export function chapterHasRelatedLinks(c: Pick<ChapterView, "links">): boolean {
  return (c.links ?? []).some(l => l.other_type === "health_chapter" && l.relation === "related");
}

export function getChapterDrawerCards(c: ChapterView, opts: { includeRelated?: boolean } = {}): ChapterDrawerCardModel[] {
  const cards: ChapterDrawerCardModel[] = [
    { id: "overview", title: "Overview", defaultOpen: true },
  ];

  if (c.domain === "infection" && c.infection?.culture) {
    cards.push({ id: "microbiology", title: "Microbiology", defaultOpen: true });
  }

  const treatmentCount = (c.links ?? []).filter(l => l.other_type === "treatment_record" && l.relation === "treats").length;
  cards.push({ id: "treatments", title: treatmentCount > 0 ? `Treatments · ${treatmentCount}` : "Treatments", defaultOpen: treatmentCount > 0 });

  const biomarkerCount = (c.links ?? []).filter(l => l.other_type === "biomarker" && l.relation === "monitors").length;
  cards.push({ id: "biomarkers", title: biomarkerCount > 0 ? `Monitored biomarkers · ${biomarkerCount}` : "Monitored biomarkers", defaultOpen: true });

  if (opts.includeRelated ?? chapterHasRelatedLinks(c)) {
    const count = (c.links ?? []).filter(l => l.other_type === "health_chapter" && l.relation === "related").length;
    cards.push({ id: "related", title: count > 0 ? `Related chapters · ${count}` : "Related chapters", defaultOpen: false });
  }

  if (hasChapterSafety(c)) {
    cards.push({ id: "safety", title: "Prescribing safety rule", defaultOpen: true, alert: true });
  }

  return cards;
}
