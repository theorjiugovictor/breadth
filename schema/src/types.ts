// TypeScript mirror of flowgraph.schema.json. Keep the two in sync.

export const SCHEMA_VERSION = "1.0" as const;

export const NODE_KINDS = [
  "function",
  "module",
  "service",
  "datastore",
  "queue",
  "external_api",
  "network_endpoint",
  "infra_resource",
  "pipeline",
  "team",
  "system",
  "org",
  /** A record rather than a running thing (requirement, scenario, test, evidence...): see `role`. */
  "artifact",
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const LAYERS = ["code", "runtime", "network", "messaging", "infra", "delivery", "org", "resilience"] as const;
export type Layer = (typeof LAYERS)[number];

export const EDGE_KINDS = ["call", "data", "network", "event", "read", "write", "deploy", "depends_on"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** Epistemic provenance of an edge or claim: declared (static/config), observed (runtime traces/flows), measured (evaluated evidence). */
export const PROVENANCE_VALUES = ["declared", "observed", "measured"] as const;
export type Provenance = (typeof PROVENANCE_VALUES)[number];

/** Honest uncertainty flags surfaced when a graph or query result is incomplete or static-only. */
export const UNCERTAINTY_FLAGS = ["static-only", "truncated", "ambiguous"] as const;
export type UncertaintyFlag = (typeof UNCERTAINTY_FLAGS)[number];

export type Status = "ok" | "error" | "unset";

export interface Port {
  name: string;
  type?: string;
  description?: string;
  optional?: boolean;
  default?: string;
}

export interface SourceRef {
  file?: string;
  line?: number;
  endLine?: number;
  resource_ref?: string;
  url?: string;
}

export type Metadata = Record<string, unknown>;

export interface FlowNode {
  id: string;
  name: string;
  description?: string;
  kind: NodeKind;
  layer: Layer;
  parent?: string;
  aliases?: string[];
  inputs?: Port[];
  outputs?: Port[];
  source?: SourceRef;
  tags?: string[];
  metadata?: Metadata;
  /** What an `artifact` node is in its profile (requirement, scenario, evidence, ...). */
  role?: string;
}

export interface Endpoint {
  node: string;
  port?: string;
}

export interface Sample {
  value?: unknown;
  observedAt?: number;
  execution?: string;
  truncated?: boolean;
}

export interface FlowEdge {
  id: string;
  from: Endpoint;
  to: Endpoint;
  kind: EdgeKind;
  protocol?: string;
  label?: string;
  loop?: boolean;
  conditional?: boolean;
  count?: number;
  provenance?: Provenance;
  samples?: Sample[];
  metadata?: Metadata;
  /** Semantic relation from a profile (implements, verifies, supports, ...): never traffic. Kind is depends_on. */
  relation?: string;
}

export interface Step {
  id: string;
  node: string;
  parent?: string;
  via?: string;
  input?: unknown;
  output?: unknown;
  start?: number;
  end?: number;
  status?: Status;
  error?: string;
  metadata?: Metadata;
}

export interface Execution {
  id: string;
  name?: string;
  start?: number;
  end?: number;
  status?: Status;
  steps: Step[];
  metadata?: Metadata;
}

export type Severity = "info" | "warning" | "critical";
export type InsightCategory = "inefficiency" | "redundancy" | "risk";

/** A finding over the graph. Signals, not verdicts. */
export interface Insight {
  id: string;
  rule: string;
  category?: InsightCategory;
  severity: Severity;
  confidence?: "low" | "medium" | "high";
  title: string;
  detail?: string;
  /** Nodes to highlight; the first one is the subject. */
  nodes: string[];
  edges?: string[];
  execution?: string;
  steps?: string[];
  metadata?: Metadata;
}

export interface GraphSource {
  collector: string;
  collectorVersion?: string;
  target?: string;
  collectedAt?: string;
}

export interface FlowGraph {
  version: typeof SCHEMA_VERSION;
  generatedAt?: string;
  sources?: GraphSource[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  executions?: Execution[];
  insights?: Insight[];
  /** Profiles whose roles and relations the graph uses, e.g. "resilience-v1". */
  profiles?: string[];
  /** Set when the graph shows what changed between two versions (`breadth diff`). */
  diff?: GraphDiffInfo;
}

/** One behaviour-level change between two versions, e.g. "save_order now writes to postgresql". */
export interface BehaviorChange {
  kind: string;
  severity: "high" | "medium" | "low";
  text: string;
  confidence?: "low" | "medium" | "high";
  provenance?: Provenance;
  uncertainty?: UncertaintyFlag[];
  /** Nodes to show; the first is the subject. */
  nodes: string[];
  edges?: string[];
  /** Code in other repositories of the workspace that depends on what changed. */
  usedBy?: { repo: string; node: string; name: string; file?: string }[];
}

export interface GraphDiffInfo {
  base?: string;
  head?: string;
  added: string[];
  removed: string[];
  changed: string[];
  edgesAdded: string[];
  edgesRemoved: string[];
  insightsAdded?: string[];
  insightsResolved?: string[];
  uncertainty?: UncertaintyFlag[];
  changes: BehaviorChange[];
  /** The change checked against what it was asked to do. */
  intent?: IntentCheck;
  /** The change checked against the spec change it implements (repositories with specs only). */
  spec?: SpecCheck;
}

export interface SpecCheck {
  changes: {
    id: string;
    title: string;
    /** openspec, spec-kit, kiro */
    format?: string;
    /** Why this pull request is taken to implement it. */
    reasons: string[];
    tasks?: { done: number; total: number };
    requirements?: { total: number; implemented: number; newlyImplemented: string[] };
    /** References in its requirements that match nothing yet. */
    missing?: string[];
    /** Questions still open in its requirements ([NEEDS CLARIFICATION: ...]). */
    questions?: string[];
    /** All tasks checked and every requirement implemented. */
    complete?: boolean;
  }[];
  /** Indexes into `changes` (the behaviour changes) outside the spec change's scope. */
  outOfScope: number[];
  /** Whether the spec change names anything to scope by (Implemented by / Target). */
  scoped?: boolean;
  /** The repository keeps specs, but no spec change matches this pull request. */
  noChange?: boolean;
}

export interface IntentCheck {
  /** What was asked: the PR description or the agent's task. */
  request: string;
  summary?: string;
  /** Indexes into `changes` that do what was asked. */
  matches?: number[];
  /** Changes nothing in the request explains. */
  unrequested?: { change: number; why?: string }[];
  /** Things asked for that no change shows. */
  missing?: string[];
  model?: string;
}

export function emptyGraph(): FlowGraph {
  return { version: SCHEMA_VERSION, nodes: [], edges: [] };
}
