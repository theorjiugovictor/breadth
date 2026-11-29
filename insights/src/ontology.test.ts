import { describe, expect, it } from "vitest";
import { mergeGraphs, SCHEMA_VERSION, validateGraph, type FlowGraph } from "@breadth/schema";
import {
  describeChanges,
  draftOntology,
  evaluateInvariants,
  searchConcepts,
  validateOntology,
  type BreadthOntology,
} from "./index.js";

function paymentGraph(withRiskCheck: boolean, withStripe = false): FlowGraph {
  const nodes: FlowGraph["nodes"] = [
    { id: "svc:payments", name: "payments", kind: "service", layer: "code" },
    { id: "fn:charge", name: "charge", kind: "function", layer: "code", parent: "svc:payments" },
    { id: "fn:risk_score", name: "risk_score", kind: "function", layer: "code", parent: "svc:payments" },
    { id: "fn:ledger_write", name: "ledger_write", kind: "function", layer: "code", parent: "svc:payments" },
  ];
  const edges: FlowGraph["edges"] = [
    { id: "call:charge->ledger", from: { node: "fn:charge" }, to: { node: "fn:ledger_write" }, kind: "call", provenance: "declared" },
  ];
  if (withRiskCheck) {
    edges.push({ id: "call:charge->risk", from: { node: "fn:charge" }, to: { node: "fn:risk_score" }, kind: "call", provenance: "declared" });
  }
  if (withStripe) {
    nodes.push({ id: "ext:stripe", name: "api.stripe.com", kind: "external_api", layer: "network" });
    edges.push({ id: "call:charge->stripe", from: { node: "fn:charge" }, to: { node: "ext:stripe" }, kind: "call", provenance: "declared" });
  }
  return { version: SCHEMA_VERSION, nodes, edges };
}

describe("provenance validation & merge lattice", () => {
  it("rejects declared edges carrying runtime samples", () => {
    const g = paymentGraph(true);
    g.edges[0].samples = [{ value: { ok: true }, observedAt: 1 }];
    const r = validateGraph(g);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.includes("declared provenance"))).toBe(true);
  });

  it("upgrades declared -> observed -> measured on merge", () => {
    const a = paymentGraph(true);
    const b = paymentGraph(true);
    b.edges[0].provenance = "observed";
    const merged = mergeGraphs(a, b);
    expect(merged.edges.find((e) => e.id === "call:charge->ledger")?.provenance).toBe("observed");
  });
});

describe("certified ontology & invariant enforcement", () => {
  const ontology: BreadthOntology = {
    version: "1.0",
    concepts: [
      {
        id: "concept:fraud-guard",
        name: "Checkout Fraud Guard",
        description: "Pre-charge fraud scoring check",
        aliases: ["fraud", "risk check"],
        nodes: ["fn:risk_score"],
        status: "certified",
        certifiedBy: "victor",
      },
    ],
    invariants: [
      {
        id: "inv:charge-risk",
        name: "charge must check risk",
        description: "Every charge must traverse fraud guard",
        severity: "high",
        rule: { type: "must_traverse", from: "fn:charge", through: "concept:fraud-guard" },
        status: "certified",
      },
      {
        id: "inv:no-external",
        name: "no unapproved external APIs",
        description: "charge cannot call unapproved third-party hosts",
        severity: "high",
        rule: { type: "must_not_reach_external", from: "fn:charge", allow: [] },
        status: "certified",
      },
      {
        id: "inv:draft-rule",
        name: "draft rule ignored unless opted in",
        description: "Draft only",
        severity: "low",
        rule: { type: "must_not_call", from: "fn:charge", target: "fn:ledger_write" },
        status: "draft",
      },
    ],
  };

  it("validates ontology and searches business concepts by alias", () => {
    expect(validateOntology(ontology).valid).toBe(true);
    expect(searchConcepts(ontology, "fraud").map((c) => c.id)).toEqual(["concept:fraud-guard"]);
  });

  it("enforces certified invariants and ranks violations first in describeChanges", () => {
    const before = paymentGraph(true, false);
    const after = paymentGraph(false, true);
    expect(evaluateInvariants(before, ontology)).toHaveLength(0);
    const violations = evaluateInvariants(after, ontology);
    expect(violations).toHaveLength(2);
    expect(violations.every((v) => v.uncertainty.includes("static-only"))).toBe(true);

    const report = describeChanges(before, after, { base: "main", head: "pr", ontology });
    expect(report.uncertainty).toContain("static-only");
    expect(report.changes[0]?.kind).toBe("invariant-violation");
    expect(report.projectionDiff?.comparable).toBe(true);
  });

  it("drafts starter concepts and safeguard invariants with zero config", () => {
    const drafted = draftOntology(paymentGraph(true));
    expect(validateOntology(drafted).valid).toBe(true);
    expect(drafted.concepts.some((c) => c.name === "payments")).toBe(true);
    expect(drafted.invariants.some((i) => i.rule.type === "must_traverse" && i.status === "draft")).toBe(true);
  });
});
