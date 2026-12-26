import type { EdgeKind, FlowEdge, FlowGraph, FlowNode, Layer, NodeKind, UncertaintyFlag } from "@breadth/schema";
import { evaluateInvariants, type BreadthOntology, type CertifiedInvariant, type InvariantViolation } from "./ontology.js";

/**
 * Bidirectional Architect plan and plan completion check.
 *
 * Code stays the source of truth. Spatial gestures in Architect Mode (dropping ghost
 * components, wiring edges, pinning invariants) produce a TargetPlan that coding agents
 * execute over MCP, while checkConvergence() measures how much of the target exists in the real code.
 */

export const TARGET_PLAN_SCHEMA = "breadth-target-plan/1" as const;
export const TARGET_PLAN_FILE = ".breadth/target-plan.json" as const;

export interface ProposedNode {
  id: string;
  name: string;
  kind: NodeKind;
  layer: Layer;
  parent?: string;
  description?: string;
  /** Optional 3D hologram coordinates for spatial persistence. */
  pos?: { x: number; y: number; z: number };
}

export interface ProposedEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
  protocol?: string;
}

export interface TargetPlan {
  schema: typeof TARGET_PLAN_SCHEMA;
  id: string;
  title: string;
  intent?: string;
  createdAt: string;
  addNodes: ProposedNode[];
  removeNodes: string[];
  addEdges: ProposedEdge[];
  removeEdges: string[];
  invariants: CertifiedInvariant[];
}

export interface ConvergenceItem {
  kind: "add-node" | "remove-node" | "add-edge" | "remove-edge";
  id: string;
  label: string;
  satisfied: boolean;
  provenance?: "declared" | "observed" | "measured";
}

export interface ConvergenceReport {
  planId: string;
  /** 0..100 percentage of structural targets satisfied in the actual scanned graph. */
  score: number;
  /** True only when all structural targets are satisfied AND zero invariants are violated. */
  converged: boolean;
  satisfied: ConvergenceItem[];
  remaining: ConvergenceItem[];
  violations: InvariantViolation[];
  uncertainty: UncertaintyFlag[];
}

export function emptyTargetPlan(title = "Architect proposal"): TargetPlan {
  return {
    schema: TARGET_PLAN_SCHEMA,
    id: `plan:${Date.now().toString(36)}`,
    title,
    createdAt: new Date().toISOString(),
    addNodes: [],
    removeNodes: [],
    addEdges: [],
    removeEdges: [],
    invariants: [],
  };
}

export function isPlanEmpty(plan: TargetPlan): boolean {
  return (
    plan.addNodes.length === 0 &&
    plan.removeNodes.length === 0 &&
    plan.addEdges.length === 0 &&
    plan.removeEdges.length === 0 &&
    plan.invariants.length === 0
  );
}

/** Merge a TargetPlan onto a FlowGraph as a translucent "proposed" preview layer. */
export function applyTargetPlan(graph: FlowGraph, plan: TargetPlan): FlowGraph {
  const removedNodes = new Set(plan.removeNodes);
  const removedEdges = new Set(plan.removeEdges);
  const existingIds = new Set(graph.nodes.map((n) => n.id));
  const existingEdgeIds = new Set(graph.edges.map((e) => e.id));

  const nodes: FlowNode[] = graph.nodes.map((n) =>
    removedNodes.has(n.id) ? { ...n, metadata: { ...n.metadata, proposed: "removed" } } : n,
  );
  for (const pn of plan.addNodes) {
    if (existingIds.has(pn.id)) continue;
    nodes.push({
      id: pn.id,
      name: pn.name,
      kind: pn.kind,
      layer: pn.layer,
      parent: pn.parent && existingIds.has(pn.parent) ? pn.parent : undefined,
      description: pn.description,
      metadata: { proposed: "added", ...(pn.pos ? { pos3d: pn.pos } : {}) },
    });
    existingIds.add(pn.id);
  }

  const edges: FlowEdge[] = graph.edges.map((e) =>
    removedEdges.has(e.id) ? { ...e, metadata: { ...e.metadata, proposed: "removed" } } : e,
  );
  for (const pe of plan.addEdges) {
    if (existingEdgeIds.has(pe.id) || !existingIds.has(pe.from) || !existingIds.has(pe.to)) continue;
    edges.push({
      id: pe.id,
      from: { node: pe.from },
      to: { node: pe.to },
      kind: pe.kind,
      label: pe.label,
      protocol: pe.protocol,
      provenance: "declared",
      metadata: { proposed: "added" },
    });
  }

  return { ...graph, nodes, edges };
}

function matchProposedNode(graph: FlowGraph, pn: ProposedNode): FlowNode | undefined {
  const q = pn.name.trim().toLowerCase();
  return (
    graph.nodes.find((n) => n.id === pn.id) ??
    graph.nodes.find((n) => n.name.toLowerCase() === q && n.kind === pn.kind) ??
    graph.nodes.find((n) => n.name.toLowerCase().includes(q) && n.kind === pn.kind)
  );
}

function resolveEndpointIds(graph: FlowGraph, ref: string, proposedNodes: Map<string, ProposedNode>): Set<string> {
  const exact = graph.nodes.find((n) => n.id === ref || n.aliases?.includes(ref));
  if (exact) return new Set([exact.id]);
  const pn = proposedNodes.get(ref);
  if (pn) {
    const matched = matchProposedNode(graph, pn);
    return matched ? new Set([matched.id]) : new Set();
  }
  const byName = graph.nodes.filter((n) => n.name.toLowerCase() === ref.toLowerCase());
  return new Set(byName.map((n) => n.id));
}

