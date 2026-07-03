import "server-only";
import { getDb } from "./db";
import { v4 as uuid } from "uuid";
import type { ObservationLog, ObservationLogView, ObservationSubjectType } from "./observationTypes";

export interface NewObservationLog {
  subject_type: ObservationSubjectType;
  subject_id: string;
  kind: ObservationLog["kind"];
  text: string;
  severity?: ObservationLog["severity"];
  logged_at: string;
  duration?: string | null;
}

export function createObservationLog(input: NewObservationLog): string {
  const id = uuid();
  getDb().prepare(`INSERT INTO observation_logs
    (id, subject_type, subject_id, kind, text, severity, logged_at, duration)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, input.subject_type, input.subject_id, input.kind, input.text,
    input.severity ?? null, input.logged_at, input.duration ?? null,
  );
  return id;
}

/** Logs for one subject, most-recent occurrence first. */
export function getObservationLogs(subjectType: ObservationSubjectType, subjectId: string): ObservationLog[] {
  return getDb().prepare(
    "SELECT * FROM observation_logs WHERE subject_type = ? AND subject_id = ? ORDER BY logged_at DESC, created_at DESC"
  ).all(subjectType, subjectId) as ObservationLog[];
}

export function deleteObservationLog(id: string): void {
  getDb().prepare("DELETE FROM observation_logs WHERE id = ?").run(id);
}

/** Recent logs across all subjects, with each subject's display label resolved (aggregate view). */
export function getRecentObservationLogs(limit = 8): ObservationLogView[] {
  const db = getDb();
  const rows = db.prepare(
    "SELECT * FROM observation_logs ORDER BY logged_at DESC, created_at DESC LIMIT ?"
  ).all(limit) as ObservationLog[];
  return rows.map(r => {
    // subject_type is CHECK-constrained to these two tables — safe to interpolate.
    const tbl = r.subject_type === "treatment_record" ? "treatment_records" : "health_chapters";
    const row = db.prepare(`SELECT label FROM ${tbl} WHERE id = ?`).get(r.subject_id) as { label: string } | undefined;
    return { ...r, subject_label: row?.label ?? "(removed)" };
  });
}
