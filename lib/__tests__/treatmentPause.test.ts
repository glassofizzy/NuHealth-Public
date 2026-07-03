/** Pause tracking — attributes.pause_log transitions + the S5 "actively taken" set. */
import { describe, it, expect } from "vitest";
import { transitionPauseLog, isActivelyTaken, openPause, pauseLogOf, type PauseInterval } from "../treatmentTypes";

const TODAY = "2026-07-01";

describe("transitionPauseLog", () => {
  it("T-PAUSE-01: active → paused appends one open interval", () => {
    const next = transitionPauseLog([], "active", "paused", TODAY);
    expect(next).toEqual([{ from: TODAY, to: null }]);
  });

  it("T-PAUSE-02: paused → active closes the open interval with today", () => {
    const log: PauseInterval[] = [{ from: "2026-06-01", to: null }];
    const next = transitionPauseLog(log, "paused", "active", TODAY);
    expect(next).toEqual([{ from: "2026-06-01", to: TODAY }]);
  });

  it("T-PAUSE-03: paused → completed closes with the course end date", () => {
    const log: PauseInterval[] = [{ from: "2026-06-01", to: null }];
    const next = transitionPauseLog(log, "paused", "completed", TODAY, "2026-06-15");
    expect(next).toEqual([{ from: "2026-06-01", to: "2026-06-15" }]);
  });

  it("T-PAUSE-04: paused → completed with no end date falls back to today", () => {
    const log: PauseInterval[] = [{ from: "2026-06-01", to: null }];
    const next = transitionPauseLog(log, "paused", "completed", TODAY, undefined);
    expect(next).toEqual([{ from: "2026-06-01", to: TODAY }]);
  });

  it("T-PAUSE-05: a second pause while one is open does NOT double-open", () => {
    const log: PauseInterval[] = [{ from: "2026-06-01", to: null }];
    const next = transitionPauseLog(log, "active", "paused", TODAY);
    expect(next).toBe(log); // same reference — no change
  });

  it("T-PAUSE-06: closing when nothing is open is a no-op", () => {
    const log: PauseInterval[] = [{ from: "2026-05-01", to: "2026-05-10" }];
    const next = transitionPauseLog(log, "active", "completed", TODAY);
    expect(next).toBe(log);
  });

  it("T-PAUSE-07: same-status transition is a no-op", () => {
    const log: PauseInterval[] = [{ from: "2026-06-01", to: null }];
    expect(transitionPauseLog(log, "paused", "paused", TODAY)).toBe(log);
  });

  it("T-PAUSE-08: a second pause after resuming appends a new interval (history preserved)", () => {
    let log = transitionPauseLog([], "active", "paused", "2026-03-01");
    log = transitionPauseLog(log, "paused", "active", "2026-03-15");
    log = transitionPauseLog(log, "active", "paused", "2026-06-01");
    expect(log).toEqual([
      { from: "2026-03-01", to: "2026-03-15" },
      { from: "2026-06-01", to: null },
    ]);
    expect(openPause({ pause_log: log })).toEqual({ from: "2026-06-01", to: null });
  });
});

describe("isActivelyTaken", () => {
  it("active with no end date → true", () => {
    expect(isActivelyTaken({ status: "active", end_date: null })).toBe(true);
  });
  it("active with a future end date → true", () => {
    expect(isActivelyTaken({ status: "active", end_date: "2999-01-01" })).toBe(true);
  });
  it("active but end-dated in the past → false", () => {
    expect(isActivelyTaken({ status: "active", end_date: "2020-01-01" })).toBe(false);
  });
  it("paused → false (excluded from DDI/contra evaluation)", () => {
    expect(isActivelyTaken({ status: "paused", end_date: null })).toBe(false);
  });
  it("planned / completed / cancelled → false", () => {
    expect(isActivelyTaken({ status: "planned", end_date: null })).toBe(false);
    expect(isActivelyTaken({ status: "completed", end_date: null })).toBe(false);
    expect(isActivelyTaken({ status: "cancelled", end_date: null })).toBe(false);
  });
});

describe("pauseLogOf / openPause", () => {
  it("tolerates missing / malformed attributes", () => {
    expect(pauseLogOf(null)).toEqual([]);
    expect(pauseLogOf({})).toEqual([]);
    expect(pauseLogOf({ pause_log: "nope" })).toEqual([]);
    expect(openPause(undefined)).toBeNull();
  });
  it("returns null when the only intervals are closed", () => {
    expect(openPause({ pause_log: [{ from: "2026-05-01", to: "2026-05-10" }] })).toBeNull();
  });
});
