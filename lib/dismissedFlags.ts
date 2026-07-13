import "server-only";
import { getDb } from "./db";
import type { InteractionFlag } from "./interactionTypes";

/**
 * Per-user dismissal of interaction/contraindication flags that don't apply.
 *
 * Flags are stateless — recomputed every request with a stable, deterministic id
 * (`${source}:${edgeKey(a,b,relation)}`). A dismissal is stored by that `flag_id`
 * and applied as a PRESENTATION-ONLY mark via `markDismissed`: the drawer banner
 * and the row "!" hide, but `computeEntityFlags`/`spineConflictHints` (discovery,
 * insights) are untouched — the engine still treats the contraindication as real.
 * Reversible via `restoreFlag`. Single-user app → no user key.
 */

export interface DismissedFlagRow {
  flag_id: string;
  rule_id: string | null;
  reason: string | null;
  dismissed_at: string;
}

/** The set of dismissed flag ids — loaded once per request at the UI seam. */
export function getDismissedFlagIds(): Set<string> {
  const rows = getDb().prepare("SELECT flag_id FROM dismissed_flags").all() as { flag_id: string }[];
  return new Set(rows.map(r => r.flag_id));
}

/** Full dismissed rows (newest first) — for a future audit/settings view. */
export function getDismissedFlags(): DismissedFlagRow[] {
  return getDb().prepare("SELECT flag_id, rule_id, reason, dismissed_at FROM dismissed_flags ORDER BY dismissed_at DESC").all() as DismissedFlagRow[];
}

export function dismissFlag(flagId: string, ruleId?: string | null, reason?: string | null): { ok: boolean } {
  if (!flagId?.trim()) return { ok: false };
  getDb().prepare(
    "INSERT OR REPLACE INTO dismissed_flags (flag_id, rule_id, reason, dismissed_at) VALUES (?, ?, ?, datetime('now'))",
  ).run(flagId, ruleId ?? null, reason?.trim() || null);
  return { ok: true };
}

export function restoreFlag(flagId: string): { ok: boolean } {
  const info = getDb().prepare("DELETE FROM dismissed_flags WHERE flag_id = ?").run(flagId);
  return { ok: info.changes > 0 };
}

/** Marks (does NOT remove) flags whose id is dismissed, for the UI to hide/collapse. */
export function markDismissed(flags: InteractionFlag[], ids?: Set<string>): InteractionFlag[] {
  const dismissed = ids ?? getDismissedFlagIds();
  if (dismissed.size === 0) return flags;
  return flags.map(f => (dismissed.has(f.id) ? { ...f, dismissed: true } : f));
}
