/**
 * Per-user flag dismissal. Verifies: dismiss stores by stable flag id, markDismissed
 * marks ONLY that id (presentation-only), hasAttention drops the "!" once the sole
 * attention flag is dismissed, restore clears it, and dismissing one flag never
 * affects another. The engine's own compute path is not touched by this feature.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { getDb } from "../db";
import { dismissFlag, restoreFlag, getDismissedFlagIds, markDismissed, getDismissedFlags } from "../dismissedFlags";
import { hasAttention } from "../../components/ui/InteractionFlags";
import type { InteractionFlag } from "../interactionTypes";

function flag(id: string): InteractionFlag {
  return {
    id, severity: "contra", relation: "contraindicates",
    a: { type: "treatment_record", id: "t1", label: "Tretinoin" },
    b: { type: "health_chapter", id: "c1", label: "retinoid allergy" },
    title: "Contraindicated", message: "Tretinoin: do not use if allergic to retinoids.",
    ruleId: "rule_1", source: "rule",
  };
}

beforeEach(() => {
  getDb().prepare("DELETE FROM dismissed_flags").run();
});

describe("dismissedFlags", () => {
  it("dismiss stores by flag id with rule id + reason; restore removes it", () => {
    dismissFlag("rule:a|b|contraindicates", "rule_1", "  not allergic  ");
    const rows = getDismissedFlags();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ flag_id: "rule:a|b|contraindicates", rule_id: "rule_1", reason: "not allergic" });
    expect(getDismissedFlagIds().has("rule:a|b|contraindicates")).toBe(true);

    expect(restoreFlag("rule:a|b|contraindicates").ok).toBe(true);
    expect(getDismissedFlagIds().size).toBe(0);
  });

  it("markDismissed marks only the dismissed id, leaving others untouched", () => {
    dismissFlag("F1");
    const marked = markDismissed([flag("F1"), flag("F2")]);
    expect(marked.find(f => f.id === "F1")?.dismissed).toBe(true);
    expect(marked.find(f => f.id === "F2")?.dismissed).toBeFalsy();
  });

  it("hasAttention drops once the sole attention flag is dismissed, returns after restore", () => {
    const flags = [flag("F1")];
    expect(hasAttention(markDismissed(flags))).toBe(true); // nothing dismissed yet

    dismissFlag("F1");
    expect(hasAttention(markDismissed(flags))).toBe(false); // "!" gone

    restoreFlag("F1");
    expect(hasAttention(markDismissed(flags))).toBe(true); // "!" back
  });

  it("dismissing one flag does not hide a different flag (distinct ids)", () => {
    dismissFlag("F1");
    const marked = markDismissed([flag("F1"), flag("F2")]);
    expect(hasAttention([marked[1]])).toBe(true); // F2 still flags attention
  });

  it("empty reason / whitespace stores null", () => {
    dismissFlag("F1", null, "   ");
    expect(getDismissedFlags()[0].reason).toBeNull();
  });
});
