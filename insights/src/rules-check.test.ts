import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type FlowGraph, type NodeKind } from "@breadth/schema";
import { checkInvariants, describeChanges, type InvariantRule } from "./index.js";

type N = [id: string, kind?: NodeKind, parent?: string, name?: string];
const graph = (nodes: N[], edges: [from: string, to: string, extra?: object][]): FlowGraph => ({
  version: SCHEMA_VERSION,
  nodes: nodes.map(([id, kind = "function", parent, name]) => ({ id, name: name ?? id, kind, layer: "code", parent })),
  edges: edges.map(([a, b, extra], i) => ({ id: `e${i}`, from: { node: a }, to: { node: b }, kind: "call", ...extra })),
});
const check = (g: FlowGraph, rule: InvariantRule) =>
  checkInvariants(g, { version: "1.0", concepts: [], invariants: [{ id: "r", name: "r", description: "", severity: "high", rule, status: "certified" }] });

describe("must_be_guarded", () => {
  const rule: InvariantRule = { type: "must_be_guarded", target: "pay", by: "fraud" };
  const N: N[] = [["checkout"], ["refund"], ["pay"], ["fraud"], ["helper"], ["main"]];

  it("finds the one path that skips the check", () => {
    const ok = graph(N, [["checkout", "fraud"], ["checkout", "pay"]]);
    expect(check(ok, rule)).toMatchObject({ checked: 1, violations: [], unchecked: [] });
    const r = check(graph(N, [["checkout", "fraud"], ["checkout", "pay"], ["refund", "pay"]]), rule);
    expect(r.violations.map((v) => v.nodes)).toEqual([["refund", "pay"]]);
    expect(r.violations[0].text).toContain("pay can be reached without fraud: refund → pay");
  });

  it("does not accept a check that belongs to another branch, or that only sometimes runs", () => {
    const other = graph(N, [["main", "checkout"], ["main", "refund"], ["checkout", "fraud"], ["checkout", "pay"], ["refund", "pay"]]);
    expect(check(other, rule).violations[0].nodes).toEqual(["main", "refund", "pay"]);
    expect(check(graph(N, [["checkout", "fraud", { conditional: true }], ["checkout", "pay"]]), rule).violations).toHaveLength(1);
  });

  it("accepts a check in a caller, a helper or the target itself, and handles recursion", () => {
    expect(check(graph(N, [["main", "fraud"], ["main", "checkout"], ["checkout", "pay"]]), rule).violations).toHaveLength(0);
    expect(check(graph(N, [["helper", "fraud"], ["checkout", "helper"], ["checkout", "pay"]]), rule).violations).toHaveLength(0);
    expect(check(graph(N, [["pay", "fraud"], ["refund", "pay"]]), rule).violations).toHaveLength(0);
    expect(check(graph(N, [["refund", "refund"], ["refund", "pay"]]), rule).violations).toHaveLength(1);
    // Two functions that only call each other, and the same pair behind a guarded caller.
    const pair: [string, string][] = [["refund", "helper"], ["helper", "refund"], ["refund", "pay"]];
    expect(check(graph(N, pair), rule).violations).toHaveLength(1);
    expect(check(graph(N, [...pair, ["main", "fraud"], ["main", "refund"]]), rule).violations).toHaveLength(0);
  });

  it("reports a deleted check as a violation", () => {
    expect(check(graph([["refund"], ["pay"]], [["refund", "pay"]]), rule).violations).toHaveLength(1);
  });
});

describe("rules about services", () => {
  const nodes: N[] = [["svc", "service"], ["a", "function", "svc"], ["b", "function", "svc"], ["ext", "external_api"]];
  it("cover the functions inside", () => {
    const g = graph(nodes, [["a", "b"], ["b", "ext"]]);
    expect(check(g, { type: "must_not_reach_external", from: "svc" }).violations).toHaveLength(1);
    expect(check(g, { type: "must_not_call", from: "svc", target: "ext" }).violations).toHaveLength(1);
    expect(check(g, { type: "must_traverse", from: "svc", through: "b" }).violations).toHaveLength(0);
  });
  it("follow long paths to the end", () => {
    const chain: N[] = Array.from({ length: 30 }, (_, i) => [`f${i}`] as N);
    const g = graph([...chain, ["ext", "external_api"]], [...chain.slice(1).map((_, i) => [`f${i}`, `f${i + 1}`] as [string, string]), ["f29", "ext"]]);
    expect(check(g, { type: "must_not_reach_external", from: "f0" }).violations).toHaveLength(1);
  });
});

describe("names in rules", () => {
  it("prefer code over a spec record with the same name", () => {
    const g = graph([["fn:checkout", "function", undefined, "checkout"], ["spec", "artifact", undefined, "Checkout"], ["v"]], [["fn:checkout", "v"]]);
    expect(check(g, { type: "must_traverse", from: "checkout", through: "v" })).toMatchObject({ checked: 1, violations: [], unchecked: [] });
  });
  it("are not guessed when several functions share them, or when nothing has them", () => {
    const g = graph([["a#charge", "function", undefined, "charge"], ["b#charge", "function", undefined, "charge"], ["v"], ["create_charge"]], [["a#charge", "v"]]);
    const r = check(g, { type: "must_traverse", from: "charge", through: "v" });
    expect(r).toMatchObject({ checked: 0, violations: [] });
    expect(r.unchecked[0].text).toContain("matches 2 nodes");
    expect(check(g, { type: "must_not_call", from: "gone", target: "v" }).unchecked[0].text).toContain('"gone" is not in the graph');
    // The end of an id counts only on a boundary.
    expect(check(g, { type: "must_not_call", from: "harge", target: "v" }).unchecked).toHaveLength(1);
  });
  it("show up in a diff when the change is what broke the rule", () => {
    const before = graph([["charge"], ["v"]], [["charge", "v"]]);
    const after = graph([["charge2"], ["v"]], [["charge2", "v"]]);
    const ontology = { version: "1.0" as const, concepts: [], invariants: [{ id: "r", name: "r", description: "", severity: "high" as const, rule: { type: "must_traverse" as const, from: "charge", through: "v" }, status: "certified" as const }] };
    const kinds = (a: FlowGraph, b: FlowGraph) => describeChanges(a, b, { ontology }).changes.map((c) => c.kind);
    expect(kinds(before, after)).toContain("invariant-unchecked");
    expect(kinds(after, after)).not.toContain("invariant-unchecked");
  });
});
