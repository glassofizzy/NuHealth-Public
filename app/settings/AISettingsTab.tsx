"use client";

import { useEffect, useState } from "react";

const SOFT_LIMIT = 3000;

const INSIGHTS_REQUIRED = ["summary", "flags", "observation", "severity", "patterns", "disclaimer"];
const SEVERITY_ENUMS = ["high", "moderate", "context"];
const CATEGORY_IDS = [
  "biometrics", "heart", "metabolic", "blood", "inflammation", "liver",
  "kidney", "vitamins", "hormones", "cancer", "urine",
];

const pretty = (o: unknown) => JSON.stringify(o, null, 2);

interface SettingsResponse {
  insightsPrompt: string | null;
  enrichPrompt: string | null;
  insightsDefault: string;
  enrichDefault: string;
  retestTemplates: Record<string, string> | null;
  correlationTemplates: Record<string, string> | null;
  retestDefault: Record<string, string>;
  correlationDefault: Record<string, string>;
  freshnessPrompt: string | null;
  temporalCompatibilityPrompt: string | null;
  freshnessDefault: string;
  temporalCompatibilityDefault: string;
  perPatternPrompt: string | null;
  crossSystemPrompt: string | null;
  crossSystemDerivedPrompt: string | null;
  actionPrompt: string | null;
  criticPrompt: string | null;
  judgePrompt: string | null;
  discoveryResearchPrompt: string | null;
  discoveryEvaluatorPrompt: string | null;
  treatmentExplorerResearchPrompt: string | null;
  treatmentExplorerEvaluatorPrompt: string | null;
  drugLibraryPrompt: string | null;
  procedureLibraryPrompt: string | null;
  perPatternDefault: string;
  crossSystemDefault: string;
  crossSystemDerivedDefault: string;
  actionDefault: string;
  criticDefault: string;
  judgeDefault: string;
  discoveryResearchDefault: string;
  discoveryEvaluatorDefault: string;
  treatmentExplorerResearchDefault: string;
  treatmentExplorerEvaluatorDefault: string;
  drugLibraryDefault: string;
  procedureLibraryDefault: string;
  llmEnabled: boolean;
  traceEnabled: number;
}

const EMPTY_VAL = {
  insights: "", enrich: "", retest: "", correlation: "",
  freshness: "", temporal: "",
  perPattern: "", crossSystem: "", crossSystemDerived: "", action: "", critic: "", judge: "",
  discoveryResearch: "", discoveryEvaluator: "",
  explorerResearch: "", explorerEvaluator: "",
  drugLibrary: "", procedureLibrary: "",
};

