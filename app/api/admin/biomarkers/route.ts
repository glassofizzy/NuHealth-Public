import { NextRequest, NextResponse } from "next/server";
import { getDb, addAlias, addCorrelation } from "@/lib/db";
import { getPendingBiomarkers, type EnrichedProposal, type ProposedRange } from "@/lib/biomarkerEnrich";
import { v4 as uuid } from "uuid";

export async function GET() {
  return NextResponse.json({ items: getPendingBiomarkers() });
}

export async function POST(req: NextRequest) {
  const body = await req.json() as {
    id: string;
    action: "approve" | "reject" | "merge";
    mergeIntoId?: string;
  };
  const { id, action } = body;

  const db = getDb();
  const row = db
    .prepare("SELECT * FROM pending_biomarkers WHERE id = ?")
    .get(id) as {
      id: string; biomarker_id: string | null; raw_name: string;
      unit: string | null; proposed: string; status: string;
    } | undefined;

  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (row.status !== "pending") return NextResponse.json({ error: "already actioned" }, { status: 409 });

  // Explicit merge: re-point all test_results from the ghost biomarker to an existing
  // canonical one chosen by the user, then delete the ghost biomarker.
  if (action === "merge") {
    const { mergeIntoId } = body;
    if (!mergeIntoId) return NextResponse.json({ error: "mergeIntoId required" }, { status: 400 });
    if (!row.biomarker_id) return NextResponse.json({ error: "no biomarker_id on pending row" }, { status: 400 });
    try {
      db.transaction(() => {
        db.prepare("UPDATE test_results SET biomarker_id = ? WHERE biomarker_id = ?")
          .run(mergeIntoId, row.biomarker_id);
        // Update pending FK before DELETE so ON DELETE CASCADE doesn't erase this row
        db.prepare("UPDATE pending_biomarkers SET status = 'approved', biomarker_id = ? WHERE id = ?")
          .run(mergeIntoId, id);
        db.prepare("DELETE FROM biomarkers WHERE id = ?").run(row.biomarker_id);
      })();
    } catch (err) {
      console.error("[admin/biomarkers merge] transaction failed:", err);
      return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  if (action === "reject") {
    db.prepare("UPDATE pending_biomarkers SET status = 'rejected' WHERE id = ?").run(id);
    return NextResponse.json({ ok: true });
  }

  // approve — update live biomarker + insert reference range
  const proposed = JSON.parse(row.proposed) as EnrichedProposal;
  const bioId = row.biomarker_id;

  if (!bioId) {
    return NextResponse.json({ error: "no biomarker_id on pending row" }, { status: 400 });
  }

  // The LLM returns categoryId as a fixed slug (e.g. "biometrics"). Resolve it to an actual
  // categories.id — first by exact id match, then by case-insensitive name match, then fall
  // back to the ghost's existing category so the FK never fails.
  let targetCategoryId: string | null = proposed.categoryId ?? null;
  if (targetCategoryId) {
    const byId = db.prepare("SELECT id FROM categories WHERE id = ?").get(targetCategoryId) as { id: string } | undefined;
    if (!byId) {
      const byName = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER(?)").get(targetCategoryId) as { id: string } | undefined;
      if (byName) {
        targetCategoryId = byName.id;
      } else {
        const ghost = db.prepare("SELECT category_id FROM biomarkers WHERE id = ?").get(bioId) as { category_id: string | null } | undefined;
        targetCategoryId = ghost?.category_id ?? null;
      }
    }
  }

  try {
    db.transaction(() => {
      // Check if a canonical biomarker with the proposed name already exists (prevents duplicates
      // when admin approves a new biomarker that is actually a synonym of an existing canonical one)
      const existing = db.prepare(
        "SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?) AND id != ?"
      ).get(proposed.canonicalName, bioId) as { id: string } | undefined;

      if (existing) {
        // Merge: re-point all test_results from the UUID biomarker to the canonical one,
        // then delete the duplicate UUID biomarker
        db.prepare("UPDATE test_results SET biomarker_id = ? WHERE biomarker_id = ?")
          .run(existing.id, bioId);
        // Update pending FK before DELETE so ON DELETE CASCADE doesn't erase this row
        db.prepare("UPDATE pending_biomarkers SET status = 'approved', biomarker_id = ? WHERE id = ?")
          .run(existing.id, id);
        db.prepare("DELETE FROM biomarkers WHERE id = ?").run(bioId);
        return;
      }

      const nextSortOrder = (db
        .prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM biomarkers WHERE category_id = ?")
        .get(targetCategoryId) as { n: number }).n;

      db.prepare(`
        UPDATE biomarkers SET
          category_id      = ?,
          name             = ?,
          unit             = ?,
          description      = ?,
          phase_dependent  = ?,
          gender_dependent = ?,
          likely_changes   = ?,
          volatility_class = ?,
          sort_order       = ?
        WHERE id = ?
      `).run(
        targetCategoryId,
        proposed.canonicalName,
        proposed.unit,
        proposed.description,
        proposed.phaseDependent ? 1 : 0,
        proposed.genderDependent ? 1 : 0,
        proposed.likelyChanges ? 1 : 0,
        proposed.volatilityClass ?? null,
        nextSortOrder,
        bioId
      );

      // Insert reference ranges — support both new referenceRanges[] and legacy flat fields
      const rangesToInsert: ProposedRange[] = proposed.referenceRanges?.length
        ? proposed.referenceRanges
        : (proposed.refMin != null || proposed.refMax != null ||
           proposed.optimalMin != null || proposed.optimalMax != null ||
           proposed.refText != null)
          ? [{
              ref_min: proposed.refMin ?? null,
              ref_max: proposed.refMax ?? null,
              optimal_min: proposed.optimalMin ?? null,
              optimal_max: proposed.optimalMax ?? null,
              ref_text: proposed.refText ?? null,
              gender: null, age_min: null, age_max: null,
              cycle_phase: null, label: "Adults", ethnicity: null,
            }]
          : [];

      for (const r of rangesToInsert) {
        if (r.ref_min != null || r.ref_max != null ||
            r.optimal_min != null || r.optimal_max != null || r.ref_text != null) {
          db.prepare(`
            INSERT OR REPLACE INTO reference_ranges
              (id, biomarker_id, ref_min, ref_max, optimal_min, optimal_max,
               ref_text, gender, age_min, age_max, cycle_phase, label, ethnicity)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            uuid(), bioId,
            r.ref_min, r.ref_max, r.optimal_min, r.optimal_max, r.ref_text,
            r.gender, r.age_min, r.age_max, r.cycle_phase, r.label,
            r.ethnicity ?? null
          );
        }
      }

      // Insert aliases (non-fatal per alias — may already belong to another biomarker)
      for (const alias of proposed.aliases ?? []) {
        try { addAlias(alias, bioId); } catch { /* skip duplicates */ }
      }

      // Insert correlations — match name to an existing biomarker
      for (const corr of proposed.correlations ?? []) {
        const related = db
          .prepare("SELECT id FROM biomarkers WHERE LOWER(name) = LOWER(?)")
          .get(corr.name) as { id: string } | undefined;
        if (related && related.id !== bioId) {
          try { addCorrelation(bioId, related.id, corr.direction, corr.note); } catch { /* skip duplicates */ }
        }
      }

      db.prepare("UPDATE pending_biomarkers SET status = 'approved' WHERE id = ?").run(id);
    })();
  } catch (err) {
    console.error("[admin/biomarkers approve] transaction failed:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
