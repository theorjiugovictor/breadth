import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type FlowGraph } from "@breadth/schema";
import { applyTargetPlan, checkConvergence, emptyTargetPlan, renderAgentBrief } from "./architect.js";

function baseGraph(withCache = false): FlowGraph {
  const nodes: FlowGraph["nodes"] = [
    { id: "svc:orders", name: "orders", kind: "service", layer: "code" },
    { id: "fn:get_order", name: "get_order", kind: "function", layer: "code", parent: "svc:orders" },
    { id: "store:postgres", name: "postgres", kind: "datastore", layer: "runtime" },
  ];
  const edges: FlowGraph["edges"] = [
    { id: "read:postgres->get_order", from: { node: "store:postgres" }, to: { node: "fn:get_order" }, kind: "read", provenance: "declared" },
  ];
  if (withCache) {
    nodes.push({ id: "store:redis", name: "redis-cache", kind: "datastore", layer: "runtime" });
    edges.push({ id: "call:get_order->redis", from: { node: "fn:get_order" }, to: { node: "store:redis" }, kind: "call", provenance: "observed" });
  }
  return { version: SCHEMA_VERSION, nodes, edges };
}

describe("Architect TargetPlan and plan completion", () => {
  it("applies ghost nodes and edges without mutating base graph", () => {
    const g = baseGraph(false);
    const plan = emptyTargetPlan("Add Redis cache");
    plan.addNodes.push({ id: "ghost:redis", name: "redis-cache", kind: "datastore", layer: "runtime" });
    plan.addEdges.push({ id: "ghost:e1", from: "fn:get_order", to: "ghost:redis", kind: "call", label: "GET cache" });

    const preview = applyTargetPlan(g, plan);
    expect(g.nodes).toHaveLength(3);
    expect(preview.nodes).toHaveLength(4);
    expect(preview.nodes.find((n) => n.id === "ghost:redis")?.metadata?.proposed).toBe("added");
    expect(preview.edges.find((e) => e.id === "ghost:e1")?.metadata?.proposed).toBe("added");
  });

  it("tracks plan completion from 0% to 100% once agent implements the target shape", () => {
    const plan = emptyTargetPlan("Add Redis cache");
    plan.addNodes.push({ id: "ghost:redis", name: "redis-cache", kind: "datastore", layer: "runtime" });
    plan.addEdges.push({ id: "ghost:e1", from: "fn:get_order", to: "ghost:redis", kind: "call", label: "GET cache" });

    const before = checkConvergence(baseGraph(false), plan);
    expect(before.score).toBe(0);
    expect(before.converged).toBe(false);
    expect(before.remaining).toHaveLength(2);
    expect(before.uncertainty).toContain("static-only");

    const after = checkConvergence(baseGraph(true), plan);
    expect(after.score).toBe(100);
    expect(after.converged).toBe(true);
    expect(after.remaining).toHaveLength(0);
    expect(after.satisfied.find((s) => s.kind === "add-edge")?.provenance).toBe("observed");

    const brief = renderAgentBrief(plan, before);
    expect(brief).toContain("Target Architecture Plan: Add Redis cache");
    expect(brief).toContain("Plan completion: 0%");
  });
});