export default function AISettingsTab({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [base, setBase] = useState(EMPTY_VAL);
  const [val, setVal] = useState(EMPTY_VAL);
  const [traceEnabled, setTraceEnabled] = useState(0);
  const [traceBase, setTraceBase] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/settings").then(r => r.json()).then((d: SettingsResponse) => {
      setData(d);
      const init = {
        insights: d.insightsPrompt ?? d.insightsDefault,
        enrich: d.enrichPrompt ?? d.enrichDefault,
        retest: pretty(d.retestTemplates ?? d.retestDefault),
        correlation: pretty(d.correlationTemplates ?? d.correlationDefault),
        freshness: d.freshnessPrompt ?? d.freshnessDefault,
        temporal: d.temporalCompatibilityPrompt ?? d.temporalCompatibilityDefault,
        perPattern: d.perPatternPrompt ?? d.perPatternDefault,
        crossSystem: d.crossSystemPrompt ?? d.crossSystemDefault,
        crossSystemDerived: d.crossSystemDerivedPrompt ?? d.crossSystemDerivedDefault,
        action: d.actionPrompt ?? d.actionDefault,
        critic: d.criticPrompt ?? d.criticDefault,
        judge: d.judgePrompt ?? d.judgeDefault,
        discoveryResearch: d.discoveryResearchPrompt ?? d.discoveryResearchDefault,
        discoveryEvaluator: d.discoveryEvaluatorPrompt ?? d.discoveryEvaluatorDefault,
        explorerResearch: d.treatmentExplorerResearchPrompt ?? d.treatmentExplorerResearchDefault,
        explorerEvaluator: d.treatmentExplorerEvaluatorPrompt ?? d.treatmentExplorerEvaluatorDefault,
        drugLibrary: d.drugLibraryPrompt ?? d.drugLibraryDefault,
        procedureLibrary: d.procedureLibraryPrompt ?? d.procedureLibraryDefault,
      };
      setBase(init); setVal(init);
      setTraceEnabled(d.traceEnabled ?? 0); setTraceBase(d.traceEnabled ?? 0);
    });
  }, []);

  const dirty = (["insights", "enrich", "retest", "correlation", "freshness", "temporal",
    "perPattern", "crossSystem", "crossSystemDerived", "action", "critic", "judge", "discoveryResearch", "discoveryEvaluator",
    "explorerResearch", "explorerEvaluator", "drugLibrary", "procedureLibrary"] as const).some(k => val[k] !== base[k])
    || traceEnabled !== traceBase;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  async function save() {
    if (!data) return;
    setSaving(true);
    const toStored = (v: string, def: string) => (v.trim() === "" || v === def ? null : v);
    const body = {
      insightsPrompt: toStored(val.insights, data.insightsDefault),
      enrichPrompt: toStored(val.enrich, data.enrichDefault),
      retestTemplates: toStored(val.retest, pretty(data.retestDefault)),
      correlationTemplates: toStored(val.correlation, pretty(data.correlationDefault)),
      freshnessPrompt: toStored(val.freshness, data.freshnessDefault),
      temporalCompatibilityPrompt: toStored(val.temporal, data.temporalCompatibilityDefault),
      perPatternPrompt: toStored(val.perPattern, data.perPatternDefault),
      crossSystemPrompt: toStored(val.crossSystem, data.crossSystemDefault),
      crossSystemDerivedPrompt: toStored(val.crossSystemDerived, data.crossSystemDerivedDefault),
      actionPrompt: toStored(val.action, data.actionDefault),
      criticPrompt: toStored(val.critic, data.criticDefault),
      judgePrompt: toStored(val.judge, data.judgeDefault),
      discoveryResearchPrompt: toStored(val.discoveryResearch, data.discoveryResearchDefault),
      discoveryEvaluatorPrompt: toStored(val.discoveryEvaluator, data.discoveryEvaluatorDefault),
      treatmentExplorerResearchPrompt: toStored(val.explorerResearch, data.treatmentExplorerResearchDefault),
      treatmentExplorerEvaluatorPrompt: toStored(val.explorerEvaluator, data.treatmentExplorerEvaluatorDefault),
      drugLibraryPrompt: toStored(val.drugLibrary, data.drugLibraryDefault),
      procedureLibraryPrompt: toStored(val.procedureLibrary, data.procedureLibraryDefault),
      traceEnabled: traceEnabled,
    };
    await fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const next = {
      insights: body.insightsPrompt ?? data.insightsDefault,
      enrich: body.enrichPrompt ?? data.enrichDefault,
      retest: body.retestTemplates ?? pretty(data.retestDefault),
      correlation: body.correlationTemplates ?? pretty(data.correlationDefault),
      freshness: body.freshnessPrompt ?? data.freshnessDefault,
      temporal: body.temporalCompatibilityPrompt ?? data.temporalCompatibilityDefault,
      perPattern: body.perPatternPrompt ?? data.perPatternDefault,
      crossSystem: body.crossSystemPrompt ?? data.crossSystemDefault,
      crossSystemDerived: body.crossSystemDerivedPrompt ?? data.crossSystemDerivedDefault,
      action: body.actionPrompt ?? data.actionDefault,
      critic: body.criticPrompt ?? data.criticDefault,
      judge: body.judgePrompt ?? data.judgeDefault,
      discoveryResearch: body.discoveryResearchPrompt ?? data.discoveryResearchDefault,
      discoveryEvaluator: body.discoveryEvaluatorPrompt ?? data.discoveryEvaluatorDefault,
      explorerResearch: body.treatmentExplorerResearchPrompt ?? data.treatmentExplorerResearchDefault,
      explorerEvaluator: body.treatmentExplorerEvaluatorPrompt ?? data.treatmentExplorerEvaluatorDefault,
      drugLibrary: body.drugLibraryPrompt ?? data.drugLibraryDefault,
      procedureLibrary: body.procedureLibraryPrompt ?? data.procedureLibraryDefault,
    };
    setVal(next); setBase(next);
    setTraceBase(traceEnabled);
    setSaving(false); setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  if (!data) return <div className="card" style={{ maxWidth: 760 }}>Loading…</div>;

  const jsonWarnings = (v: string) => {
    try { JSON.parse(v); return []; } catch { return ["Invalid JSON — will fall back to built-in defaults"]; }
  };
  const insightsWarnings = [
    ...INSIGHTS_REQUIRED.filter(s => !val.insights.includes(s)).map(s => `Missing "${s}"`),
    ...(SEVERITY_ENUMS.every(s => val.insights.includes(s)) ? [] : ['Missing severity values']),
  ];
  const enrichWarnings = CATEGORY_IDS.filter(c => !val.enrich.includes(c)).map(c => `Missing category "${c}"`);

  return (
    <div style={{ maxWidth: 760, display: "flex", flexDirection: "column", gap: 20 }}>
      {!data.llmEnabled && (
        <div className="card" style={{ fontSize: 13, color: "var(--ink-2)" }}>
          No LLM provider is configured (set <code>GOOGLE_CLOUD_PROJECT</code> or <code>ANTHROPIC_API_KEY</code>).
          You can still edit prompts and templates here — they apply once a provider is available.
        </div>
      )}

      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>AI prompts &amp; insight templates</div>
        <div style={{ fontSize: 13, color: "var(--ink-3)", lineHeight: 1.5 }}>
          Customise the LLM system prompts and the rule-based card copy. Blank or unchanged = built-in default.
          Prompt changes apply to <strong>new</strong> generations only. You are responsible for clinical accuracy.
        </div>
      </div>

      <Editor label="Stage 1 — Pattern narrator (full prompt)" value={val.perPattern} rows={18}
        onChange={v => setVal(s => ({ ...s, perPattern: v }))}
        onReset={() => setVal(s => ({ ...s, perPattern: data.perPatternDefault }))}
        isCustom={val.perPattern !== data.perPatternDefault} warnings={[]} />

      <Editor label="Freshness rules (injected into Stage 1)" value={val.freshness} rows={10}
        onChange={v => setVal(s => ({ ...s, freshness: v }))}
        onReset={() => setVal(s => ({ ...s, freshness: data.freshnessDefault }))}
        isCustom={val.freshness !== data.freshnessDefault} warnings={[]} />

      <Editor label="Stage 2 — Cross-system synthesizer (full prompt)" value={val.crossSystem} rows={18}
        onChange={v => setVal(s => ({ ...s, crossSystem: v }))}
        onReset={() => setVal(s => ({ ...s, crossSystem: data.crossSystemDefault }))}
        isCustom={val.crossSystem !== data.crossSystemDefault} warnings={[]} />

      <Editor label="Stage 2 — Mechanical readouts (correlations / guardrails / systemNav)" value={val.crossSystemDerived} rows={14}
        onChange={v => setVal(s => ({ ...s, crossSystemDerived: v }))}
        onReset={() => setVal(s => ({ ...s, crossSystemDerived: data.crossSystemDerivedDefault }))}
        isCustom={val.crossSystemDerived !== data.crossSystemDerivedDefault} warnings={[]} />

      <Editor label="Temporal compatibility rules (injected into Stage 2)" value={val.temporal} rows={8}
        onChange={v => setVal(s => ({ ...s, temporal: v }))}
        onReset={() => setVal(s => ({ ...s, temporal: data.temporalCompatibilityDefault }))}
        isCustom={val.temporal !== data.temporalCompatibilityDefault} warnings={[]} />

      <Editor label="Stage 3 — Action planner (full prompt)" value={val.action} rows={18}
        onChange={v => setVal(s => ({ ...s, action: v }))}
        onReset={() => setVal(s => ({ ...s, action: data.actionDefault }))}
        isCustom={val.action !== data.actionDefault} warnings={[]} />

      <Editor label="Stage 4 — Clinical critic (full prompt)" value={val.critic} rows={14}
        onChange={v => setVal(s => ({ ...s, critic: v }))}
        onReset={() => setVal(s => ({ ...s, critic: data.criticDefault }))}
        isCustom={val.critic !== data.criticDefault} warnings={[]} />

      <Editor label="Stage 6 — Insight judge (full prompt)" value={val.judge} rows={16}
        onChange={v => setVal(s => ({ ...s, judge: v }))}
        onReset={() => setVal(s => ({ ...s, judge: data.judgeDefault }))}
        isCustom={val.judge !== data.judgeDefault} warnings={[]} />

      <Editor label="Discovery — Research agent (Tier-2, full prompt)" value={val.discoveryResearch} rows={20}
        onChange={v => setVal(s => ({ ...s, discoveryResearch: v }))}
        onReset={() => setVal(s => ({ ...s, discoveryResearch: data.discoveryResearchDefault }))}
        isCustom={val.discoveryResearch !== data.discoveryResearchDefault} warnings={[]} />

      <Editor label="Discovery — Evaluator agent (Tier-2 gate, full prompt)" value={val.discoveryEvaluator} rows={16}
        onChange={v => setVal(s => ({ ...s, discoveryEvaluator: v }))}
        onReset={() => setVal(s => ({ ...s, discoveryEvaluator: data.discoveryEvaluatorDefault }))}
        isCustom={val.discoveryEvaluator !== data.discoveryEvaluatorDefault} warnings={[]} />

      <Editor label="Treatment Explorer — Research agent (pre-start report draft, full prompt)" value={val.explorerResearch} rows={20}
        onChange={v => setVal(s => ({ ...s, explorerResearch: v }))}
        onReset={() => setVal(s => ({ ...s, explorerResearch: data.treatmentExplorerResearchDefault }))}
        isCustom={val.explorerResearch !== data.treatmentExplorerResearchDefault} warnings={[]} />

      <Editor label="Treatment Explorer — Evaluator agent (report gate, full prompt)" value={val.explorerEvaluator} rows={16}
        onChange={v => setVal(s => ({ ...s, explorerEvaluator: v }))}
        onReset={() => setVal(s => ({ ...s, explorerEvaluator: data.treatmentExplorerEvaluatorDefault }))}
        isCustom={val.explorerEvaluator !== data.treatmentExplorerEvaluatorDefault} warnings={[]} />

      <Editor label="Drug Library — enrichment prompt (Meds / Injections, full prompt)" value={val.drugLibrary} rows={20}
        onChange={v => setVal(s => ({ ...s, drugLibrary: v }))}
        onReset={() => setVal(s => ({ ...s, drugLibrary: data.drugLibraryDefault }))}
        isCustom={val.drugLibrary !== data.drugLibraryDefault} warnings={[]} />

      <Editor label="Procedure / Therapy Library — enrichment prompt (full prompt)" value={val.procedureLibrary} rows={20}
        onChange={v => setVal(s => ({ ...s, procedureLibrary: v }))}
        onReset={() => setVal(s => ({ ...s, procedureLibrary: data.procedureLibraryDefault }))}
        isCustom={val.procedureLibrary !== data.procedureLibraryDefault} warnings={[]} />

      <Editor label="Insights prompt (legacy — not applied by pipeline)" value={val.insights} mono
        onChange={v => setVal(s => ({ ...s, insights: v }))}
        onReset={() => setVal(s => ({ ...s, insights: data.insightsDefault }))}
        isCustom={val.insights !== data.insightsDefault} warnings={insightsWarnings} />

      <Editor label="Enrichment prompt" value={val.enrich} mono
        onChange={v => setVal(s => ({ ...s, enrich: v }))}
        onReset={() => setVal(s => ({ ...s, enrich: data.enrichDefault }))}
        isCustom={val.enrich !== data.enrichDefault} warnings={enrichWarnings} />

      <Editor label="Retest card templates (JSON)" value={val.retest} mono rows={8}
        onChange={v => setVal(s => ({ ...s, retest: v }))}
        onReset={() => setVal(s => ({ ...s, retest: pretty(data.retestDefault) }))}
        isCustom={val.retest !== pretty(data.retestDefault)} warnings={jsonWarnings(val.retest)} />

      <Editor label="Correlation card templates (JSON)" value={val.correlation} mono rows={6}
        onChange={v => setVal(s => ({ ...s, correlation: v }))}
        onReset={() => setVal(s => ({ ...s, correlation: pretty(data.correlationDefault) }))}
        isCustom={val.correlation !== pretty(data.correlationDefault)} warnings={jsonWarnings(val.correlation)} />

      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <label className="form-label" style={{ margin: 0 }}>Insight tracing</label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={traceEnabled === 1}
            onChange={e => setTraceEnabled(e.target.checked ? 1 : 0)} />
          Capture full stage inputs &amp; outputs
        </label>
        <div style={{ fontSize: 12, color: "var(--ink-3)" }}>
          When on, every LLM call stores the complete prompt and input JSON alongside metrics and responses.
          Enables replay and LLM judging. Adds ~300 KB/report to the database.
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button className="pill-btn" onClick={save} disabled={saving || !dirty}>
          {saved ? "Saved ✓" : saving ? "Saving…" : "Save"}
        </button>
        {dirty && !saved && <span style={{ fontSize: 13, color: "var(--c-borderline, #b8860b)" }}>● Unsaved changes</span>}
      </div>
    </div>
  );
}

