import type { BehaviorChange, FlowEdge, FlowGraph, FlowNode, Provenance, UncertaintyFlag } from "@breadth/schema";

/**
 * Lightweight, git-committed certified domain & invariant layer (`breadth.ontology.json`).
 * Inspired by auto-ontology's Draft -> Human-Certify -> Enforce loop, kept 100% local and zero-server.
 */

export const ONTOLOGY_VERSION = "1.0" as const;
export const ONTOLOGY_FILE = "breadth.ontology.json" as const;

export type CertificationStatus = "draft" | "certified";

export interface DomainConcept {
  id: string;
  name: string;
  description: string;
  /** Business synonyms/terms for semantic lookup in `breadth_find` and `breadth_ontology`. */
  aliases?: string[];
  /** Node ids, exact names, or file/path selectors that realize this business concept. */
  nodes: string[];
  status: CertificationStatus;
  certifiedBy?: string;
  certifiedAt?: string;
}

export type InvariantRule =
  | { type: "must_traverse"; from: string; through: string }
  | { type: "must_not_call"; from: string; target: string }
  | { type: "must_not_reach_external"; from: string; allow?: string[] };

export interface CertifiedInvariant {
  id: string;
  name: string;
  description: string;
  severity: "high" | "medium" | "low";
  rule: InvariantRule;
  status: CertificationStatus;
  certifiedBy?: string;
  certifiedAt?: string;
}

export interface BreadthOntology {
  version: typeof ONTOLOGY_VERSION;
  concepts: DomainConcept[];
  invariants: CertifiedInvariant[];
}

export interface OntologyValidationResult {
  valid: boolean;
  errors: string[];
}

const STATUSES = new Set<CertificationStatus>(["draft", "certified"]);
const SEVERITIES = new Set(["high", "medium", "low"]);

