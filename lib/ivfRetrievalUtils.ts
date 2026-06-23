/**
 * ivfRetrievalUtils.ts — Pure validation + display-state functions for the
 * egg retrieval outcome card.
 *
 * All functions are deterministic and free of side effects for easy unit testing.
 */

import type { RetrievalOutcome, RetrievalOutcomeInput, BlastocystEntry } from "./db";

// ── Validation ────────────────────────────────────────────────────────────────

export interface ValidationWarning {
  field: string;
  message: string;
}

export interface RetrievalValidationResult {
  warnings: ValidationWarning[];
}

/**
 * Validates logical consistency of a retrieval outcome.
 * Returns a list of non-blocking warnings (user may save anyway).
 *
 * Rules:
 *  - mature > retrieved  → warning
 *  - fertilized > mature → warning
 *  - total blastocysts > fertilized → warning
 *  - null values skip the check (can't compare unknown)
 *  - cancelled status suppresses all warnings
 */
export function validateRetrievalOutcome(
  outcome: Partial<RetrievalOutcomeInput>,
): RetrievalValidationResult {
  if (outcome.status === "cancelled") {
    return { warnings: [] };
  }

  const warnings: ValidationWarning[] = [];
  const { eggs_retrieved, eggs_mature, eggs_fertilized, blastocysts } = outcome;

  if (eggs_mature != null && eggs_retrieved != null && eggs_mature > eggs_retrieved) {
    warnings.push({
      field: "eggs_mature",
      message: "Mature eggs cannot exceed eggs retrieved",
    });
  }

  if (eggs_fertilized != null && eggs_mature != null && eggs_fertilized > eggs_mature) {
    warnings.push({
      field: "eggs_fertilized",
      message: "Fertilized eggs cannot exceed mature eggs",
    });
  }

  if (blastocysts && blastocysts.length > 0 && eggs_fertilized != null) {
    const totalBlasts = blastocysts.reduce((sum, e) => sum + e.count, 0);
    if (totalBlasts > eggs_fertilized) {
      warnings.push({
        field: "blastocysts",
        message: "Total blastocysts cannot exceed fertilized eggs",
      });
    }
  }

  return { warnings };
}

// ── Display state ─────────────────────────────────────────────────────────────

export interface RetrievalDisplayState {
  state: "completed" | "cancelled";
  eggsRetrieved: number | null;
  eggsMature: number | null;
  eggsFertilized: number | null;
  showBlastocysts: boolean;
  blastocystsByDay: Record<number, BlastocystEntry[]>;
  totalBlastocysts: number;
  showNextSteps: boolean;
  warnings: ValidationWarning[];
}

/**
 * Derives all display state for the EggRetrievalSummary card
 * from a fully resolved RetrievalOutcome.
 */
export function getRetrievalDisplayState(outcome: RetrievalOutcome): RetrievalDisplayState {
  const blastocystsByDay: Record<number, BlastocystEntry[]> = {};
  let totalBlastocysts = 0;

  for (const entry of outcome.blastocysts) {
    if (!blastocystsByDay[entry.day]) {
      blastocystsByDay[entry.day] = [];
    }
    blastocystsByDay[entry.day].push(entry);
    totalBlastocysts += entry.count;
  }

  // Sort each day's entries by grade descending (alphabetical — "6AA" > "5BB")
  for (const day of Object.keys(blastocystsByDay)) {
    blastocystsByDay[Number(day)].sort((a, b) => b.grade.localeCompare(a.grade));
  }

  const validationResult = validateRetrievalOutcome(outcome);

  return {
    state: outcome.status,
    eggsRetrieved: outcome.eggs_retrieved,
    eggsMature: outcome.eggs_mature,
    eggsFertilized: outcome.eggs_fertilized,
    showBlastocysts: outcome.blastocysts.length > 0,
    blastocystsByDay,
    totalBlastocysts,
    showNextSteps: outcome.discussion_points.length > 0,
    warnings: validationResult.warnings,
  };
}

// ── Formatting ────────────────────────────────────────────────────────────────

/**
 * Formats a blastocyst entry as a human-readable label.
 * count=1 → "6AA"
 * count>1 → "4× 5AA"
 */
export function formatBlastocystLabel(entry: BlastocystEntry): string {
  if (entry.count === 1) return entry.grade;
  return `${entry.count}× ${entry.grade}`;
}
