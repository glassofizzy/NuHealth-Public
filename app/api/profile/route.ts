import { NextRequest, NextResponse } from "next/server";
import { getDb, getUserProfile } from "@/lib/db";
import { getClinicalEvents } from "@/lib/clinicalEvents";
import { resolveLifeStage } from "@/lib/lifeStage";

export async function GET() {
  const profile = getUserProfile();
  // Sprint U W4 — expose the resolved life_stage alongside the raw intake value
  // so the Settings UI can show "derived from your active IVF cycle".
  // C5: events come from the canonical union (chapters + ivf_cycles-derived).
  const resolved = resolveLifeStage(profile, getClinicalEvents());
  return NextResponse.json({
    profile,
    resolvedLifeStage: resolved.stage,
    lifeStageDerivedFrom: resolved.derivedFrom,
    lifeStageDerivationEventLabel: resolved.derivationEventLabel ?? null,
  });
}

// Field whitelist — order matches the INSERT column list below.
const FIELDS = [
  "sex", "birth_year", "ethnicity", "country_code", "latitude_band",
  "life_stage", "fertility_goal", "contraception", "cycle_regularity",
  "cycle_length_days", "period_heaviness", "family_history",
] as const;

export async function POST(req: NextRequest) {
  const body = await req.json() as Record<string, unknown>;
  const existing = getUserProfile() as Record<string, unknown> | null;

  // Merge: a field present in the body is written; an omitted field keeps its
  // current value, so a partial save (e.g. from a single Settings tab) never
  // wipes fields owned by another tab.
  const values = FIELDS.map(f =>
    (f in body ? body[f] : existing?.[f]) ?? null
  );

  getDb().prepare(`
    INSERT INTO user_profile
      (id, sex, birth_year, ethnicity, country_code, latitude_band,
       life_stage, fertility_goal, contraception, cycle_regularity,
       cycle_length_days, period_heaviness, family_history)
    VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sex               = excluded.sex,
      birth_year        = excluded.birth_year,
      ethnicity         = excluded.ethnicity,
      country_code      = excluded.country_code,
      latitude_band     = excluded.latitude_band,
      life_stage        = excluded.life_stage,
      fertility_goal    = excluded.fertility_goal,
      contraception     = excluded.contraception,
      cycle_regularity  = excluded.cycle_regularity,
      cycle_length_days = excluded.cycle_length_days,
      period_heaviness  = excluded.period_heaviness,
      family_history    = excluded.family_history
  `).run(...values);

  return NextResponse.json({ ok: true });
}
