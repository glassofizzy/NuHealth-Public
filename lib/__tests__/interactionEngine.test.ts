/**
 * Workstream A — interaction engine unit tests. Pure over passed-in data, so no
 * DB/migration needed. Covers each matcher, the 4 legacy detectConflicts rules
 * re-expressed as data rows (no behaviour regression), the Tier-1↔Tier-2 dedup
 * key, and the ConflictHint adapter mapping.
 */

import { describe, it, expect } from "vitest";
import {
  evaluateInteractions, interactionFlagsToConflictHints,
  type ActiveTreatment, type ChapterInput, type EvaluateArgs,
} from "../interactionEngine";
import type { InteractionRule } from "../interactionTypes";
import { edgeKey } from "../interactionTypes";

const rule = (r: Partial<InteractionRule> & Pick<InteractionRule, "id" | "scope_type" | "severity">): InteractionRule => ({
  scope_value: null, trigger_pattern: null, flags: [], description: null,
  advisory_subject: null, requires_active: 1, source: "system", reviewed: 1, ...r,
});

const tx = (t: Partial<ActiveTreatment> & Pick<ActiveTreatment, "id" | "label">): ActiveTreatment => ({
  type: "medication", ...t,
});

const base: EvaluateArgs = { treatments: [], chapters: [], rules: [] };

// ── The 4 legacy rules, re-expressed as data ──────────────────────────────────

const STATIN_FERTILITY: InteractionRule[] = ["cardiometabolic_risk", "insulin_resistance"].map((p, i) =>
  rule({
    id: `statin_fertility_${i}`, scope_type: "pattern", scope_value: p, requires_active: 0,
    trigger_pattern: "ivf|egg.?freez|embryo|fertility|trying_to_conceive|pregnan",
    advisory_subject: "statins (HMG-CoA reductase inhibitors)", severity: "contra",
    description: "Statins are contraindicated in pregnancy/fertility — stop before conception.",
  }));

const IRON_OVERLOAD = rule({
  id: "iron_overload", scope_type: "treatment_class", scope_value: "iron", requires_active: 1,
  trigger_pattern: "bone_mineral_axis|functional_b_vitamin|thyroid_axis",
  severity: "caution", description: "Iron with replete ferritin risks overload — check before continuing.",
});

describe("interactionEngine — allergy ↔ treatment", () => {
  it("flags a treatment whose flags intersect an allergy's avoid_flags", () => {
    const flags = evaluateInteractions({
      ...base,
      treatments: [tx({ id: "t1", label: "Amoxicillin", flags: ["penicillin", "beta_lactam"] })],
      chapters: [{ id: "c1", domain: "allergy", label: "Penicillin allergy", allergen: "Penicillin", avoidFlags: ["penicillin"] }],
    });
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe("contra");
    expect(flags[0].a.label).toBe("Amoxicillin");
    expect(flags[0].b.id).toBe("c1");
  });

  it("does not fire when flags don't intersect", () => {
    const flags = evaluateInteractions({
      ...base,
      treatments: [tx({ id: "t1", label: "Azithromycin", flags: ["macrolide"] })],
      chapters: [{ id: "c1", domain: "allergy", label: "Penicillin allergy", allergen: "Penicillin", avoidFlags: ["penicillin"] }],
    });
    expect(flags).toHaveLength(0);
  });
});

describe("interactionEngine — anticipatory pattern rules (ported detectConflicts)", () => {
  it("statin↔fertility fires on lipid pattern + fertility context, with no statin recorded", () => {
    const flags = evaluateInteractions({
      ...base, rules: STATIN_FERTILITY,
      profile: { sex: "F", fertilityGoal: "trying_to_conceive" },
      opts: { detectedPatternIds: ["cardiometabolic_risk"] },
    });
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe("contra");
    expect(flags[0].a.label).toMatch(/statins/i);
    expect(flags[0].b.id).toBe("cardiometabolic_risk");
  });

  it("statin↔fertility does NOT fire without the fertility context", () => {
    const flags = evaluateInteractions({
      ...base, rules: STATIN_FERTILITY,
      profile: { sex: "M" },
      opts: { detectedPatternIds: ["cardiometabolic_risk"] },
    });
    expect(flags).toHaveLength(0);
  });

  it("iron-overload caution fires only when iron is active + a relevant pattern present", () => {
    const withIron = evaluateInteractions({
      ...base, rules: [IRON_OVERLOAD],
      treatments: [tx({ id: "t1", label: "Ferrous sulfate", class: "iron" })],
      opts: { detectedPatternIds: ["thyroid_axis"] },
    });
    expect(withIron).toHaveLength(1);
    expect(withIron[0].severity).toBe("caution");

    const noIron = evaluateInteractions({
      ...base, rules: [IRON_OVERLOAD], opts: { detectedPatternIds: ["thyroid_axis"] },
    });
    expect(noIron).toHaveLength(0);
  });
});

