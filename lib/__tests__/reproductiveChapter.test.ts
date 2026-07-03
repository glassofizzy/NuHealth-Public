/** S6 — reproductive (Fertility) chapter: domain CHECK widening (migration 44) +
 *  IVF cycle ↔ chapter linkage + getChapters surfacing. */
import { describe, it, expect, afterEach } from "vitest";
import { getDb, createIvfCycle, deleteIvfCycle, getIvfCycleById } from "../db";
import { getChapters } from "../healthChapterDb";

function db() { return getDb(); }

const created: string[] = [];
afterEach(() => {
  for (const id of created) { try { deleteIvfCycle(id); } catch { /* already gone */ } }
  created.length = 0;
  // Drop the system Fertility chapter only when no cycles still reference it.
  const remaining = db().prepare("SELECT COUNT(*) AS n FROM ivf_cycles WHERE health_chapter_id = 'hc_fertility_default'").get() as { n: number };
  if (remaining.n === 0) db().prepare("DELETE FROM health_chapters WHERE id = 'hc_fertility_default'").run();
  db().prepare("DELETE FROM health_chapters WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
});

describe("S6 reproductive chapter", () => {
  it("T-S6-01: health_chapters.domain accepts 'reproductive' (CHECK widened by migration 44)", () => {
    expect(() =>
      db().prepare("INSERT INTO health_chapters (id, domain, label, status) VALUES ('TEST_repro', 'reproductive', 'TEST_Repro', 'active')").run()
    ).not.toThrow();
  });

  it("T-S6-02: an invalid domain is still rejected by the CHECK", () => {
    expect(() =>
      db().prepare("INSERT INTO health_chapters (id, domain, label, status) VALUES ('TEST_bad', 'nonsense', 'TEST_Bad', 'active')").run()
    ).toThrow();
  });

  it("T-S6-03: createIvfCycle links the cycle to the system Fertility chapter", () => {
    const cycle = createIvfCycle({ name: "TEST_ER cycle", start_date: "2026-07-01" });
    created.push(cycle.id);
    expect(getIvfCycleById(cycle.id)!.health_chapter_id).toBe("hc_fertility_default");
  });

  it("T-S6-04: getChapters surfaces the reproductive chapter with a cycle summary", () => {
    const cycle = createIvfCycle({ name: "TEST_ER cycle 2", start_date: "2026-07-02", status: "completed" });
    created.push(cycle.id);
    const repro = getChapters().find(c => c.domain === "reproductive");
    expect(repro).toBeTruthy();
    expect(repro!.reproductive).toBeTruthy();
    expect(repro!.reproductive!.cycle_count).toBeGreaterThanOrEqual(1);
  });
});