/**
 * Plan completion: compare the real scanned FlowGraph against the architect's
 * TargetPlan + certified invariants. Returns the percentage of plan items
 * found in the graph (0..100) and the remaining work.
 */
export function checkConvergence(
  graph: FlowGraph,
  plan: TargetPlan,
  ontology?: BreadthOntology,
): ConvergenceReport {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const proposedMap = new Map(plan.addNodes.map((n) => [n.id, n]));
  const items: ConvergenceItem[] = [];

  for (const pn of plan.addNodes) {
    const hit = matchProposedNode(graph, pn);
    items.push({
      kind: "add-node",
      id: pn.id,
      label: `Add ${pn.kind} "${pn.name}"`,
      satisfied: !!hit,
    });
  }

  for (const id of plan.removeNodes) {
    items.push({
      kind: "remove-node",
      id,
      label: `Remove node "${byId.get(id)?.name ?? id}"`,
      satisfied: !byId.has(id),
    });
  }

  for (const pe of plan.addEdges) {
    const fromIds = resolveEndpointIds(graph, pe.from, proposedMap);
    const toIds = resolveEndpointIds(graph, pe.to, proposedMap);
    const hit = graph.edges.find((e) => fromIds.has(e.from.node) && toIds.has(e.to.node) && e.kind === pe.kind);
    const fromName = byId.get(pe.from)?.name ?? proposedMap.get(pe.from)?.name ?? pe.from;
    const toName = byId.get(pe.to)?.name ?? proposedMap.get(pe.to)?.name ?? pe.to;
    items.push({
      kind: "add-edge",
      id: pe.id,
      label: `Wire ${fromName} --(${pe.label ?? pe.kind})--> ${toName}`,
      satisfied: !!hit,
      provenance: hit?.provenance ?? (hit ? "declared" : undefined),
    });
  }

  for (const id of plan.removeEdges) {
    const stillThere = graph.edges.some((e) => e.id === id);
    items.push({
      kind: "remove-edge",
      id,
      label: `Remove connection "${id}"`,
      satisfied: !stillThere,
    });
  }

  // Evaluate both repository certified invariants and any invariants pinned in the plan.
  const combinedOntology: BreadthOntology = {
    version: "1.0",
    concepts: ontology?.concepts ?? [],
    invariants: [...(ontology?.invariants ?? []), ...plan.invariants],
  };
  const violations = combinedOntology.invariants.length ? evaluateInvariants(graph, combinedOntology) : [];

  const satisfied = items.filter((i) => i.satisfied);
  const remaining = items.filter((i) => !i.satisfied);
  const score = items.length === 0 ? (violations.length === 0 ? 100 : 0) : Math.round((satisfied.length / items.length) * 100);
  const hasRuntime =
    (graph.executions?.length ?? 0) > 0 || graph.edges.some((e) => e.provenance === "observed" || e.provenance === "measured");
  const uncertainty: UncertaintyFlag[] = [];
  if (!hasRuntime) uncertainty.push("static-only");
  if (violations.some((v) => v.uncertainty.includes("ambiguous"))) uncertainty.push("ambiguous");

  return {
    planId: plan.id,
    score,
    converged: remaining.length === 0 && violations.length === 0,
    satisfied,
    remaining,
    violations,
    uncertainty,
  };
}

/** Render a crisp agent-executable brief (for MCP `breadth_target_plan` or clipboard copy). */
export function renderAgentBrief(plan: TargetPlan, convergence?: ConvergenceReport): string {
  const out: string[] = ["# Target Architecture Plan: " + plan.title];
  if (plan.intent) out.push("", "Intent: " + plan.intent);
  if (convergence) {
    const total = convergence.satisfied.length + convergence.remaining.length;
    const violText = convergence.violations.length ? ", " + convergence.violations.length + " invariant violation(s)" : "";
    const uncText = convergence.uncertainty.length ? " [" + convergence.uncertainty.join(", ") + "]" : "";
    out.push("", "Plan completion: " + convergence.score + "% (" + convergence.satisfied.length + "/" + total + " targets satisfied" + violText + ")" + uncText);
  }
  if (plan.addNodes.length) {
    out.push("", "## Components to Add");
    for (const n of plan.addNodes) {
      const desc = n.description ? " — " + n.description : "";
      out.push("- Add " + n.kind + " `" + n.name + "` (layer: " + n.layer + ")" + desc);
    }
  }
  if (plan.removeNodes.length) {
    out.push("", "## Components to Remove");
    for (const id of plan.removeNodes) out.push("- Remove `" + id + "`");
  }
  if (plan.addEdges.length) {
    out.push("", "## Connections to Wire");
    for (const e of plan.addEdges) {
      const lbl = e.label ? ": " + e.label : "";
      out.push("- `" + e.from + "` --(" + e.kind + lbl + ")--> `" + e.to + "`");
    }
  }
  if (plan.removeEdges.length) {
    out.push("", "## Connections to Sever");
    for (const id of plan.removeEdges) out.push("- Remove edge `" + id + "`");
  }
  if (plan.invariants.length) {
    out.push("", "## Pinned Architectural Invariants");
    for (const inv of plan.invariants) {
      out.push("- [" + inv.severity + "] " + inv.name + ": " + inv.description);
    }
  }
  if (convergence?.remaining.length) {
    out.push("", "## Still Remaining");
    for (const r of convergence.remaining) out.push("- [ ] " + r.label);
  }
  if (convergence?.violations.length) {
    out.push("", "## Invariant Violations");
    for (const v of convergence.violations) out.push("- ✖ [" + v.severity + "] " + v.text);
  }
  out.push("", "Verify progress with `breadth_target_plan` and `breadth_changes` until plan completion reaches 100% with 0 invariant violations.");
  return out.join("\n");
}
