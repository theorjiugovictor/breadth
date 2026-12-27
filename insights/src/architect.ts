import type { EdgeKind, FlowEdge, FlowGraph, FlowNode, Layer, NodeKind, UncertaintyFlag } from "@breadth/schema";
import { checkInvariants, withDescendants, type BreadthOntology, type CertifiedInvariant, type InvariantRule, type InvariantViolation, type UncheckedInvariant } from "./ontology.js";

/**
 * Bidirectional Architect plan and plan completion check.
 *
 * Code stays the source of truth. Spatial gestures in Architect Mode (dropping ghost
 * components, wiring edges, pinning invariants) produce a TargetPlan that coding agents
 * execute over MCP, while checkConvergence() measures how much of the target exists in the real code.
 */

export const TARGET_PLAN_SCHEMA = "breadth-target-plan/1" as const;
export const TARGET_PLAN_FILE = ".breadth/target-plan.json" as const;

export type Author = "human" | "agent";

export interface ProposedNode {
  id: string;
  name: string;
  kind: NodeKind;
  layer: Layer;
  parent?: string;
  description?: string;
  /** Who put it on the sketch. */
  by?: Author;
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
  by?: Author;
}

/** Something the agent needs decided before it builds. */
export interface PlanQuestion {
  id: string;
  text: string;
  answer?: string;
}

/** Bidirectional sketch: a person and an agent edit it, only the person approves it. */
export interface TargetPlan {
  schema: typeof TARGET_PLAN_SCHEMA;
  id: string;
  title: string;
  /** What the change is for, in the person's words. */
  intent?: string;
  /** Agents build approved plans only. Plans saved before this field existed count as approved. */
  status?: "draft" | "approved";
  /** Raised by the server on every save, so two editors never overwrite each other unseen. */
  rev?: number;
  questions?: PlanQuestion[];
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
  /** Pinned or certified rules that could not be checked, e.g. on a component that is not built yet. */
  unchecked: UncheckedInvariant[];
  uncertainty: UncertaintyFlag[];
}

export function emptyTargetPlan(title = "Architect proposal"): TargetPlan {
  return {
    schema: TARGET_PLAN_SCHEMA,
    id: `plan:${Date.now().toString(36)}`,
    title,
    status: "draft",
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
    plan.invariants.length === 0 &&
    !plan.intent?.trim() &&
    !plan.questions?.length
  );
}

/**
 * Merge a TargetPlan onto a FlowGraph as a translucent "proposed" preview layer.
 * Proposed nodes without a parent are placed in `home` (the level on screen), so they are visible there.
 */
export function applyTargetPlan(graph: FlowGraph, plan: TargetPlan, home?: string): FlowGraph {
  const removedNodes = new Set(plan.removeNodes);
  const removedEdges = new Set(plan.removeEdges);
  const existingIds = new Set(graph.nodes.map((n) => n.id));
  const existingEdgeIds = new Set(graph.edges.map((e) => e.id));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const nodes: FlowNode[] = graph.nodes.map((n) =>
    removedNodes.has(n.id) ? { ...n, metadata: { ...n.metadata, proposed: "removed" } } : n,
  );
  /** Proposed components that exist by now: the real one is shown, and wires go to it. */
  const builtAs = new Map<string, string>();
  for (const pn of plan.addNodes) {
    if (existingIds.has(pn.id)) continue;
    const built = matchProposedNode(graph, pn);
    if (built) {
      builtAs.set(pn.id, built.id);
      continue;
    }
    nodes.push({
      id: pn.id,
      name: pn.name,
      kind: pn.kind,
      layer: pn.layer,
      parent: pn.parent && existingIds.has(pn.parent) ? pn.parent : home && existingIds.has(home) ? home : undefined,
      description: pn.description,
      metadata: { proposed: "added", ...(pn.pos ? { pos3d: pn.pos } : {}) },
    });
    existingIds.add(pn.id);
  }

  const edges: FlowEdge[] = graph.edges.map((e) =>
    removedEdges.has(e.id) ? { ...e, metadata: { ...e.metadata, proposed: "removed" } } : e,
  );
  for (const pe of plan.addEdges) {
    const from = builtAs.get(pe.from) ?? pe.from;
    const to = builtAs.get(pe.to) ?? pe.to;
    if (existingEdgeIds.has(pe.id) || !existingIds.has(from) || !existingIds.has(to)) continue;
    const ends = [byId.get(from), byId.get(to)];
    if (ends[0] && ends[1] && findWire(graph, pe, ends[0], ends[1])) continue;
    edges.push({
      id: pe.id,
      from: { node: from },
      to: { node: to },
      kind: pe.kind,
      label: pe.label,
      protocol: pe.protocol,
      provenance: "declared",
      metadata: { proposed: "added" },
    });
  }

  return { ...graph, nodes, edges };
}