describe("interactionEngine — DDI, resistance, encourage, dedup", () => {
  it("flags a drug–drug interaction from catalog default_interactions", () => {
    const flags = evaluateInteractions({
      ...base,
      treatments: [
        tx({ id: "t1", label: "Warfarin", class: "anticoagulant", defaultInteractions: ["antiplatelet"] }),
        tx({ id: "t2", label: "Aspirin", class: "antiplatelet" }),
      ],
    });
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe("warning");
    expect(flags[0].relation).toBe("interacts_with");
  });

  it("flags a resistant antibiotic against its infection chapter", () => {
    const flags = evaluateInteractions({
      ...base,
      treatments: [tx({ id: "t1", label: "Amoxicillin", isAntibiotic: true })],
      chapters: [{
        id: "c1", domain: "infection", label: "Recurrent UTI",
        sensitivities: [{ antibiotic: "Amoxicillin", sensitivityClass: "R" }],
      }],
    });
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe("contra");
    expect(flags[0].source).toBe("resistance");
  });

  it("does NOT flag resistance when sensitivities are S/I (real-data safety)", () => {
    const flags = evaluateInteractions({
      ...base,
      treatments: [tx({ id: "t1", label: "Nitrofurantoin", isAntibiotic: true })],
      chapters: [{
        id: "c1", domain: "infection", label: "UTI",
        sensitivities: [{ antibiotic: "Nitrofurantoin", sensitivityClass: "S" }],
      }],
    });
    expect(flags).toHaveLength(0);
  });

  it("supports an encourage rule (positive guidance)", () => {
    const flags = evaluateInteractions({
      ...base,
      rules: [rule({
        id: "folate_pregnancy", scope_type: "pattern", scope_value: "fertility_planning",
        requires_active: 0, trigger_pattern: "trying_to_conceive|pregnan",
        advisory_subject: "folate (folic acid)", severity: "encourage",
        description: "Folate is recommended around conception.",
      })],
      profile: { fertilityGoal: "trying_to_conceive" },
      opts: { detectedPatternIds: ["fertility_planning"] },
    });
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe("encourage");
    expect(flags[0].relation).toBe("encourages");
  });

  it("dedups two producers of the same edge, keeping the higher severity", () => {
    const t = tx({ id: "t1", label: "Amoxicillin", flags: ["penicillin"], isAntibiotic: true });
    const c: ChapterInput = {
      id: "c1", domain: "allergy", label: "Penicillin allergy", allergen: "Penicillin",
      avoidFlags: ["penicillin"],
    };
    const flags = evaluateInteractions({
      ...base, treatments: [t], chapters: [c],
      links: [{
        a: { type: "treatment_record", id: "t1", label: "Amoxicillin" },
        b: { type: "health_chapter", id: "c1", label: "Penicillin allergy" },
        relation: "contraindicates",
      }],
    });
    // allergy matcher + explicit link → same edge → one flag.
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe("contra");
  });

  it("only evaluates reviewed=1 rules", () => {
    const unreviewed = { ...IRON_OVERLOAD, reviewed: 0 as const };
    const flags = evaluateInteractions({
      ...base, rules: [unreviewed],
      treatments: [tx({ id: "t1", label: "Ferrous sulfate", class: "iron" })],
      opts: { detectedPatternIds: ["thyroid_axis"] },
    });
    expect(flags).toHaveLength(0);
  });
});

describe("interactionEngine — shared edge key + ConflictHint adapter", () => {
  it("edgeKey is order-independent", () => {
    const a = { type: "treatment_record" as const, id: "t1", label: "A" };
    const b = { type: "health_chapter" as const, id: "c1", label: "B" };
    expect(edgeKey(a, b, "contraindicates")).toBe(edgeKey(b, a, "contraindicates"));
  });

  it("maps flags → ConflictHint (contra→avoid, warning→discuss, caution→caution; encourage dropped)", () => {
    const flags = evaluateInteractions({
      ...base, rules: STATIN_FERTILITY,
      profile: { fertilityGoal: "trying_to_conceive" },
      opts: { detectedPatternIds: ["cardiometabolic_risk"] },
    });
    const hints = interactionFlagsToConflictHints(flags);
    expect(hints).toHaveLength(1);
    expect(hints[0].severity).toBe("avoid");
    expect(hints[0].patternId).toBe("cardiometabolic_risk");
    expect(hints[0].treatmentOrAction).toMatch(/statins/i);
  });

  it("drops encourage/info from ConflictHints", () => {
    const hints = interactionFlagsToConflictHints([
      { id: "x", severity: "encourage", relation: "encourages",
        a: { type: "action", id: "a", label: "folate" }, b: { type: "pattern", id: "p", label: "p" },
        title: "", message: "", ruleId: null, source: "pattern" },
    ]);
    expect(hints).toHaveLength(0);
  });
});
