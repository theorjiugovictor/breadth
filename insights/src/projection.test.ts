import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type FlowGraph, type Insight } from "@breadth/schema";
import { buildInsightProjection, diffInsightProjections, PROJECTION_SCHEMA, PROJECTION_DIFF_SCHEMA } from "./projection.js";

function sampleGraph(insights: Insight[] = []): FlowGraph {
  return {
    version: SCHEMA_VERSION,
    nodes: [
      { id: "svc:orders", name: "orders", kind: "service", layer: "code" },
      { id: "fn:a", name: "a", kind: "function", layer: "code", parent: "svc:orders" },
      { id: "fn:b", name: "b", kind: "function", layer: "code", parent: "svc:orders" },
    ],
    edges: [{ id: "call:fn:a->fn:b", from: { node: "fn:a" }, to: { node: "fn:b" }, kind: "call", provenance: "declared" }],
    insights,
  };
}

describe("versioned insight projections", () => {
  it("produces deterministic projection ids regardless of generatedAt", () => {
    const ins: Insight = { id: "dead-code:fn:b", rule: "dead-code", severity: "info", title: "unused b", nodes: ["fn:b"] };
    const g1 = { ...sampleGraph([ins]), generatedAt: "2026-01-01T00:00:00Z" };
    const g2 = { ...sampleGraph([ins]), generatedAt: "2026-11-29T00:00:00Z" };
    const p1 = buildInsightProjection(g1, { insights: [ins] });
    const p2 = buildInsightProjection(g2, { insights: [ins] });
    expect(p1.schema).toBe(PROJECTION_SCHEMA);
    expect(p1.projectionId).toBe(p2.projectionId);
    expect(p1.rulePack.sha256).toBe(p2.rulePack.sha256);
    expect(p1.findings[0].service).toBe("svc:orders");
  });

  it("flags comparability warnings when rule packs differ", () => {
    const g = sampleGraph();
    const p1 = buildInsightProjection(g, { rules: ["dead-code"], insights: [] });
    const p2 = buildInsightProjection(g, { rules: ["dead-code", "n-plus-one"], insights: [] });
    const diff = diffInsightProjections(p1, p2);
    expect(diff.schema).toBe(PROJECTION_DIFF_SCHEMA);
    expect(diff.comparable).toBe(false);
    expect(diff.comparabilityWarnings[0]).toContain("rule packs differ");
  });

  it("marks absent findings indeterminate when inputs are truncated", () => {
    const i1: Insight = { id: "dead-code:fn:a", rule: "dead-code", severity: "info", title: "unused a", nodes: ["fn:a"] };
    const i2: Insight = { id: "dead-code:fn:b", rule: "dead-code", severity: "info", title: "unused b", nodes: ["fn:b"] };
    const before = buildInsightProjection(sampleGraph([i1, i2]), { insights: [i1, i2], bounds: { maxFindings: 1 } });
    const after = buildInsightProjection(sampleGraph([]), { insights: [] });
    expect(before.truncated).toBe(true);
    const diff = diffInsightProjections(before, after);
    expect(diff.status).toBe("partial");
    expect(diff.absence).toBe("indeterminate");
    expect(diff.entries[0]?.absence).toBe("indeterminate");
  });
});
