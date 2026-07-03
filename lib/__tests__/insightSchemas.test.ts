/**
 * Workstream C — structured-output schemas. Pure structural tests (no LLM):
 *  - every schema uses only the common Gemini∩Claude subset (additionalProperties:false
 *    on every object, `required` covers every property, no minimum/maximum/length/pattern),
 *  - Stage 3 actionLadders and Stage 4 confidenceDowngrades are ARRAYS (the dynamic-key
 *    reshape strict json_schema forces),
 *  - every $ref resolves to a $def in the same schema,
 *  - the judge schema shape (report rubric + per-insight array).
 */

import { describe, it, expect } from "vitest";
import {
  STAGE1_SCHEMA, STAGE2_CORE_SCHEMA, STAGE2_DERIVED_SCHEMA, STAGE3_SCHEMA, STAGE4_SCHEMA, JUDGE_SCHEMA,
  type JsonSchema,
} from "../insightSchemas";

const FORBIDDEN_KEYWORDS = ["minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "pattern", "multipleOf"];

type Node = Record<string, unknown>;

/** Walk every schema node, invoking `visit` on each object-typed node and every node. */
function walk(schema: unknown, visit: (node: Node) => void): void {
  if (!schema || typeof schema !== "object") return;
  if (Array.isArray(schema)) { schema.forEach(s => walk(s, visit)); return; }
  const node = schema as Node;
  visit(node);
  for (const [k, v] of Object.entries(node)) {
    // Recurse into schema-bearing positions (properties, items, $defs, anyOf, etc.).
    if (k === "properties" || k === "$defs") {
      for (const sub of Object.values(v as Record<string, unknown>)) walk(sub, visit);
    } else if (k === "items" || k === "anyOf" || k === "allOf") {
      walk(v, visit);
    }
  }
}

function collectRefs(schema: unknown, out: string[]): void {
  walk(schema, node => { if (typeof node.$ref === "string") out.push(node.$ref); });
}

const ALL = { STAGE1_SCHEMA, STAGE2_CORE_SCHEMA, STAGE2_DERIVED_SCHEMA, STAGE3_SCHEMA, STAGE4_SCHEMA, JUDGE_SCHEMA };

describe("insight schemas — subset compliance", () => {
  for (const [name, schema] of Object.entries(ALL)) {
    it(`${name}: every object is strict (additionalProperties:false + full required)`, () => {
      walk(schema, node => {
        if (node.type === "object") {
          expect(node.additionalProperties, `${name}: object missing additionalProperties:false`).toBe(false);
          const props = Object.keys((node.properties ?? {}) as Node);
          const required = (node.required ?? []) as string[];
          expect([...required].sort(), `${name}: required must cover every property`).toEqual([...props].sort());
        }
      });
    });

    it(`${name}: uses no unsupported constraint keywords`, () => {
      walk(schema, node => {
        for (const kw of FORBIDDEN_KEYWORDS) {
          expect(kw in node, `${name}: forbidden keyword "${kw}"`).toBe(false);
        }
      });
    });

    it(`${name}: every $ref resolves to a local $def`, () => {
      const refs: string[] = [];
      collectRefs(schema, refs);
      const defs = ((schema as JsonSchema).$defs ?? {}) as Record<string, unknown>;
      for (const ref of refs) {
        expect(ref.startsWith("#/$defs/"), `${name}: only local $defs refs allowed, got ${ref}`).toBe(true);
        const key = ref.replace("#/$defs/", "");
        expect(defs[key], `${name}: unresolved $ref ${ref}`).toBeDefined();
      }
    });
  }
});

describe("insight schemas — reshape + shape guarantees", () => {
  it("Stage 3 actionLadders is an array (not a dynamic-key map)", () => {
    const p = (STAGE3_SCHEMA.properties as Node).actionLadders as Node;
    expect(p.type).toBe("array");
    expect((STAGE3_SCHEMA.$defs as Node).ActionLadderEntry).toBeDefined();
  });

  it("Stage 4 confidenceDowngrades is an array (not a dynamic-key map)", () => {
    const p = (STAGE4_SCHEMA.properties as Node).confidenceDowngrades as Node;
    expect(p.type).toBe("array");
    const item = p.items as Node;
    expect(Object.keys(item.properties as Node).sort()).toEqual(["confidence", "patternId"]);
  });

  it("Stage 2 is split by the judgment-vs-mechanical seam (Workstream D)", () => {
    // Call A — reasoning + the model's prioritization of its own findings.
    const coreProps = Object.keys(STAGE2_CORE_SCHEMA.properties as Node);
    expect(coreProps.sort()).toEqual(
      ["summary", "crossSystemInsights", "riskNarratives", "topRisks", "topProtectiveSignals", "negativeFindings"].sort(),
    );
    // Call B — mechanical readouts from the deterministic seeds.
    const derivedProps = Object.keys(STAGE2_DERIVED_SCHEMA.properties as Node);
    expect(derivedProps.sort()).toEqual(["correlations", "guardrails", "systemNav"].sort());
    // The high-value ranking must NOT leak into the mechanical call.
    expect(derivedProps).not.toContain("topRisks");
  });

  it("Judge schema has a report rubric (0–5 enums) + a per-insight array", () => {
    const report = (JUDGE_SCHEMA.properties as Node).report as Node;
    const coverage = (report.properties as Node).coverage as Node;
    expect(coverage.enum).toEqual([0, 1, 2, 3, 4, 5]);
    const perInsight = (JUDGE_SCHEMA.properties as Node).perInsight as Node;
    expect(perInsight.type).toBe("array");
    const item = perInsight.items as Node;
    expect(Object.keys(item.properties as Node).sort())
      .toEqual(["clinicalDowngrade", "confidence", "rationale", "themeKey"]);
  });
});