const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
/** Words that say what a component is rather than which one: "redis-cache" is the store breadth calls "redis". */
const GENERIC = new Set(["cache", "db", "database", "store", "queue", "topic", "svc", "service", "api", "sql"]);
const nameKey = (name: string, generic: boolean) => {
  const all = words(name);
  const kept = generic ? all.filter((w) => !GENERIC.has(w)) : all;
  return (kept.length ? kept : all).join(" ").replace(/^postgres$/, "postgresql");
};

/** The real node that a proposed one turned into. Similar names do not count: "orders-worker" is not "orders". */
export function matchProposedNode(graph: FlowGraph, pn: ProposedNode): FlowNode | undefined {
  const same = graph.nodes.filter((n) => n.kind === pn.kind || (pn.kind === "function" && n.metadata?.subkind === "class"));
  const q = pn.name.trim().toLowerCase();
  const generic = pn.kind === "datastore" || pn.kind === "queue" || pn.kind === "service";
  const key = nameKey(pn.name, generic);
  return graph.nodes.find((n) => n.id === pn.id) ?? same.find((n) => n.name.toLowerCase() === q) ?? same.find((n) => nameKey(n.name, generic) === key);
}

function resolveEndpoint(graph: FlowGraph, ref: string, proposed: Map<string, ProposedNode>): FlowNode | undefined {
  const exact = graph.nodes.find((n) => n.id === ref || n.aliases?.includes(ref));
  if (exact) return exact;
  const pn = proposed.get(ref);
  if (pn) return matchProposedNode(graph, pn);
  const named = graph.nodes.filter((n) => n.name.toLowerCase() === ref.toLowerCase() && n.kind !== "artifact");
  return named.length === 1 ? named[0] : undefined;
}

type End = { kind: NodeKind } | undefined;

/** What a wire between two kinds of node means: data to a store, events to a queue, a call otherwise. */
export function wireKind(from: End, to: End): EdgeKind {
  if (from?.kind === "queue" || to?.kind === "queue") return "event";
  if (from?.kind === "datastore") return "read";
  if (to?.kind === "datastore") return "data";
  if (from?.kind === "infra_resource" || to?.kind === "infra_resource" || from?.kind === "pipeline" || to?.kind === "pipeline") return "depends_on";
  return "call";
}

/** Real edges that fulfil a wire: kinds in the drawn direction, and kinds that the graph stores the other way round. */
const FULFILS: Record<EdgeKind, { forward: EdgeKind[]; reverse: EdgeKind[] }> = {
  call: { forward: ["call", "network"], reverse: [] },
  network: { forward: ["call", "network"], reverse: [] },
  // Reads run from the store to the reader, whichever way the wire was drawn.
  data: { forward: ["write", "data", "call", "network"], reverse: ["read"] },
  read: { forward: ["read", "data"], reverse: ["read"] },
  write: { forward: ["write"], reverse: [] },
  event: { forward: ["event"], reverse: [] },
  deploy: { forward: ["deploy", "depends_on", "data"], reverse: ["deploy", "depends_on"] },
  depends_on: { forward: ["depends_on", "deploy", "data", "read", "write", "network", "call"], reverse: ["depends_on", "deploy", "data", "read"] },
};

