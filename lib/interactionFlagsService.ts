import "server-only";
import { getDb, getUserProfile } from "./db";
import { loadReviewedRules } from "./interactionDb";
import {
  evaluateInteractions, interactionFlagsToConflictHints, inferTreatmentClass, ANTIBIOTIC_RE,
  type ActiveTreatment, type ChapterInput, type ExplicitLink, type EvalProfile,
} from "./interactionEngine";
import { getTreatments, getCatalog } from "./treatmentDb";
import { isActivelyTaken } from "./treatmentTypes";
import { getChapters } from "./healthChapterDb";
import { getClinicalEvents } from "./clinicalEvents";
import { resolveLifeStage } from "./lifeStage";
import { buildClinicalContext, detectPatterns } from "./patterns";
import type { InteractionFlag, EndpointType, InteractionRelation, EntityRef } from "./interactionTypes";

/**
 * Workstream A/F — composes the live signals (treatment_records + health_chapters
 * spine + catalog + explicit entity_links + detected patterns) into the engine,
 * producing the full set of InteractionFlags for the current user. Lives in its
 * own module (imported by API routes, NOT by patterns.ts) so there is no runtime
 * import cycle with patterns → interactionDb.
 */

const LINK_RELATIONS = new Set<InteractionRelation>(["contraindicates", "interacts_with", "caused_by"]);
const LINK_ENDPOINT_TYPES = new Set<EndpointType>(["treatment_record", "treatment_catalog", "health_chapter", "biomarker"]);

function loadExplicitLinks(labelFor: (type: string, id: string) => string): ExplicitLink[] {
  const rows = getDb().prepare(
    "SELECT source_type, source_id, target_type, target_id, relation, note FROM entity_links",
  ).all() as { source_type: string; source_id: string; target_type: string; target_id: string; relation: string; note: string | null }[];
  const links: ExplicitLink[] = [];
  for (const r of rows) {
    if (!LINK_RELATIONS.has(r.relation as InteractionRelation)) continue;
    if (!LINK_ENDPOINT_TYPES.has(r.source_type as EndpointType) || !LINK_ENDPOINT_TYPES.has(r.target_type as EndpointType)) continue;
    const a: EntityRef = { type: r.source_type as EndpointType, id: r.source_id, label: labelFor(r.source_type, r.source_id) };
    const b: EntityRef = { type: r.target_type as EndpointType, id: r.target_id, label: labelFor(r.target_type, r.target_id) };
    links.push({ a, b, relation: r.relation as InteractionRelation, note: r.note });
  }
  return links;
}

/** Profile for rule text-matching. Uses the RESOLVED life stage (an active IVF
 *  cycle beats stale intake) — parity with the retired life-event conflict path,
 *  which received ctx.profile post-resolveLifeStage. */
function deriveEvalProfile(): EvalProfile {
  const raw = getUserProfile();
  const resolved = resolveLifeStage(raw, getClinicalEvents());
  return {
    sex: raw?.sex ?? null,
    lifeStage: resolved.stage ?? raw?.life_stage ?? null,
    fertilityGoal: raw?.fertility_goal ?? null,
  };
}

/**
 * All interaction flags for the current user (Tier-1 asserted). Pass
 * `detectedPatternIds` to reuse an existing detection pass (e.g. from the
 * insights orchestration); omit to compute it here. Pass `profile` to reuse a
 * resolved profile (e.g. ctx.profile); omit to derive it here.
 *
 * `opts.extraTreatments` injects hypothetical treatments (Treatment Explorer —
 * a candidate not in treatment_records) into the evaluation; they participate
 * in every matcher exactly like an active treatment. `opts.extraContextText`
 * adds free text (dose/indication) to the rule-matching context.
 */
export function computeEntityFlags(
  detectedPatternIds?: string[],
  profile?: EvalProfile,
  opts?: { extraTreatments?: ActiveTreatment[]; extraContextText?: string[] },
): InteractionFlag[] {
  const catalog = new Map(getCatalog().map(c => [c.id, c]));
  const treatmentViews = getTreatments();
  const chapterViews = getChapters();

  const labelMap = new Map<string, string>();
  for (const t of treatmentViews) labelMap.set(`treatment_record:${t.id}`, t.label ?? t.catalog_name ?? "treatment");
  for (const c of chapterViews) labelMap.set(`health_chapter:${c.id}`, c.label);
  const labelFor = (type: string, id: string) => labelMap.get(`${type}:${id}`) ?? id;

  const treatments: ActiveTreatment[] = treatmentViews
    .filter(t => isActivelyTaken(t))
    .map(t => {
      const cat = t.catalog_id ? catalog.get(t.catalog_id) : undefined;
      const label = t.label ?? cat?.name ?? "treatment";
      // Label-inference fallback so a synonym-named treatment ("Spatone") still
      // matches class-scoped rules when its catalog class is null.
      const cls = t.class ?? cat?.class ?? inferTreatmentClass(label);
      return {
        id: t.id, label, type: t.type, class: cls, catalogId: t.catalog_id,
        flags: cat?.flags ?? [],
        defaultInteractions: cat?.default_interactions ?? [],
        isAntibiotic: ANTIBIOTIC_RE.test(`${cls ?? ""} ${label}`),
      };
    });

  const chapters: ChapterInput[] = chapterViews.map(ch => ({
    id: ch.id, domain: ch.domain, label: ch.label,
    allergen: ch.allergy?.allergen ?? null,
    avoidFlags: ch.allergy?.avoid_flags ?? [],
    sensitivities: (ch.infection?.sensitivities ?? []).map(s => ({
      antibiotic: s.antibiotic, sensitivityClass: s.sensitivity_class,
    })),
    // Resolved chapters stay out of the anticipatory-rule text (parity with the
    // retired active-only life-event path) but keep allergy/resistance matching.
    isActive: ch.status !== "resolved",
  }));

  const patternIds = detectedPatternIds ?? detectPatterns(buildClinicalContext()).map(p => p.id);

  return evaluateInteractions({
    treatments: opts?.extraTreatments?.length ? [...treatments, ...opts.extraTreatments] : treatments,
    chapters,
    rules: loadReviewedRules(),
    links: loadExplicitLinks(labelFor),
    profile: profile ?? deriveEvalProfile(),
    opts: { detectedPatternIds: patternIds, extraContextText: opts?.extraContextText },
  });
}

/**
 * Spine contraindications as ConflictHints for the insights seam — allergy /
 * DDI / resistance / explicit-link / curated-rule flags from the user's actual
 * treatments and chapters, profile-aware. The SOLE ConflictHint source since the
 * legacy life-event conflict path was retired (C5 rider).
 */
export function spineConflictHints(detectedPatternIds: string[], profile?: EvalProfile) {
  return interactionFlagsToConflictHints(computeEntityFlags(detectedPatternIds, profile));
}

/** Flags touching a given entity (either endpoint). The UI labels the OTHER side. */
export function flagsForEntity(flags: InteractionFlag[], type: EndpointType, id: string): InteractionFlag[] {
  return flags.filter(f => (f.a.type === type && f.a.id === id) || (f.b.type === type && f.b.id === id));
}
