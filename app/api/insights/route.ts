import { NextRequest, NextResponse } from "next/server";
import { getCachedInsights, generateReportInsights, type BiomarkerTile } from "@/lib/insights";
import { blendExploratory } from "@/lib/discovery/blend";
import { isLLMEnabled, isClaudeEnabled, GeminiAuthError } from "@/lib/aiProvider";
import { getLatestResults, getBiomarkers, resolveRanges, getUserProfile, getFreshnessWindowsOverride } from "@/lib/db";
import { computeFreshness, resolveWindows, isVolatilityClass } from "@/lib/freshness";

function buildBiomarkerMap(): Record<string, BiomarkerTile> {
  const latestResults = getLatestResults();
  const biomarkers    = getBiomarkers();
  const descMap       = Object.fromEntries(biomarkers.map(b => [b.id, b.description]));
  const profile       = getUserProfile();
  const userSex       = profile?.sex ?? null;
  const userAge       = profile?.birth_year ? new Date().getFullYear() - profile.birth_year : null;
  const windows       = resolveWindows(getFreshnessWindowsOverride());
  const today         = new Date().toISOString().slice(0, 10);

  const map: Record<string, BiomarkerTile> = {};
  for (const r of latestResults) {
    const range = r.status === "atrisk"
      ? resolveRanges(r.biomarker_id, r.cycle_phase ?? null, null, userSex, userAge)
      : null;
    const cls = isVolatilityClass(r.volatility_class) ? r.volatility_class : null;
    map[r.biomarker_id] = {
      name:          r.biomarker_name,
      value:         r.value,
      unit:          r.unit,
      status:        r.status,
      direction:     r.status !== "atrisk" ? null : (r.lab_flag === "L" ? "low" : "high"),
      qualitative:   r.qualitative_result,
      valueOperator: r.value_operator,
      description:   descMap[r.biomarker_id] ?? null,
      refMax:        range?.ref_max ?? null,
      freshnessScore: computeFreshness(cls, r.report_date, today, windows),
      asOfDate:      r.report_date,
    };
  }
  return map;
}

export async function GET(req: NextRequest) {
  const reportId = req.nextUrl.searchParams.get("reportId");
  if (!reportId) return NextResponse.json({ error: "reportId required" }, { status: 400 });
  const { insights, generatedAt } = getCachedInsights(reportId);
  const biomarkerMap = buildBiomarkerMap();
  // Read-time blend of Tier-2 exploratory hypotheses (Workstream G).
  const blended = insights ? blendExploratory(insights) : insights;
  return NextResponse.json({ insights: blended, biomarkerMap, generatedAt });
}

export async function POST(req: NextRequest) {
  const { reportId, forceClaude } = await req.json() as { reportId: string; forceClaude?: boolean };
  if (!reportId) return NextResponse.json({ error: "reportId required" }, { status: 400 });
  if (!isLLMEnabled()) {
    return NextResponse.json({ error: "No LLM provider configured (set GOOGLE_CLOUD_PROJECT or ANTHROPIC_API_KEY)" }, { status: 503 });
  }
  try {
    const generatedAt  = new Date().toISOString();
    const result       = await generateReportInsights(reportId, forceClaude);
    const biomarkerMap = buildBiomarkerMap();
    if (result.ok) {
      return NextResponse.json({ insights: blendExploratory(result.output), biomarkerMap, generatedAt });
    }
    return NextResponse.json({
      insights: null,
      failureStage: result.stage,
      failureReason: result.reason,
      biomarkerMap,
    });
  } catch (err) {
    if (err instanceof GeminiAuthError) {
      return NextResponse.json({
        geminiAuthError: true,
        claudeAvailable: isClaudeEnabled(),
        insights: null,
      });
    }
    return NextResponse.json({ error: "Generation failed" }, { status: 500 });
  }
}
