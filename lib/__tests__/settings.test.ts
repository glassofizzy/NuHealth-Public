/**
 * Sprint L — AI Prompt Settings CMS (app_settings singleton).
 * Uses the shared test DB (/tmp/tide-test.db via TEST_DB_PATH).
 * Each test resets the singleton row to the null (built-in) state.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { getDb, getAppSettings, updateAppSettings } from "../db";
import { getActiveInsightsPrompt, SYSTEM_PROMPT } from "../insights";
import { getActiveEnrichPrompt, ENRICH_SYSTEM } from "../biomarkerEnrich";

function resetSettings() {
  const db = getDb();
  db.prepare("INSERT OR IGNORE INTO app_settings (id) VALUES ('default')").run();
  db.prepare("UPDATE app_settings SET insights_prompt = NULL, enrich_prompt = NULL, trace_insights_enabled = NULL WHERE id = 'default'").run();
}

describe("Sprint L — app_settings", () => {
  beforeEach(resetSettings);

  it("T-K-1: default state — both prompts null", () => {
    expect(getAppSettings()).toEqual({ insights_prompt: null, enrich_prompt: null, freshness_prompt_addition: null, temporal_compatibility_prompt_addition: null, per_pattern_prompt: null, cross_system_prompt: null, cross_system_derived_prompt: null, action_prompt: null, critic_prompt: null, judge_prompt: null, discovery_research_prompt: null, discovery_evaluator_prompt: null, treatment_explorer_research_prompt: null, treatment_explorer_evaluator_prompt: null, drug_library_prompt: null, procedure_library_prompt: null, trace_insights_enabled: null });
  });

  it("T-K-2: save custom insights prompt", () => {
    updateAppSettings({ insights_prompt: "my custom prompt" });
    expect(getAppSettings().insights_prompt).toBe("my custom prompt");
  });

  it("T-K-3: reset insights prompt → null", () => {
    updateAppSettings({ insights_prompt: "something" });
    updateAppSettings({ insights_prompt: null });
    expect(getAppSettings().insights_prompt).toBeNull();
  });

  it("T-K-4: empty/whitespace string treated as null", () => {
    updateAppSettings({ insights_prompt: "   " });
    expect(getAppSettings().insights_prompt).toBeNull();
  });

  it("T-K-5: getActiveInsightsPrompt() returns SYSTEM_PROMPT when DB null", () => {
    expect(getActiveInsightsPrompt()).toBe(SYSTEM_PROMPT);
  });

  it("T-K-6: getActiveInsightsPrompt() returns custom when set", () => {
    updateAppSettings({ insights_prompt: "my custom prompt" });
    expect(getActiveInsightsPrompt()).toBe("my custom prompt");
  });

  it("T-K-7: getActiveEnrichPrompt() returns ENRICH_SYSTEM when null", () => {
    expect(getActiveEnrichPrompt()).toBe(ENRICH_SYSTEM);
  });

  it("T-K-8: getActiveEnrichPrompt() returns custom when set", () => {
    updateAppSettings({ enrich_prompt: "my enrich prompt" });
    expect(getActiveEnrichPrompt()).toBe("my enrich prompt");
  });

  it("T-K-9: getAppSettings() is idempotent when the singleton row is missing", () => {
    getDb().prepare("DELETE FROM app_settings WHERE id = 'default'").run();
    expect(getAppSettings()).toEqual({ insights_prompt: null, enrich_prompt: null, freshness_prompt_addition: null, temporal_compatibility_prompt_addition: null, per_pattern_prompt: null, cross_system_prompt: null, cross_system_derived_prompt: null, action_prompt: null, critic_prompt: null, judge_prompt: null, discovery_research_prompt: null, discovery_evaluator_prompt: null, treatment_explorer_research_prompt: null, treatment_explorer_evaluator_prompt: null, drug_library_prompt: null, procedure_library_prompt: null, trace_insights_enabled: null });
  });

  it("T-K-10: saving one prompt does not overwrite the other", () => {
    updateAppSettings({ insights_prompt: "ins" });
    updateAppSettings({ enrich_prompt: "enr" });
    const s = getAppSettings();
    expect(s.insights_prompt).toBe("ins");
    expect(s.enrich_prompt).toBe("enr");
  });
});