export function validateOntology(raw: unknown): OntologyValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, errors: ["ontology must be a JSON object"] };
  }
  const o = raw as Record<string, unknown>;
  if (o.version !== ONTOLOGY_VERSION) errors.push(`ontology version must be "${ONTOLOGY_VERSION}"`);
  if (!Array.isArray(o.concepts)) errors.push("ontology.concepts must be an array");
  if (!Array.isArray(o.invariants)) errors.push("ontology.invariants must be an array");
  if (errors.length) return { valid: false, errors };

  const conceptIds = new Set<string>();
  for (const [i, c] of (o.concepts as Record<string, unknown>[]).entries()) {
    if (!c || typeof c !== "object") {
      errors.push(`concepts[${i}] must be an object`);
      continue;
    }
    if (typeof c.id !== "string" || !c.id.trim()) errors.push(`concepts[${i}].id must be a non-empty string`);
    else if (conceptIds.has(c.id)) errors.push(`duplicate concept id "${c.id}"`);
    else conceptIds.add(c.id);
    if (typeof c.name !== "string" || !c.name.trim()) errors.push(`concepts[${i}].name must be a non-empty string`);
    if (typeof c.description !== "string") errors.push(`concepts[${i}].description must be a string`);
    if (!Array.isArray(c.nodes) || !c.nodes.every((n) => typeof n === "string" && n.trim())) {
      errors.push(`concepts[${i}].nodes must be an array of non-empty strings`);
    }
    if (!STATUSES.has(c.status as CertificationStatus)) errors.push(`concepts[${i}].status must be "draft" or "certified"`);
  }

  const invIds = new Set<string>();
  for (const [i, inv] of (o.invariants as Record<string, unknown>[]).entries()) {
    if (!inv || typeof inv !== "object") {
      errors.push(`invariants[${i}] must be an object`);
      continue;
    }
    if (typeof inv.id !== "string" || !inv.id.trim()) errors.push(`invariants[${i}].id must be a non-empty string`);
    else if (invIds.has(inv.id)) errors.push(`duplicate invariant id "${inv.id}"`);
    else invIds.add(inv.id);
    if (typeof inv.name !== "string" || !inv.name.trim()) errors.push(`invariants[${i}].name must be a non-empty string`);
    if (typeof inv.description !== "string") errors.push(`invariants[${i}].description must be a string`);
    if (!SEVERITIES.has(inv.severity as string)) errors.push(`invariants[${i}].severity must be high, medium, or low`);
    if (!STATUSES.has(inv.status as CertificationStatus)) errors.push(`invariants[${i}].status must be "draft" or "certified"`);
    const rule = inv.rule as Record<string, unknown> | undefined;
    if (!rule || typeof rule !== "object") {
      errors.push(`invariants[${i}].rule must be an object`);
      continue;
    }
    if (rule.type === "must_traverse") {
      if (typeof rule.from !== "string" || !rule.from.trim()) errors.push(`invariants[${i}].rule.from must be a non-empty string`);
      if (typeof rule.through !== "string" || !rule.through.trim()) errors.push(`invariants[${i}].rule.through must be a non-empty string`);
    } else if (rule.type === "must_not_call") {
      if (typeof rule.from !== "string" || !rule.from.trim()) errors.push(`invariants[${i}].rule.from must be a non-empty string`);
      if (typeof rule.target !== "string" || !rule.target.trim()) errors.push(`invariants[${i}].rule.target must be a non-empty string`);
    } else if (rule.type === "must_not_reach_external") {
      if (typeof rule.from !== "string" || !rule.from.trim()) errors.push(`invariants[${i}].rule.from must be a non-empty string`);
      if (rule.allow !== undefined && (!Array.isArray(rule.allow) || !rule.allow.every((a) => typeof a === "string"))) {
        errors.push(`invariants[${i}].rule.allow must be an array of strings`);
      }
    } else {
      errors.push(`invariants[${i}].rule.type must be must_traverse, must_not_call, or must_not_reach_external`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export interface TargetResolution {
  selector: string;
  nodes: FlowNode[];
  ambiguous: boolean;
}

/** Resolve an ontology selector (node id, concept:<id>, exact node name, or suffix) to graph nodes. */
export function resolveOntologyTargets(
  graph: FlowGraph,
  selector: string,
  ontology?: BreadthOntology,
): TargetResolution {
  if (ontology && selector.startsWith("concept:")) {
    const concept = ontology.concepts.find((c) => c.id === selector || c.id === selector.slice("concept:".length));
    if (!concept) return { selector, nodes: [], ambiguous: false };
    const matched = new Map<string, FlowNode>();
    let ambiguous = false;
    for (const s of concept.nodes) {
      const r = resolveOntologyTargets(graph, s);
      if (r.ambiguous) ambiguous = true;
      for (const n of r.nodes) matched.set(n.id, n);
    }
    return { selector, nodes: [...matched.values()], ambiguous };
  }

  const exactId = graph.nodes.find((n) => n.id === selector || n.aliases?.includes(selector));
  if (exactId) return { selector, nodes: [exactId], ambiguous: false };

  const q = selector.trim().toLowerCase();
  const exactName = graph.nodes.filter((n) => n.name.toLowerCase() === q);
  if (exactName.length) return { selector, nodes: exactName, ambiguous: exactName.length > 1 };

  const suffix = graph.nodes.filter((n) => n.id.toLowerCase().endsWith(q) || n.source?.file?.toLowerCase().endsWith(q));
  return { selector, nodes: suffix, ambiguous: suffix.length > 1 };
}

export const resolveTargets = resolveOntologyTargets;

export interface InvariantViolation {
  invariantId: string;
  name: string;
  severity: "high" | "medium" | "low";
  status: CertificationStatus;
  text: string;
  nodes: string[];
  edges?: string[];
  provenance: Provenance;
  uncertainty: UncertaintyFlag[];
}

export interface InvariantEvalResult {
  checked: number;
  skippedDrafts: number;
  violations: InvariantViolation[];
  uncertainty: UncertaintyFlag[];
}

const TRAVERSAL_KINDS = new Set(["call", "data", "event", "network", "write"]);

function buildAdjacency(graph: FlowGraph): Map<string, FlowEdge[]> {
  const adj = new Map<string, FlowEdge[]>();
  for (const e of graph.edges) {
    if (!TRAVERSAL_KINDS.has(e.kind)) continue;
    (adj.get(e.from.node) ?? adj.set(e.from.node, []).get(e.from.node)!).push(e);
  }
  return adj;
}

function findPath(adj: Map<string, FlowEdge[]>, start: string, targetIds: Set<string>, maxDepth = 12): { path: string[]; edges: FlowEdge[]; truncated: boolean } {
  const visited = new Set<string>([start]);
  const queue: { node: string; path: string[]; edges: FlowEdge[]; depth: number }[] = [{ node: start, path: [start], edges: [], depth: 0 }];
  let truncated = false;
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur.depth > 0 && targetIds.has(cur.node)) return { path: cur.path, edges: cur.edges, truncated };
    if (cur.depth >= maxDepth) {
      if ((adj.get(cur.node)?.length ?? 0) > 0) truncated = true;
      continue;
    }
    for (const e of adj.get(cur.node) ?? []) {
      if (visited.has(e.to.node)) continue;
      visited.add(e.to.node);
      queue.push({ node: e.to.node, path: [...cur.path, e.to.node], edges: [...cur.edges, e], depth: cur.depth + 1 });
    }
  }
  return { path: [], edges: [], truncated };
}

function pathProvenance(edges: FlowEdge[], hasRuntime: boolean): { provenance: Provenance; staticOnly: boolean } {
  if (!edges.length) return { provenance: hasRuntime ? "observed" : "declared", staticOnly: !hasRuntime };
  if (edges.some((e) => e.provenance === "measured")) return { provenance: "measured", staticOnly: false };
  if (edges.some((e) => e.provenance === "observed" || (e.samples?.length ?? 0) > 0)) return { provenance: "observed", staticOnly: false };
  return { provenance: "declared", staticOnly: true };
}

/** Evaluate certified (and optionally draft) architectural invariants against a FlowGraph. */
export function evaluateInvariants(
  graph: FlowGraph,
  ontology: BreadthOntology,
  opts: { includeDrafts?: boolean } = {},
): InvariantViolation[] {
  const adj = buildAdjacency(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const hasRuntime =
    (graph.executions?.length ?? 0) > 0 || graph.edges.some((e) => e.provenance === "observed" || e.provenance === "measured");
  const violations: InvariantViolation[] = [];

  for (const inv of ontology.invariants) {
    if (inv.status === "draft" && !opts.includeDrafts) continue;
    const fromRes = resolveOntologyTargets(graph, inv.rule.from, ontology);
    if (!fromRes.nodes.length) continue;

    if (inv.rule.type === "must_traverse") {
      const throughRes = resolveOntologyTargets(graph, inv.rule.through, ontology);
      const throughIds = new Set(throughRes.nodes.map((n) => n.id));
      for (const src of fromRes.nodes) {
        const res = throughIds.size ? findPath(adj, src.id, throughIds) : { path: [], edges: [], truncated: false };
        if (!res.path.length) {
          const u = new Set<UncertaintyFlag>();
          if (!hasRuntime) u.add("static-only");
          if (fromRes.ambiguous || throughRes.ambiguous) u.add("ambiguous");
          if (res.truncated) u.add("truncated");
          violations.push({
            invariantId: inv.id,
            name: inv.name,
            severity: inv.severity,
            status: inv.status,
            text: `invariant violated [${inv.name}]: ${src.name} no longer traverses ${inv.rule.through}`,
            nodes: [src.id, ...throughRes.nodes.slice(0, 1).map((n) => n.id)],
            provenance: hasRuntime ? "observed" : "declared",
            uncertainty: [...u],
          });
        }
      }
    } else if (inv.rule.type === "must_not_call") {
      const targetRes = resolveOntologyTargets(graph, inv.rule.target, ontology);
      const targetIds = new Set(targetRes.nodes.map((n) => n.id));
      if (!targetIds.size) continue;
      for (const src of fromRes.nodes) {
        const res = findPath(adj, src.id, targetIds);
        if (res.path.length) {
          const ep = pathProvenance(res.edges, hasRuntime);
          const u = new Set<UncertaintyFlag>();
          if (ep.staticOnly) u.add("static-only");
          if (fromRes.ambiguous || targetRes.ambiguous) u.add("ambiguous");
          const chain = res.path.map((id) => byId.get(id)?.name ?? id).join(" → ");
          violations.push({
            invariantId: inv.id,
            name: inv.name,
            severity: inv.severity,
            status: inv.status,
            text: `invariant violated [${inv.name}]: forbidden path ${chain}`,
            nodes: res.path,
            edges: res.edges.map((e) => e.id),
            provenance: ep.provenance,
            uncertainty: [...u],
          });
        }
      }
    } else if (inv.rule.type === "must_not_reach_external") {
      const allow = new Set((inv.rule.allow ?? []).map((s) => s.toLowerCase()));
      const externals = graph.nodes.filter(
        (n) => n.kind === "external_api" && !allow.has(n.name.toLowerCase()) && !allow.has(n.id.toLowerCase()),
      );
      const extIds = new Set(externals.map((n) => n.id));
      if (!extIds.size) continue;
      for (const src of fromRes.nodes) {
        const res = findPath(adj, src.id, extIds);
        if (res.path.length) {
          const ep = pathProvenance(res.edges, hasRuntime);
          const u = new Set<UncertaintyFlag>();
          if (ep.staticOnly) u.add("static-only");
          if (fromRes.ambiguous) u.add("ambiguous");
          const dest = byId.get(res.path[res.path.length - 1])?.name ?? res.path[res.path.length - 1];
          violations.push({
            invariantId: inv.id,
            name: inv.name,
            severity: inv.severity,
            status: inv.status,
            text: `invariant violated [${inv.name}]: ${src.name} reaches external API ${dest}`,
            nodes: res.path,
            edges: res.edges.map((e) => e.id),
            provenance: ep.provenance,
            uncertainty: [...u],
          });
        }
      }
    }
  }

  return violations;
}

/** Convert invariant violations into BehaviorChange items so they rank first in `breadth diff`. */
export function violationsToChanges(violations: InvariantViolation[]): BehaviorChange[] {
  return violations.map((v) => ({
    kind: "invariant-violation",
    severity: v.severity,
    confidence: v.uncertainty.includes("ambiguous") ? "medium" : "high",
    provenance: v.provenance,
    ...(v.uncertainty.length ? { uncertainty: v.uncertainty } : {}),
    text: v.text,
    nodes: v.nodes,
    ...(v.edges?.length ? { edges: v.edges } : {}),
  }));
}

/** Search domain concepts by business name, alias, or description (used by `breadth_find` and `breadth_ontology`). */
export function searchConcepts(ontology: BreadthOntology, query: string): DomainConcept[] {
  const q = query.trim().toLowerCase();
  if (!q) return ontology.concepts;
  return ontology.concepts.filter(
    (c) =>
      c.id.toLowerCase().includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.description.toLowerCase().includes(q) ||
      (c.aliases ?? []).some((a) => a.toLowerCase().includes(q)),
  );
}

const SAFEGUARD_NAME = /auth|permission|authori[sz]e|verify|validat|check|risk|fraud|sanitiz|guard|acl|rate.?limit|quota|policy/i;

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
}

/**
 * Zero-config starter draft of `breadth.ontology.json` from a scanned graph.
 * Humans review and flip `"status": "draft"` -> `"status": "certified"` to enforce in CI and MCP.
 */
export function draftOntology(graph: FlowGraph): BreadthOntology {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const concepts: DomainConcept[] = [];
  const seenConcepts = new Set<string>();

  for (const n of graph.nodes) {
    if (n.kind === "service" || (n.kind === "datastore" && n.metadata?.subkind !== "global")) {
      const id = `concept:${slug(n.name)}`;
      if (seenConcepts.has(id)) continue;
      seenConcepts.add(id);
      concepts.push({
        id,
        name: n.name,
        description: n.description || `${n.kind} ${n.name}`,
        aliases: [n.name],
        nodes: [n.id],
        status: "draft",
      });
    }
  }

  const invariants: CertifiedInvariant[] = [];
  const seenInv = new Set<string>();
  for (const e of graph.edges) {
    if (e.kind !== "call") continue;
    const from = byId.get(e.from.node);
    const to = byId.get(e.to.node);
    if (!from || !to || from.kind !== "function" || to.kind !== "function") continue;
    if (!SAFEGUARD_NAME.test(to.name)) continue;
    const id = `inv:${slug(from.name)}-requires-${slug(to.name)}`;
    if (seenInv.has(id)) continue;
    seenInv.add(id);
    invariants.push({
      id,
      name: `${from.name} requires ${to.name}`,
      description: `Draft invariant: ${from.name} currently calls safeguard ${to.name}. Certify to enforce in PR diffs and MCP.`,
      severity: "high",
      rule: { type: "must_traverse", from: from.id, through: to.id },
      status: "draft",
    });
  }

  return { version: ONTOLOGY_VERSION, concepts, invariants };
}
