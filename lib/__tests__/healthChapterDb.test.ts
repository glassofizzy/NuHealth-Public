/** S3 — health_chapters: CRUD, allergy_ext, episodes (parent_id), status derivation. */
import { describe, it, expect, afterEach } from "vitest";
import { getDb, createInfectionEpisode } from "../db";
import { createChapter, getChapter, getChapters, updateChapter, deleteChapter } from "../healthChapterDb";
import { deriveChapterDisplay } from "../healthChapterTypes";

function db() { return getDb(); }
function wipe() {
  // C5: the chapter IS the infection episode — deleting it cascades
  // microbiology_cultures + sensitivity_results via FK.
  db().prepare("DELETE FROM health_chapters WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
}

describe("healthChapterDb", () => {
  afterEach(wipe);

  it("T-HC-01: createChapter(condition) + getChapter hydrates, defaults status=active", () => {
    const id = createChapter({ domain: "condition", subtype: "metabolic", label: "TEST_Insulin resistance", severity: "moderate", start_date: "2025-08-01" });
    const c = getChapter(id)!;
    expect(c.domain).toBe("condition");
    expect(c.subtype).toBe("metabolic");
    expect(c.status).toBe("active");
    expect(c.severity).toBe("moderate");
    expect(typeof c.attributes).toBe("object");
    expect(c.allergy).toBeNull();
    expect(c.episodes).toEqual([]);
  });

  it("T-HC-02: createChapter(allergy) creates allergy_ext; getChapter returns it", () => {
    const id = createChapter({ domain: "allergy", label: "TEST_Penicillin allergy", allergen: "penicillin", reaction_type: "IgE", severity: "severe" });
    const c = getChapter(id)!;
    expect(c.allergy).toBeTruthy();
    expect(c.allergy!.allergen).toBe("penicillin");
    expect(c.allergy!.reaction_type).toBe("IgE");
    expect(Array.isArray(c.allergy!.avoid_flags)).toBe(true);
  });

  it("T-HC-03: updateChapter patches chapter fields + upserts allergy fields", () => {
    const id = createChapter({ domain: "condition", label: "TEST_Cond" });
    updateChapter(id, { status: "resolved", end_date: "2026-01-01" });
    let c = getChapter(id)!;
    expect(c.status).toBe("resolved");
    expect(c.end_date).toBe("2026-01-01");
    updateChapter(id, { allergen: "dust" });
    c = getChapter(id)!;
    expect(c.allergy?.allergen).toBe("dust");
  });

  it("T-HC-04: episodes — a child via parent_id shows under its parent, not as top-level", () => {
    const parent = createChapter({ domain: "infection", label: "TEST_Recurrent UTI" });
    const child = createChapter({ domain: "infection", label: "TEST_UTI episode", parent_id: parent, status: "resolved", end_date: "2026-03-09" });
    const tops = getChapters();
    expect(tops.find(c => c.id === parent)).toBeTruthy();
    expect(tops.find(c => c.id === child)).toBeUndefined();
    expect(getChapter(parent)!.episodes.find(e => e.id === child)).toBeTruthy();
  });

  it("T-HC-05: deleteChapter cascades allergy_ext; child episodes survive (parent_id SET NULL)", () => {
    const allergyId = createChapter({ domain: "allergy", label: "TEST_Allergy", allergen: "egg" });
    deleteChapter(allergyId);
    expect(getChapter(allergyId)).toBeNull();
    expect(db().prepare("SELECT 1 FROM allergy_ext WHERE health_chapter_id=?").get(allergyId)).toBeUndefined();

    const parent = createChapter({ domain: "infection", label: "TEST_Parent" });
    const child = createChapter({ domain: "infection", label: "TEST_Child", parent_id: parent });
    deleteChapter(parent);
    const survivor = getChapter(child);
    expect(survivor).toBeTruthy();
    expect(survivor!.parent_id).toBeNull();
  });

  it("T-HC-06: deriveChapterDisplay — resolved=past, monitoring/in_remission=current, active=current", () => {
    expect(deriveChapterDisplay({ status: "resolved", end_date: null }).current).toBe(false);
    expect(deriveChapterDisplay({ status: "monitoring", end_date: null }).current).toBe(true);
    expect(deriveChapterDisplay({ status: "in_remission", end_date: null }).label).toBe("In remission");
    expect(deriveChapterDisplay({ status: "active", end_date: null }).toneClass).toBe("tx-active");
    expect(deriveChapterDisplay({ status: "active", end_date: "2020-01-01" }).current).toBe(false);
  });

  it("T-HC-07: createInfectionEpisode creates the chapter natively (episode id == chapter id), surfaced with its culture (C5)", () => {
    const ep = createInfectionEpisode({
      label: "TEST_UTI 2026", start_date: "2026-05-20", end_date: "2026-05-30",
      culture: { organism_name: "E. coli", growth_result: "Growth", viable_count: 100000 },
      sensitivities: [
        { antibiotic: "Nitrofurantoin", sensitivity_class: "S" },
        { antibiotic: "Amoxicillin", sensitivity_class: "R" },
      ],
    });
    // C5: the chapter IS the episode — no hc_le_ mirror, no source_life_event marker.
    const chapter = getChapters().find(c => c.id === ep.event.id);
    expect(chapter).toBeTruthy();
    expect(chapter!.domain).toBe("infection");
    expect(chapter!.status).toBe("resolved"); // has an end_date
    // culture + sensitivities surface via attachInfection (direct chapter-id lookup)
    const inf = chapter!.infection;
    expect(inf?.culture).toBeTruthy();
    expect(inf!.culture!.organism_name).toBe("E. coli");
    expect(inf!.sensitivities.map(s => s.sensitivity_class).sort()).toEqual(["R", "S"]);
  });
});
