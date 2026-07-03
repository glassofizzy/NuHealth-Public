import "server-only";
import { v4 as uuid } from "uuid";
import { getDb } from "./db";
import type { EndpointType } from "./interactionTypes";
import type {
  ExploratoryInsight, DiscoveryKind, DiscoveryRelation, EvidenceTier, AssocStrength,
} from "./discovery/types";

// Workstream G — persistence for the Tier-2 exploratory set. UNIQUE(edge_key) makes
// re-runs idempotent (upsert); the claim_key index backs semantic dedup. Rows blend
// into the unified cards at read time and never render as red flags.

interface Row {
  id: string; edge_key: string; claim_key: string | null;
  a_type: string; a_id: string; a_label: string;
  b_type: string; b_id: string; b_label: string;
  relation: string; kind: string; hypothesis: string;
  evidence: string | null; assoc_strength: string | null; assoc_note: string | null;
  citation_source: string | null; citation_detail: string | null;
  theme_key: string | null; status: string;
}

function hydrate(r: Row): ExploratoryInsight {
  return {
    id: r.id,
    edgeKey: r.edge_key,
    claimKey: r.claim_key ?? "",
    a: { type: r.a_type as EndpointType, id: r.a_id, label: r.a_label },
    b: { type: r.b_type as EndpointType, id: r.b_id, label: r.b_label },
    relation: r.relation as DiscoveryRelation,
    kind: r.kind as DiscoveryKind,
    hypothesis: r.hypothesis,
    evidence: (r.evidence ?? "preliminary") as EvidenceTier,
    association: { strength: (r.assoc_strength ?? "not_applicable") as AssocStrength, note: r.assoc_note ?? "" },
    citation: { source: (r.citation_source ?? "other") as ExploratoryInsight["citation"]["source"], detail: r.citation_detail ?? "" },
    themeKey: r.theme_key,
  };
}

/** Upsert by edge_key — idempotent re-runs; keeps the row id + created_at + status. */
export function upsertExploratory(ins: ExploratoryInsight, generationId: string): void {
  getDb().prepare(`
    INSERT INTO exploratory_insights
      (id, edge_key, claim_key, a_type, a_id, a_label, b_type, b_id, b_label,
       relation, kind, hypothesis, evidence, assoc_strength, assoc_note,
       citation_source, citation_detail, theme_key, generation_id, updated_at)
    VALUES (@id, @edge_key, @claim_key, @a_type, @a_id, @a_label, @b_type, @b_id, @b_label,
       @relation, @kind, @hypothesis, @evidence, @assoc_strength, @assoc_note,
       @citation_source, @citation_detail, @theme_key, @generation_id, datetime('now'))
    ON CONFLICT(edge_key) DO UPDATE SET
      claim_key=@claim_key, a_label=@a_label, b_label=@b_label, relation=@relation, kind=@kind,
      hypothesis=@hypothesis, evidence=@evidence, assoc_strength=@assoc_strength, assoc_note=@assoc_note,
      citation_source=@citation_source, citation_detail=@citation_detail, theme_key=@theme_key,
      generation_id=@generation_id, updated_at=datetime('now')
  `).run({
    id: uuid(), edge_key: ins.edgeKey, claim_key: ins.claimKey || null,
    a_type: ins.a.type, a_id: ins.a.id, a_label: ins.a.label,
    b_type: ins.b.type, b_id: ins.b.id, b_label: ins.b.label,
    relation: ins.relation, kind: ins.kind, hypothesis: ins.hypothesis,
    evidence: ins.evidence, assoc_strength: ins.association.strength, assoc_note: ins.association.note,
    citation_source: ins.citation.source, citation_detail: ins.citation.detail,
    theme_key: ins.themeKey, generation_id: generationId,
  });
}

/** Visible exploratory insights, newest first — the blend input. */
export function getVisibleExploratory(): ExploratoryInsight[] {
  const rows = getDb().prepare(
    "SELECT * FROM exploratory_insights WHERE status = 'visible' ORDER BY updated_at DESC",
  ).all() as Row[];
  return rows.map(hydrate);
}

/** Every stored edge_key + its endpoints — lets the caller compute prune targets. */
export function getExploratoryEndpoints(): Array<{ edgeKey: string; aType: string; aId: string; bType: string; bId: string }> {
  const rows = getDb().prepare(
    "SELECT edge_key, a_type, a_id, b_type, b_id FROM exploratory_insights",
  ).all() as Array<{ edge_key: string; a_type: string; a_id: string; b_type: string; b_id: string }>;
  return rows.map(r => ({ edgeKey: r.edge_key, aType: r.a_type, aId: r.a_id, bType: r.b_type, bId: r.b_id }));
}

/** Prune rows now covered by Tier-1 or referencing a vanished endpoint. */
export function deleteExploratoryByEdgeKeys(edgeKeys: string[]): number {
  if (edgeKeys.length === 0) return 0;
  const db = getDb();
  const stmt = db.prepare("DELETE FROM exploratory_insights WHERE edge_key = ?");
  let n = 0;
  db.transaction(() => { for (const k of edgeKeys) n += stmt.run(k).changes; })();
  return n;
}

export function countExploratory(): number {
  return (getDb().prepare("SELECT COUNT(*) AS n FROM exploratory_insights").get() as { n: number }).n;
}

/**
 * G3 compounding bridge — write a high-confidence safety discovery to interaction_rules
 * as reviewed=0 (source='llm'), scoped to the treatment's catalog id. It does NOT
 * evaluate at runtime (the engine only reads reviewed=1) until a human curates it in
 * the Treatment Library CMS. Idempotent per (catalogId, trigger). Returns the row id, or
 * null if nothing was written.
 */
export function writeBridgeRule(args: {
  catalogId: string; triggerPattern: string;
  severity: "contra" | "warning" | "caution"; description: string;
}): string | null {
  const trigger = args.triggerPattern.trim().toLowerCase();
  if (!args.catalogId || !trigger) return null;
  const slug = trigger.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  const id = `disc_${args.catalogId}_${slug}`;
  getDb().prepare(`
    INSERT OR IGNORE INTO interaction_rules
      (id, scope_type, scope_value, trigger_pattern, severity, flags, description, advisory_subject, requires_active, source, reviewed)
    VALUES (?, 'catalog_id', ?, ?, ?, '[]', ?, NULL, 1, 'llm', 0)
  `).run(id, args.catalogId, trigger, args.severity, args.description.slice(0, 400));
  return id;
}
