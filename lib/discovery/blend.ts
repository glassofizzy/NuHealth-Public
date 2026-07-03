import "server-only";
import { getVisibleExploratory } from "../discoveryDb";
import type { InsightOutput } from "../insights";
import type { ExploratoryInsight } from "./types";

/**
 * Read-time blend of the Tier-2 exploratory set into an insight payload. Discoveries
 * arrive on treatment/symptom changes AFTER insights are generated, so we blend at
 * read (not generation) to keep them fresh. Each item routes to its theme's unified
 * card (`exploratory[]`); themeless / unmatched items fall to the top-level
 * `exploratoryInsights[]` "Worth exploring" band. Never sets a severity — Tier-2
 * items render only via <ExploratoryElement> (Hard Invariant, structurally enforced).
 */
export function blendExploratory(output: InsightOutput): InsightOutput {
  const items = getVisibleExploratory();
  if (items.length === 0) return output;

  const byTheme = new Map<string, ExploratoryInsight[]>();
  const band: ExploratoryInsight[] = [];
  for (const it of items) {
    if (it.themeKey) {
      const list = byTheme.get(it.themeKey) ?? [];
      list.push(it);
      byTheme.set(it.themeKey, list);
    } else {
      band.push(it);
    }
  }

  const matched = new Set(output.unifiedInsights.map(u => u.themeKey));
  const unifiedInsights = output.unifiedInsights.map(u => {
    const ex = byTheme.get(u.themeKey);
    return ex && ex.length > 0 ? { ...u, exploratory: ex } : u;
  });
  // Themed items with no matching card also surface in the band.
  for (const [theme, list] of byTheme) if (!matched.has(theme)) band.push(...list);

  return { ...output, unifiedInsights, exploratoryInsights: band };
}