function findWire(graph: FlowGraph, pe: ProposedEdge, from: FlowNode, to: FlowNode): FlowEdge | undefined {
  // Plans used to store every wire as a call: read what was meant from the two ends.
  const kind = pe.kind === "call" ? wireKind(from, to) : pe.kind;
  const { forward, reverse } = FULFILS[kind];
  // A wire between services is built when anything inside one reaches anything inside the other.
  const a = withDescendants(graph, [from.id]);
  const b = withDescendants(graph, [to.id]);
  if (a.has(to.id)) for (const id of b) a.delete(id);
  else if (b.has(from.id)) for (const id of a) b.delete(id);
  return graph.edges.find(
    (e) =>
      (forward.includes(e.kind) && a.has(e.from.node) && b.has(e.to.node)) || (reverse.includes(e.kind) && b.has(e.from.node) && a.has(e.to.node)),
  );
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
    const from = resolveEndpoint(graph, pe.from, proposedMap);
    const to = resolveEndpoint(graph, pe.to, proposedMap);
    const hit = from && to && findWire(graph, pe, from, to);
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

  // Check the repository's certified rules and the ones pinned on the sketch. A rule pinned on a
  // proposed component applies to the real one once it exists.
  const real = (sel: string) => {
    const pn = proposedMap.get(sel);
    return pn ? (matchProposedNode(graph, pn)?.id ?? pn.name) : sel;
  };
  const pinned = plan.invariants.map((inv) => ({ ...inv, rule: mapRule(inv.rule, real) }));
  const { violations, unchecked } = checkInvariants(graph, {
    version: "1.0",
    concepts: ontology?.concepts ?? [],
    invariants: [...(ontology?.invariants ?? []), ...pinned],
  });
  // Rules of the repository that were stale before this plan do not hold it up; its own rules do.
  const own = new Set(plan.invariants.map((i) => i.id));
  const pending = unchecked.filter((u) => own.has(u.invariantId));

  const satisfied = items.filter((i) => i.satisfied);
  const remaining = items.filter((i) => !i.satisfied);
  const score = items.length === 0 ? (violations.length === 0 && pending.length === 0 ? 100 : 0) : Math.floor((satisfied.length / items.length) * 100);
  const hasRuntime =
    (graph.executions?.length ?? 0) > 0 || graph.edges.some((e) => e.provenance === "observed" || e.provenance === "measured");
  const uncertainty: UncertaintyFlag[] = [];
  if (!hasRuntime) uncertainty.push("static-only");

  return {
    planId: plan.id,
    score,
    converged: remaining.length === 0 && violations.length === 0 && pending.length === 0,
    satisfied,
    remaining,
    violations,
    unchecked,
    uncertainty,
  };
}

function mapRule(rule: InvariantRule, f: (selector: string) => string): InvariantRule {
  if (rule.type === "must_traverse") return { ...rule, from: f(rule.from), through: f(rule.through) };
  if (rule.type === "must_not_call") return { ...rule, from: f(rule.from), target: f(rule.target) };
  if (rule.type === "must_be_guarded") return { ...rule, target: f(rule.target), by: f(rule.by), ...(rule.from ? { from: f(rule.from) } : {}) };
  return { ...rule, from: f(rule.from) };
}

export const isApproved = (plan: TargetPlan) => plan.status !== "draft";

/** Render a crisp agent-executable brief (for MCP `breadth_target_plan` or clipboard copy). */
export function renderAgentBrief(plan: TargetPlan, convergence?: ConvergenceReport): string {
  const out: string[] = ["# Target Architecture Plan: " + plan.title];
  if (!isApproved(plan)) {
    out.push("", "Status: DRAFT. Do not build this yet. Help shape it with `breadth_sketch`, then wait until the person approves it in Architect mode.");
  } else if (plan.status) out.push("", "Status: approved, ready to build.");
  if (plan.intent) out.push("", "Intent: " + plan.intent);
  if (convergence) {
    const total = convergence.satisfied.length + convergence.remaining.length;
    const violText = convergence.violations.length ? ", " + convergence.violations.length + " invariant violation(s)" : "";
    const uncText = convergence.uncertainty.length ? " [" + convergence.uncertainty.join(", ") + "]" : "";
    out.push("", "Plan completion: " + convergence.score + "% (" + convergence.satisfied.length + "/" + total + " targets satisfied" + violText + ")" + uncText);
  }
  const name = (ref: string) => plan.addNodes.find((n) => n.id === ref)?.name ?? ref;
  if (plan.questions?.length) {
    out.push("", "## Questions");
    for (const q of plan.questions) out.push("- " + q.text + " " + (q.answer?.trim() ? "Answer: " + q.answer.trim() : "(not answered yet)"));
  }
  if (plan.addNodes.length) {
    out.push("", "## Components to Add");
    for (const n of plan.addNodes) {
      const desc = n.description ? ": " + n.description : "";
      out.push("- Add " + n.kind + " `" + n.name + "` (layer: " + n.layer + ")" + (n.by === "agent" && !isApproved(plan) ? " (suggested by the agent)" : "") + desc);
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
      out.push("- `" + name(e.from) + "` --(" + e.kind + lbl + ")--> `" + name(e.to) + "`");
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
  if (convergence?.unchecked.length) {
    out.push("", "## Rules Not Checked Yet");
    for (const u of convergence.unchecked) out.push("- [" + u.severity + "] " + u.text);
  }
  if (!isApproved(plan)) return out.join("\n");
  out.push("", "Verify progress with `breadth_target_plan` and `breadth_changes` until plan completion reaches 100% with 0 invariant violations.");
  return out.join("\n");
}
