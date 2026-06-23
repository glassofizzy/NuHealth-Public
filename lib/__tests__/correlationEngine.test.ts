/**
 * Sprint N — life-event correlation engine. Wipes inputs before each test.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { v4 as uuid } from "uuid";
import { getDb } from "../db";
import { computeCorrelations } from "../correlationEngine";

const S = "2026-01-15"; // reference event start
function shift(base: string, n: number): string {
  const d = new Date(base.slice(0, 10) + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function addReading(bioId: string, value: number, date: string, cyclePhase: string | null = null) {
  const rid = uuid();
  getDb().prepare("INSERT INTO lab_reports (id, report_date) VALUES (?, ?)").run(rid, date);
  getDb().prepare("INSERT INTO test_results (id, report_id, biomarker_id, value, cycle_phase) VALUES (?, ?, ?, ?, ?)")
    .run(uuid(), rid, bioId, value, cyclePhase);
}
function addEvent(label: string, kind: string, start: string, end: string | null = null, cyclePhase: string | null = null) {
  getDb().prepare("INSERT INTO life_events (id, label, start_date, end_date, kind, cycle_phase) VALUES (?, ?, ?, ?, ?, ?)")
    .run(uuid(), label, start, end, kind, cyclePhase);
}

beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM test_results").run();
  db.prepare("DELETE FROM lab_reports").run();
  db.prepare("DELETE FROM life_events").run();
  db.prepare("DELETE FROM user_profile").run();
  db.prepare("UPDATE app_settings SET correlation_templates = NULL WHERE id = 'default'").run();
});

const forBio = (es: ReturnType<typeof computeCorrelations>, id: string) => es.filter(e => e.biomarkerId === id);

describe("correlationEngine", () => {
  it("T-CR-1: same-tier change ≥20% emits a delta", () => {
    addReading("fer", 50, shift(S, -30)); // optimal
    addReading("fer", 90, shift(S, 20));  // optimal
    addEvent("Iron-rich diet", "supplement", S);
    const e = forBio(computeCorrelations(), "fer")[0];
    expect(e.correlation.kind).toBe("delta");
    expect((e.correlation as { pctChange: number }).pctChange).toBeCloseTo(0.8, 1);
  });

  it("T-CR-2: status change emits a tier-shift", () => {
    addReading("tsh", 6.2, shift(S, -30)); // atrisk (>4.5)
    addReading("tsh", 2.1, shift(S, 20));  // optimal
    addEvent("Levothyroxine 50mcg", "medication", S);
    const e = forBio(computeCorrelations(), "tsh")[0];
    expect(e.correlation).toMatchObject({ kind: "tier-shift", from: "atrisk", to: "optimal" });
  });

  it("T-CR-3: sub-threshold same-tier change is suppressed", () => {
    addReading("fer", 50, shift(S, -30));
    addReading("fer", 55, shift(S, 20)); // +10%, still optimal
    addEvent("Iron-rich diet", "supplement", S);
    expect(forBio(computeCorrelations(), "fer")).toHaveLength(0);
  });

  it("T-CR-4: pregnancy event uses the extended window", () => {
    // after reading at S+250 is outside the default ±180d window but inside the pregnancy window.
    addReading("prog", 20, shift(S, -30));
    addReading("prog", 40, shift(S, 250));
    addEvent("Pregnancy", "fertility", S, shift(S, 270), "Pregnancy - 1st Trimester");
    expect(forBio(computeCorrelations(), "prog").length).toBeGreaterThan(0);
  });

  it("T-CR-5: competing events — closest start owns the change, others mentioned", () => {
    addReading("tsh", 6.2, shift(S, -30));
    addReading("tsh", 2.1, shift(S, 20));
    addEvent("Levothyroxine 50mcg", "medication", S);       // start S → distance 20
    addEvent("Selenium", "supplement", shift(S, 5));         // start S+5 → distance 15 (closer)
    const es = forBio(computeCorrelations(), "tsh");
    expect(es).toHaveLength(1);
    expect(es[0].eventLabel).toBe("Selenium");
    expect(es[0].observation).toContain("Levothyroxine 50mcg");
  });

  it("T-CR-6: ≥3 stable same-phase readings emit a cyclical pattern", () => {
    addReading("prog", 16, shift(S, -60), "Luteal");
    addReading("prog", 18, shift(S, -30), "Luteal");
    addReading("prog", 20, shift(S, 0), "Luteal");
    const cyc = forBio(computeCorrelations(), "prog").find(e => e.correlation.kind === "cyclical");
    expect(cyc?.correlation).toMatchObject({ kind: "cyclical", phase: "Luteal", nObservations: 3 });
  });

  it("T-CR-7: an event with no before reading is not emitted", () => {
    addReading("tsh", 2.1, shift(S, 10)); // only an 'after' reading
    addEvent("Levothyroxine 50mcg", "medication", S);
    expect(forBio(computeCorrelations(), "tsh")).toHaveLength(0);
  });

  it("T-CR-8: illness with an out-of-range reading inside the span → 'during'", () => {
    addReading("crp", 8, shift(S, 5)); // crp >3.0 → atrisk
    addEvent("Influenza", "illness", S, shift(S, 10));
    const e = forBio(computeCorrelations(), "crp").find(x => x.correlation.kind === "during");
    expect(e).toBeDefined();
  });

  it("T-CR-9: per-category output is capped at 10", () => {
    const ids = (getDb().prepare("SELECT id FROM biomarkers WHERE category_id = 'vitamins' LIMIT 12").all() as { id: string }[])
      .map(r => r.id);
    expect(ids.length).toBeGreaterThanOrEqual(11);
    addEvent("Multivitamin", "supplement", S);
    for (const id of ids) {
      addReading(id, 10, shift(S, -30));
      addReading(id, 40, shift(S, 20)); // +300% → guaranteed correlation
    }
    const vit = computeCorrelations().filter(e => e.categoryId === "vitamins");
    expect(vit.length).toBeLessThanOrEqual(10);
  });

  it("T-CR-10: NULL correlation_templates uses built-in default copy", () => {
    addReading("fer", 50, shift(S, -30));
    addReading("fer", 90, shift(S, 20));
    addEvent("Iron-rich diet", "supplement", S);
    const obs = forBio(computeCorrelations(), "fer")[0].observation;
    expect(obs).toContain("→");
    expect(obs).toContain("Iron-rich diet");
  });
});
