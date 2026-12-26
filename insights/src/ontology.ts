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
  | { type: "must_not_reach_external"; from: string; allow?: string[] }
  /** Every call path to `target` (from `from`, or from any entry point) must call `by` on the way. */
  | { type: "must_be_guarded"; target: string; by: string; from?: string };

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
    } else if (rule.type === "must_be_guarded") {
      if (typeof rule.target !== "string" || !rule.target.trim()) errors.push(`invariants[${i}].rule.target must be a non-empty string`);
      if (typeof rule.by !== "string" || !rule.by.trim()) errors.push(`invariants[${i}].rule.by must be a non-empty string`);
      if (rule.from !== undefined && (typeof rule.from !== "string" || !rule.from.trim())) errors.push(`invariants[${i}].rule.from must be a non-empty string`);
    } else {
      errors.push(`invariants[${i}].rule.type must be must_traverse, must_not_call, must_not_reach_external, or must_be_guarded`);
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
  if (!q) return { selector, nodes: [], ambiguous: false };
  // Records such as specs and requirements share names with code ("Checkout"), but rules are about code.
  const named = graph.nodes.filter((n) => n.name.toLowerCase() === q);
  const runnable = named.filter((n) => n.kind !== "artifact");
  let hits = runnable.length ? runnable : named;
  const sameCase = hits.filter((n) => n.name === selector.trim());
  if (sameCase.length) hits = sameCase;
  if (hits.length) return { selector, nodes: hits, ambiguous: hits.length > 1 };

  // The end of an id or a file path, on a boundary: "fraud.py#risk_score", "app/main.py".
  const endsWith = (s: string) => s === q || (s.endsWith(q) && /[/#:.\s]/.test(s[s.length - q.length - 1]));
  hits = graph.nodes.filter((n) => endsWith(n.id.toLowerCase()));
  if (!hits.length) {
    const inFile = graph.nodes.filter((n) => n.source?.file && endsWith(n.source.file.toLowerCase()));
    const files = inFile.filter((n) => n.metadata?.subkind === "file");
    hits = files.length ? files : inFile;
  }
  return { selector, nodes: hits, ambiguous: hits.length > 1 };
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

/** A rule that could not be checked: it names something missing from the graph, or several things at once. */
export interface UncheckedInvariant {
  invariantId: string;
  name: string;
  severity: "high" | "medium" | "low";
  text: string;
}

export interface InvariantEvalResult {
  checked: number;
  skippedDrafts: number;
  violations: InvariantViolation[];
  /** Never treat these as passing: nothing was verified. */
  unchecked: UncheckedInvariant[];
}

const TRAVERSAL_KINDS = new Set(["call", "data", "event", "network", "write"]);
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|(^|\/)test_[^/]*$|[._-](test|spec)\.[^/]*$/i;

interface Traffic {
  out: Map<string, FlowEdge[]>;
  in: Map<string, FlowEdge[]>;
}

function buildTraffic(graph: FlowGraph): Traffic {
  const t: Traffic = { out: new Map(), in: new Map() };
  const add = (m: Map<string, FlowEdge[]>, k: string, e: FlowEdge) => {
    const list = m.get(k);
    if (list) list.push(e);
    else m.set(k, [e]);
  };
  for (const e of graph.edges) {
    if (!TRAVERSAL_KINDS.has(e.kind)) continue;
    add(t.out, e.from.node, e);
    add(t.in, e.to.node, e);
  }
  return t;
}

/** The nodes and everything inside them: a rule about a service covers its functions. */
export function withDescendants(graph: FlowGraph, ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  const children = new Map<string, string[]>();
  for (const n of graph.nodes) if (n.parent) (children.get(n.parent) ?? children.set(n.parent, []).get(n.parent)!).push(n.id);
  for (const id of out) for (const c of children.get(id) ?? []) out.add(c);
  return out;
}

interface FoundPath {
  path: string[];
  edges: FlowEdge[];
}

/** Shortest path from any start to any target. */
function findPath(t: Traffic, starts: Iterable<string>, targets: Set<string>): FoundPath | undefined {
  const via = new Map<string, FlowEdge | undefined>();
  const queue: string[] = [];
  for (const s of starts) {
    via.set(s, undefined);
    queue.push(s);
  }
  for (const cur of queue) {
    for (const e of t.out.get(cur) ?? []) {
      const to = e.to.node;
      const hit = targets.has(to);
      if (via.has(to) && !hit) continue;
      const edges = [e];
      if (hit) {
        for (let up = via.get(cur); up; up = via.get(up.from.node)) edges.unshift(up);
        return { path: [edges[0].from.node, ...edges.map((x) => x.to.node)], edges };
      }
      via.set(to, e);
      queue.push(to);
    }
  }
  return undefined;
}

/**
 * A call path to a target on which nothing calls the guard first, or undefined.
 * A function on the path guards it when it always calls the guard, directly or through a helper
 * that does not itself lead to the target. Order inside a function is not visible in the graph.
 */
function findUnguarded(graph: FlowGraph, t: Traffic, targets: Set<string>, guards: Set<string>, from?: Set<string>): FoundPath | undefined {
  const leads = new Set(targets);
  for (const id of leads) for (const e of t.in.get(id) ?? []) leads.add(e.from.node);

  const always = (e: FlowEdge) => (e.kind === "call" || e.kind === "network") && !e.conditional;
  const guarding = new Set(guards);
  for (const id of guarding) for (const e of t.in.get(id) ?? []) if (always(e) && !leads.has(e.from.node)) guarding.add(e.from.node);
  const isGuarded = (id: string) => guards.has(id) || (t.out.get(id) ?? []).some((e) => always(e) && guarding.has(e.to.node));

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const next = new Map<string, FlowEdge | undefined>();
  const queue: string[] = [];
  for (const id of targets) {
    if (isGuarded(id)) continue;
    next.set(id, undefined);
    queue.push(id);
  }
  const pathFrom = (start: string): FoundPath => {
    const edges: FlowEdge[] = [];
    for (let e = next.get(start); e; e = next.get(e.to.node)) edges.push(e);
    return { path: [start, ...edges.map((e) => e.to.node)], edges };
  };
  /** Nodes on the way that are entered through a guarded caller. */
  const covered = new Set<string>();
  for (const cur of queue) {
    const incoming = (t.in.get(cur) ?? []).filter((e) => !TEST_FILE.test(byId.get(e.from.node)?.source?.file ?? ""));
    if (!targets.has(cur) && (from ? from.has(cur) : !incoming.length)) return pathFrom(cur);
    for (const e of incoming) {
      const up = e.from.node;
      if (isGuarded(up)) covered.add(cur);
      else if (!next.has(up)) {
        next.set(up, e);
        queue.push(up);
      }
    }
  }
  if (from) return undefined;
  // Functions that only call each other have no visible entry point. Unless a guarded caller leads
  // into them, nothing shows that the check runs.
  for (const id of covered) for (const e of t.out.get(id) ?? []) if (next.has(e.to.node)) covered.add(e.to.node);
  const loose = queue.find((id) => !targets.has(id) && !covered.has(id));
  return loose === undefined ? undefined : pathFrom(loose);
}

function pathProvenance(edges: FlowEdge[], hasRuntime: boolean): { provenance: Provenance; staticOnly: boolean } {
  if (!edges.length) return { provenance: hasRuntime ? "observed" : "declared", staticOnly: !hasRuntime };
  if (edges.some((e) => e.provenance === "measured")) return { provenance: "measured", staticOnly: false };
  if (edges.some((e) => e.provenance === "observed" || (e.samples?.length ?? 0) > 0)) return { provenance: "observed", staticOnly: false };
  return { provenance: "declared", staticOnly: true };
}

/** Check certified (and optionally draft) rules against a graph, including the ones that could not be checked. */
export function checkInvariants(graph: FlowGraph, ontology: BreadthOntology, opts: { includeDrafts?: boolean } = {}): InvariantEvalResult {
  const t = buildTraffic(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const hasRuntime =
    (graph.executions?.length ?? 0) > 0 || graph.edges.some((e) => e.provenance === "observed" || e.provenance === "measured");
  const result: InvariantEvalResult = { checked: 0, skippedDrafts: 0, violations: [], unchecked: [] };
  const chain = (path: string[]) => path.map((id) => byId.get(id)?.name ?? id).join(" → ");

  for (const inv of ontology.invariants) {
    if (inv.status === "draft" && !opts.includeDrafts) {
      result.skippedDrafts++;
      continue;
    }
    const rule = inv.rule;
    const problems: string[] = [];
    /** Resolve one part of the rule, or note why it cannot be checked. */
    const part = (selector: string): FlowNode[] => {
      const r = resolveOntologyTargets(graph, selector, ontology);
      if (!r.nodes.length) problems.push(`"${selector}" is not in the graph`);
      else if (r.ambiguous) problems.push(`"${selector}" matches ${r.nodes.length} nodes, use an id: ${r.nodes.slice(0, 3).map((n) => n.id).join(", ")}`);
      return r.nodes;
    };
    const violate = (text: string, nodes: string[], edges: FlowEdge[]) => {
      const ep = pathProvenance(edges, hasRuntime);
      result.violations.push({
        invariantId: inv.id,
        name: inv.name,
        severity: inv.severity,
        status: inv.status,
        text: `invariant violated [${inv.name}]: ${text}`,
        nodes,
        ...(edges.length ? { edges: edges.map((e) => e.id) } : {}),
        provenance: ep.provenance,
        uncertainty: ep.staticOnly ? ["static-only"] : [],
      });
    };
    const ids = (nodes: FlowNode[]) => withDescendants(graph, nodes.map((n) => n.id));

    const from = rule.from === undefined ? [] : part(rule.from);
    let run: () => void;
    if (rule.type === "must_traverse") {
      // A missing `through` is the violation itself: the check was deleted.
      const through = resolveOntologyTargets(graph, rule.through, ontology);
      if (through.ambiguous) part(rule.through);
      run = () => {
        const targets = ids(through.nodes);
        for (const src of from) {
          if (targets.size && findPath(t, ids([src]), targets)) continue;
          violate(`${src.name} no longer traverses ${through.nodes[0]?.name ?? rule.through}`, [src.id, ...through.nodes.slice(0, 1).map((n) => n.id)], []);
        }
      };
    } else if (rule.type === "must_not_call") {
      const target = part(rule.target);
      run = () => {
        for (const src of from) {
          const starts = ids([src]);
          const targets = new Set([...ids(target)].filter((id) => !starts.has(id) || target.some((n) => n.id === id)));
          const p = findPath(t, starts, targets);
          if (p) violate(`forbidden path ${chain(p.path)}`, p.path, p.edges);
        }
      };
    } else if (rule.type === "must_not_reach_external") {
      const allow = new Set((rule.allow ?? []).map((s) => s.toLowerCase()));
      const externals = new Set(
        graph.nodes.filter((n) => n.kind === "external_api" && !allow.has(n.name.toLowerCase()) && !allow.has(n.id.toLowerCase())).map((n) => n.id),
      );
      run = () => {
        for (const src of from) {
          const p = externals.size ? findPath(t, ids([src]), externals) : undefined;
          if (p) violate(`${src.name} reaches unapproved external API ${byId.get(p.path[p.path.length - 1])?.name} (${chain(p.path)})`, p.path, p.edges);
        }
      };
    } else {
      const target = part(rule.target);
      const by = resolveOntologyTargets(graph, rule.by, ontology);
      if (by.ambiguous) part(rule.by);
      run = () => {
        const p = findUnguarded(graph, t, ids(target), ids(by.nodes), rule.from === undefined ? undefined : ids(from));
        if (p) violate(`${target[0].name} can be reached without ${by.nodes[0]?.name ?? rule.by}: ${chain(p.path)}`, p.path, p.edges);
      };
    }

    if (problems.length) {
      result.unchecked.push({ invariantId: inv.id, name: inv.name, severity: inv.severity, text: `rule not checked [${inv.name}]: ${problems.join("; ")}` });
      continue;
    }
    result.checked++;
    run();
  }
  return result;
}

/** The violations found by `checkInvariants`. */
export function evaluateInvariants(graph: FlowGraph, ontology: BreadthOntology, opts: { includeDrafts?: boolean } = {}): InvariantViolation[] {
  return checkInvariants(graph, ontology, opts).violations;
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
