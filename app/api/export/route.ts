import { getDb } from "@/lib/db";

export async function GET() {
  const db = getDb();

  const payload = {
    exportDate:      new Date().toISOString(),
    schemaVersion:   db.pragma("user_version", { simple: true }) as number,
    categories:      db.prepare("SELECT * FROM categories ORDER BY rowid").all(),
    biomarkers:      db.prepare("SELECT * FROM biomarkers ORDER BY category_id, name").all(),
    referenceRanges: db.prepare("SELECT * FROM reference_ranges ORDER BY biomarker_id").all(),
    labReports:           db.prepare("SELECT * FROM lab_reports ORDER BY report_date").all(),
    testResults:          db.prepare("SELECT * FROM test_results ORDER BY created_at").all(),
    // C5: life_events was archived by migration 54 — the frozen rows still export.
    lifeEventsArchive:    db.prepare("SELECT * FROM life_events_archive ORDER BY start_date").all(),
    biomarkerPanels:      db.prepare("SELECT * FROM biomarker_panels ORDER BY name").all(),
    biomarkerPanelMembers: db.prepare("SELECT * FROM biomarker_panel_members").all(),
    biomarkerCorrelations: db.prepare("SELECT * FROM biomarker_correlations").all(),
    biomarkerAliases:     db.prepare("SELECT * FROM biomarker_aliases ORDER BY alias").all(),
  };

  const date = payload.exportDate.slice(0, 10);
  const json = JSON.stringify(payload, null, 2);

  return new Response(json, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="xxhealth-${date}.json"`,
    },
  });
}
