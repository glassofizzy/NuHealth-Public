/** S7 — observation_logs: per-entity symptom / side-effect / note logging,
 *  delete-trigger purge, and the aggregate (label-resolved) read. */
import { describe, it, expect, afterEach } from "vitest";
import { getDb } from "../db";
import { createObservationLog, getObservationLogs, deleteObservationLog, getRecentObservationLogs } from "../observationDb";
import { createChapter, deleteChapter } from "../healthChapterDb";
import { createTreatment, deleteTreatmentRecord } from "../treatmentDb";

function db() { return getDb(); }
afterEach(() => {
  db().prepare("DELETE FROM observation_logs WHERE text LIKE 'TEST\\_%' ESCAPE '\\'").run();
  db().prepare("DELETE FROM health_chapters WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
  db().prepare("DELETE FROM treatment_records WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
});

describe("observationDb (S7)", () => {
  it("T-OL-01: create + get logs for a chapter, newest occurrence first", () => {
    const ch = createChapter({ domain: "condition", label: "TEST_Cond" });
    createObservationLog({ subject_type: "health_chapter", subject_id: ch, kind: "symptom", text: "TEST_older", logged_at: "2026-01-01" });
    createObservationLog({ subject_type: "health_chapter", subject_id: ch, kind: "symptom", text: "TEST_newer", severity: "moderate", logged_at: "2026-06-01", duration: "3 days" });
    const logs = getObservationLogs("health_chapter", ch);
    expect(logs).toHaveLength(2);
    expect(logs[0].text).toBe("TEST_newer");
    expect(logs[0].severity).toBe("moderate");
    expect(logs[0].duration).toBe("3 days");
  });

  it("T-OL-02: deleteObservationLog removes one entry", () => {
    const ch = createChapter({ domain: "condition", label: "TEST_Cond2" });
    const id = createObservationLog({ subject_type: "health_chapter", subject_id: ch, kind: "note", text: "TEST_note", logged_at: "2026-06-01" });
    deleteObservationLog(id);
    expect(getObservationLogs("health_chapter", ch)).toHaveLength(0);
  });

  it("T-OL-03: deleting the subject purges its logs (triggers)", () => {
    const ch = createChapter({ domain: "infection", label: "TEST_Inf" });
    createObservationLog({ subject_type: "health_chapter", subject_id: ch, kind: "symptom", text: "TEST_chap_purge", logged_at: "2026-06-01" });
    deleteChapter(ch);
    expect(getObservationLogs("health_chapter", ch)).toHaveLength(0);

    const tx = createTreatment({ type: "medication", name: "TEST_Med", status: "active" });
    createObservationLog({ subject_type: "treatment_record", subject_id: tx, kind: "side_effect", text: "TEST_tx_purge", logged_at: "2026-06-01" });
    deleteTreatmentRecord(tx);
    expect(getObservationLogs("treatment_record", tx)).toHaveLength(0);
  });

  it("T-OL-04: getRecentObservationLogs resolves the subject label", () => {
    const tx = createTreatment({ type: "medication", name: "TEST_Statin", status: "active" });
    createObservationLog({ subject_type: "treatment_record", subject_id: tx, kind: "side_effect", text: "TEST_nausea", severity: "mild", logged_at: "2026-06-10" });
    const found = getRecentObservationLogs(50).find(r => r.text === "TEST_nausea");
    expect(found).toBeTruthy();
    expect(found!.subject_label).toBe("TEST_Statin");
    expect(found!.kind).toBe("side_effect");
  });
});
