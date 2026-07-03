import "server-only";
import { getDb } from "./db";
import type { InteractionRule } from "./interactionTypes";

/**
 * Workstream A — DB loader for the curated interaction rules. The life-event
 * bridge (`detectConflictsViaEngine`) was retired with C5; the spine assembly
 * lives in lib/interactionFlagsService.ts. Keeping the DB reads here keeps
 * `interactionEngine.ts` a pure function.
 */

interface RuleRow {
  id: string; scope_type: InteractionRule["scope_type"]; scope_value: string | null;
  trigger_pattern: string | null; severity: InteractionRule["severity"]; flags: string;
  description: string | null; advisory_subject: string | null; requires_active: number;
  source: InteractionRule["source"]; reviewed: number;
}

/** Curated rules only (`reviewed=1`) — unreviewed LLM seeds never evaluate at runtime. */
export function loadReviewedRules(): InteractionRule[] {
  const rows = getDb().prepare(
    "SELECT id, scope_type, scope_value, trigger_pattern, severity, flags, description, advisory_subject, requires_active, source, reviewed FROM interaction_rules WHERE reviewed = 1",
  ).all() as RuleRow[];
  return rows.map(r => ({
    id: r.id, scope_type: r.scope_type, scope_value: r.scope_value, trigger_pattern: r.trigger_pattern,
    severity: r.severity, flags: safeJsonArray(r.flags), description: r.description,
    advisory_subject: r.advisory_subject, requires_active: (r.requires_active ? 1 : 0) as 0 | 1,
    source: r.source, reviewed: 1,
  }));
}

function safeJsonArray(s: string | null): string[] {
  if (!s) return [];
  try { const v = JSON.parse(s); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}

