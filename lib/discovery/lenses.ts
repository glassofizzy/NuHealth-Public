// Workstream G — the coverage lenses. One shared RESEARCH_PROMPT; only the per-lens
// `focus` (below) varies, injected into the research call's user message. Structural
// constants (not tunable copy — the clinical voice lives in the CMS-editable prompt).
// `discover.ts` fires one grounded callLLM per lens IN PARALLEL (Promise.allSettled).

import type { DiscoveryLens } from "./types";

export const DISCOVERY_LENSES: DiscoveryLens[] = [
  {
    id: "L1",
    baseline: true,
    focus:
      "TREATMENT → BIOMARKER outcome links. For each active treatment, web-search the labs/biomarkers " +
      "it is known to affect or that guidelines monitor, then cross-reference the snapshot. Propose an " +
      "outcome link for any affected marker the patient has tested (linked or NOT — the manual links are " +
      "incomplete). For a known-effect marker the patient has not tested, propose a \"worth monitoring\" " +
      "item with endpoint id \"untested:<slug>\". relation ∈ may_improve | may_worsen | monitors.",
  },
  {
    id: "L2",
    baseline: true,
    focus:
      "SYMPTOM ↔ biomarker ↔ condition. For each active symptom, web-search the biomarkers/conditions it " +
      "commonly reflects and check whether the patient's markers or chapters corroborate it. Tie a symptom " +
      "to a marker and/or a health chapter. relation ∈ related | caused_by | may_worsen.",
  },
  {
    id: "L3",
    baseline: true,
    focus:
      "CROSS-BIOMARKER / cross-system relationships the deterministic detectors MISS. Meaningful " +
      "physiology-grounded relationships between markers across different systems (e.g. inflammation ↔ " +
      "metabolic, iron ↔ thyroid) — not the single-pattern reads the detectors already produce. " +
      "relation ∈ related | may_worsen | may_improve.",
  },
  {
    id: "L4",
    baseline: true,
    focus:
      "SAFETY. Candidate interactions/contraindications among active treatments (treatment↔treatment DDI), " +
      "treatment↔condition, treatment↔allergy. Only well-established, clinically recognised safety " +
      "relationships; cite precisely. relation ∈ interacts_with | contraindicates | caused_by.",
  },
  {
    id: "L5",
    baseline: false, // manual deep pass only — keeps the async baseline cheap
    focus:
      "PROTECTIVE / lifestyle / longevity. What is currently LOWERING risk, protective relationships, and " +
      "5–15 year trajectory observations + lifestyle levers worth discussing. relation ∈ related | " +
      "may_improve | monitors.",
  },
];

/** Async baseline runs the baseline lenses; the manual deep pass runs all of them. */
export function lensesFor(mode: "baseline" | "deep"): DiscoveryLens[] {
  return mode === "deep" ? DISCOVERY_LENSES : DISCOVERY_LENSES.filter(l => l.baseline);
}
