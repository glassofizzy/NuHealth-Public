import { NextRequest, NextResponse } from "next/server";
import { getAppSettings, updateAppSettings, getActiveRetestTemplates, getActiveCorrelationTemplates } from "@/lib/db";
import {
  SYSTEM_PROMPT,
  PER_PATTERN_PROMPT,
  CROSS_SYSTEM_PROMPT,
  CROSS_SYSTEM_DERIVED_PROMPT,
  ACTION_PROMPT,
  CRITIC_PROMPT,
  JUDGE_PROMPT,
  DEFAULT_FRESHNESS_PROMPT_BLOCK,
  DEFAULT_TEMPORAL_COMPATIBILITY_PROMPT_BLOCK,
} from "@/lib/insights";
import { RESEARCH_PROMPT, EVALUATOR_PROMPT } from "@/lib/discovery/prompts";
import { EXPLORER_RESEARCH_PROMPT, EXPLORER_EVALUATOR_PROMPT } from "@/lib/treatmentExplorerPrompts";
import { DRUG_LIBRARY_PROMPT } from "@/lib/drugLibraryEnrich";
import { PROCEDURE_LIBRARY_PROMPT } from "@/lib/procedureLibraryEnrich";
import { ENRICH_SYSTEM } from "@/lib/biomarkerEnrich";
import { RETEST_DEFAULT_TEMPLATES } from "@/lib/retestEngine";
import { CORRELATION_DEFAULT_TEMPLATES } from "@/lib/correlationEngine";
import { isLLMEnabled } from "@/lib/aiProvider";

export async function GET() {
  const s = getAppSettings();
  return NextResponse.json({
    insightsPrompt: s.insights_prompt,
    enrichPrompt: s.enrich_prompt,
    insightsDefault: SYSTEM_PROMPT,
    enrichDefault: ENRICH_SYSTEM,
    retestTemplates: getActiveRetestTemplates(),
    correlationTemplates: getActiveCorrelationTemplates(),
    retestDefault: RETEST_DEFAULT_TEMPLATES,
    correlationDefault: CORRELATION_DEFAULT_TEMPLATES,
    freshnessPrompt: s.freshness_prompt_addition,
    temporalCompatibilityPrompt: s.temporal_compatibility_prompt_addition,
    freshnessDefault: DEFAULT_FRESHNESS_PROMPT_BLOCK,
    temporalCompatibilityDefault: DEFAULT_TEMPORAL_COMPATIBILITY_PROMPT_BLOCK,
    perPatternPrompt: s.per_pattern_prompt,
    crossSystemPrompt: s.cross_system_prompt,
    crossSystemDerivedPrompt: s.cross_system_derived_prompt,
    actionPrompt: s.action_prompt,
    criticPrompt: s.critic_prompt,
    judgePrompt: s.judge_prompt,
    discoveryResearchPrompt: s.discovery_research_prompt,
    discoveryEvaluatorPrompt: s.discovery_evaluator_prompt,
    treatmentExplorerResearchPrompt: s.treatment_explorer_research_prompt,
    treatmentExplorerEvaluatorPrompt: s.treatment_explorer_evaluator_prompt,
    drugLibraryPrompt: s.drug_library_prompt,
    procedureLibraryPrompt: s.procedure_library_prompt,
    perPatternDefault: PER_PATTERN_PROMPT,
    crossSystemDefault: CROSS_SYSTEM_PROMPT,
    crossSystemDerivedDefault: CROSS_SYSTEM_DERIVED_PROMPT,
    actionDefault: ACTION_PROMPT,
    criticDefault: CRITIC_PROMPT,
    judgeDefault: JUDGE_PROMPT,
    discoveryResearchDefault: RESEARCH_PROMPT,
    discoveryEvaluatorDefault: EVALUATOR_PROMPT,
    treatmentExplorerResearchDefault: EXPLORER_RESEARCH_PROMPT,
    treatmentExplorerEvaluatorDefault: EXPLORER_EVALUATOR_PROMPT,
    drugLibraryDefault: DRUG_LIBRARY_PROMPT,
    procedureLibraryDefault: PROCEDURE_LIBRARY_PROMPT,
    llmEnabled: isLLMEnabled(),
    traceEnabled: s.trace_insights_enabled ?? 0,
  });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json() as {
    insightsPrompt?: string | null;
    enrichPrompt?: string | null;
    retestTemplates?: string | null;
    correlationTemplates?: string | null;
    freshnessPrompt?: string | null;
    temporalCompatibilityPrompt?: string | null;
    perPatternPrompt?: string | null;
    crossSystemPrompt?: string | null;
    crossSystemDerivedPrompt?: string | null;
    actionPrompt?: string | null;
    criticPrompt?: string | null;
    judgePrompt?: string | null;
    discoveryResearchPrompt?: string | null;
    discoveryEvaluatorPrompt?: string | null;
    treatmentExplorerResearchPrompt?: string | null;
    treatmentExplorerEvaluatorPrompt?: string | null;
    drugLibraryPrompt?: string | null;
    procedureLibraryPrompt?: string | null;
    traceEnabled?: number | null;
  };

  const fields: Parameters<typeof updateAppSettings>[0] = {};
  if ("insightsPrompt" in body) fields.insights_prompt = body.insightsPrompt ?? null;
  if ("enrichPrompt" in body) fields.enrich_prompt = body.enrichPrompt ?? null;
  if ("retestTemplates" in body) fields.retest_templates = body.retestTemplates ?? null;
  if ("correlationTemplates" in body) fields.correlation_templates = body.correlationTemplates ?? null;
  if ("freshnessPrompt" in body) fields.freshness_prompt_addition = body.freshnessPrompt ?? null;
  if ("temporalCompatibilityPrompt" in body) fields.temporal_compatibility_prompt_addition = body.temporalCompatibilityPrompt ?? null;
  if ("perPatternPrompt" in body) fields.per_pattern_prompt = body.perPatternPrompt ?? null;
  if ("crossSystemPrompt" in body) fields.cross_system_prompt = body.crossSystemPrompt ?? null;
  if ("crossSystemDerivedPrompt" in body) fields.cross_system_derived_prompt = body.crossSystemDerivedPrompt ?? null;
  if ("actionPrompt" in body) fields.action_prompt = body.actionPrompt ?? null;
  if ("criticPrompt" in body) fields.critic_prompt = body.criticPrompt ?? null;
  if ("judgePrompt" in body) fields.judge_prompt = body.judgePrompt ?? null;
  if ("discoveryResearchPrompt" in body) fields.discovery_research_prompt = body.discoveryResearchPrompt ?? null;
  if ("discoveryEvaluatorPrompt" in body) fields.discovery_evaluator_prompt = body.discoveryEvaluatorPrompt ?? null;
  if ("treatmentExplorerResearchPrompt" in body) fields.treatment_explorer_research_prompt = body.treatmentExplorerResearchPrompt ?? null;
  if ("treatmentExplorerEvaluatorPrompt" in body) fields.treatment_explorer_evaluator_prompt = body.treatmentExplorerEvaluatorPrompt ?? null;
  if ("drugLibraryPrompt" in body) fields.drug_library_prompt = body.drugLibraryPrompt ?? null;
  if ("procedureLibraryPrompt" in body) fields.procedure_library_prompt = body.procedureLibraryPrompt ?? null;
  if ("traceEnabled" in body) fields.trace_insights_enabled = body.traceEnabled ?? 0;

  updateAppSettings(fields);
  return NextResponse.json({ ok: true });
}
