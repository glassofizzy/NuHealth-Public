/** deriveDisplay — Active/Past derivation accounts for end_date, not just status. */
import { describe, it, expect } from "vitest";
import { deriveDisplay } from "../treatmentTypes";

describe("deriveDisplay", () => {
  const PAST = "2020-01-01";
  const FUTURE = "2999-01-01";

  it("T-DISP-01: status=active but a PAST end date → Ended / not current (the Rosuvastatin bug)", () => {
    const d = deriveDisplay({ status: "active", end_date: PAST });
    expect(d.current).toBe(false);
    expect(d.label).toBe("Ended");
    expect(d.toneClass).toBe("status-na");
  });

  it("T-DISP-02: status=active with a FUTURE end date → still Active / current", () => {
    const d = deriveDisplay({ status: "active", end_date: FUTURE });
    expect(d.current).toBe(true);
    expect(d.label).toBe("Active");
  });

  it("T-DISP-03: status=active, no end date → Active / current", () => {
    expect(deriveDisplay({ status: "active", end_date: null }).current).toBe(true);
  });

  it("T-DISP-04: completed → Completed / not current", () => {
    const d = deriveDisplay({ status: "completed", end_date: null });
    expect(d.current).toBe(false);
    expect(d.label).toBe("Completed");
  });

  it("T-DISP-05: cancelled (even with future end date) → Cancelled / not current", () => {
    const d = deriveDisplay({ status: "cancelled", end_date: FUTURE });
    expect(d.current).toBe(false);
    expect(d.label).toBe("Cancelled");
  });

  it("T-DISP-06: planned/paused → current, borderline tone", () => {
    expect(deriveDisplay({ status: "planned", end_date: null }).current).toBe(true);
    expect(deriveDisplay({ status: "paused", end_date: null }).toneClass).toBe("status-borderline");
  });

  it("T-DISP-07: paused with a PAST end date stays Paused (not Ended)", () => {
    const d = deriveDisplay({ status: "paused", end_date: "2020-01-01" });
    expect(d.label).toBe("Paused");
    expect(d.current).toBe(true);
  });
});