function Editor({
  label, value, onChange, onReset, isCustom, warnings, rows = 12, mono,
}: {
  label: string; value: string; onChange: (v: string) => void; onReset: () => void;
  isCustom: boolean; warnings: string[]; rows?: number; mono?: boolean;
}) {
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <label className="form-label" style={{ margin: 0 }}>
          {label} {isCustom && <span style={{ fontSize: 11, color: "var(--c-borderline, #b8860b)" }}>(custom)</span>}
        </label>
        <button className="pill-btn ghost" style={{ fontSize: 12, padding: "4px 10px" }} onClick={onReset} disabled={!isCustom}>
          Reset to default
        </button>
      </div>
      <textarea className="form-input" value={value} onChange={e => onChange(e.target.value)} rows={rows}
        style={{ fontFamily: mono ? "ui-monospace, monospace" : "inherit", fontSize: 12, lineHeight: 1.5, resize: "vertical" }} />
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--ink-3)" }}>
        <span>{warnings.length > 0 && <span style={{ color: "var(--c-borderline, #b8860b)" }}>⚠ {warnings.join(" · ")}</span>}</span>
        <span style={{ color: value.length > SOFT_LIMIT ? "var(--c-borderline, #b8860b)" : "var(--ink-3)" }}>
          {value.length} chars{value.length > SOFT_LIMIT && " — long prompts increase cost/latency"}
        </span>
      </div>
    </div>
  );
}
