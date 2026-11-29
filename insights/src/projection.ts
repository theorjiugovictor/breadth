import type { FlowGraph, FlowNode, Insight } from "@breadth/schema";
import { RULES, runInsights, type InsightOptions, type RuleOptions } from "./index.js";

/**
 * Versioned, deterministic insight projections for apples-to-apples CI and PR baselines.
 * Pure TypeScript (no Node built-ins) so it runs identically in the CLI and the browser.
 */

export const PROJECTION_SCHEMA = "breadth-insight-projection/1" as const;
export const PROJECTION_DIFF_SCHEMA = "breadth-insight-diff/1" as const;
export const RULE_PACK_SCHEMA = "breadth-rule-pack/1" as const;

export interface RulePack {
  schema: typeof RULE_PACK_SCHEMA;
  rules: string[];
  thresholds: RuleOptions;
  sha256: string;
}

export interface ProjectionBounds {
  maxFindings: number;
  maxNodesPerFinding: number;
  maxDiffEntries: number;
}

export const DEFAULT_PROJECTION_BOUNDS: Readonly<ProjectionBounds> = Object.freeze({
  maxFindings: 2000,
  maxNodesPerFinding: 100,
  maxDiffEntries: 2000,
});

export interface ProjectionFinding {
  findingKey: string;
  insightId: string;
  rule: string;
  category: string;
  layer: string;
  severity: string;
  confidence: string;
  service: string;
  subjectNodeId: string;
  title: string;
  detail: string | null;
  nodes: string[];
  edges: string[] | null;
  execution: string | null;
}

export interface ProjectionTruncation {
  dimension: "findings" | "finding_nodes" | "diff_entries";
  total: number;
  returned: number;
  omitted: number;
  findingKey?: string;
}

export interface InsightProjection {
  schema: typeof PROJECTION_SCHEMA;
  projectionId: string;
  graphSha256: string;
  rulePack: RulePack;
  bounds: ProjectionBounds;
  contentSha256: string;
  counts: { total: number; returned: number; omitted: number };
  truncated: boolean;
  truncation: ProjectionTruncation[];
  findings: ProjectionFinding[];
}

export interface ProjectionDiffEntry {
  findingKey: string;
  status: "added" | "changed" | "not_present_in_after";
  /** "indeterminate" if either input projection or the diff itself was truncated. */
  absence: "observed" | "indeterminate" | null;
  changedFields: string[];
  before: ProjectionFinding | null;
  after: ProjectionFinding | null;
}

export interface InsightProjectionDiff {
  schema: typeof PROJECTION_DIFF_SCHEMA;
  diffId: string;
  beforeProjectionId: string;
  afterProjectionId: string;
  comparable: boolean;
  comparabilityWarnings: string[];
  status: "complete" | "partial";
  absence: "observed" | "indeterminate";
  truncated: boolean;
  truncation: ProjectionTruncation[];
  counts: { added: number; changed: number; resolved: number; total: number; returned: number; omitted: number };
  entries: ProjectionDiffEntry[];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic sorted-key JSON serialization for hashing and equality checks. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonicalJson requires finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort(compareText);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
  }
  throw new TypeError(`canonicalJson cannot encode ${typeof value}`);
}

/** Pure-JS SHA-256 (UTF-8 input -> lowercase 64-char hex). Browser- and Node-safe. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^ ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^ (W[i - 15] >>> 3);
      const s1 = ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^ ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H, (x) => x.toString(16).padStart(8, "0")).join("");
}

function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export function findingKey(rule: string, insightId: string): string {
  return canonicalHash({ rule, id: insightId });
}

export function createRulePack(opts: InsightOptions = {}): RulePack {
  const known = new Set(RULES.map((r) => r.id));
  const rules = [...new Set(opts.rules ?? RULES.map((r) => r.id))].sort(compareText);
  for (const r of rules) {
    if (!known.has(r)) throw new TypeError(`unknown rule "${r}"`);
  }
  const thresholds: RuleOptions = {};
  for (const [rule, vals] of Object.entries(opts.thresholds ?? {}).sort(([a], [b]) => compareText(a, b))) {
    if (!rules.includes(rule) || !vals) continue;
    const sorted: Record<string, number> = {};
    for (const [k, v] of Object.entries(vals).sort(([a], [b]) => compareText(a, b))) {
      if (typeof v === "number" && Number.isFinite(v)) sorted[k] = v;
    }
    if (Object.keys(sorted).length) thresholds[rule] = sorted;
  }
  const unsigned = { schema: RULE_PACK_SCHEMA, rules, thresholds };
  return { ...unsigned, sha256: canonicalHash(unsigned) };
}

function serviceOf(subject: FlowNode, nodes: Map<string, FlowNode>): string {
  const seen = new Set<string>();
  let cur: FlowNode | undefined = subject;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.kind === "service") return cur.id;
    cur = cur.parent ? nodes.get(cur.parent) : undefined;
  }
  return typeof subject.metadata?.service === "string" ? subject.metadata.service : "unknown";
}

export interface BuildProjectionOptions extends InsightOptions {
  /** Precomputed insights; if omitted, runInsights(graph, opts) is called. */
  insights?: Insight[];
  bounds?: Partial<ProjectionBounds>;
}

/** Build a deterministic, versioned insight projection from a FlowGraph. */
export function buildInsightProjection(graph: FlowGraph, opts: BuildProjectionOptions = {}): InsightProjection {
  const rulePack = createRulePack(opts);
  const bounds: ProjectionBounds = { ...DEFAULT_PROJECTION_BOUNDS, ...opts.bounds };
  const insights = opts.insights ?? runInsights(graph, { rules: rulePack.rules, thresholds: rulePack.thresholds });
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const truncation: ProjectionTruncation[] = [];

  const all: ProjectionFinding[] = [];
  for (const ins of insights) {
    const validNodes = [...new Set(ins.nodes)].filter((id) => nodes.has(id));
    if (!validNodes.length) continue;
    const subject = nodes.get(validNodes[0])!;
    const key = findingKey(ins.rule, ins.id);
    const retainedNodes = validNodes.slice(0, bounds.maxNodesPerFinding);
    if (validNodes.length > retainedNodes.length) {
      truncation.push({
        dimension: "finding_nodes",
        total: validNodes.length,
        returned: retainedNodes.length,
        omitted: validNodes.length - retainedNodes.length,
        findingKey: key,
      });
    }
    all.push({
      findingKey: key,
      insightId: ins.id,
      rule: ins.rule,
      category: ins.category ?? "uncategorized",
      layer: subject.layer,
      severity: ins.severity,
      confidence: ins.confidence ?? "medium",
      service: serviceOf(subject, nodes),
      subjectNodeId: subject.id,
      title: ins.title,
      detail: ins.detail ?? null,
      nodes: retainedNodes,
      edges: ins.edges ? [...ins.edges] : null,
      execution: ins.execution ?? null,
    });
  }

  all.sort((a, b) => compareText(a.findingKey, b.findingKey));
  const findings = all.slice(0, bounds.maxFindings);
  if (all.length > findings.length) {
    truncation.push({
      dimension: "findings",
      total: all.length,
      returned: findings.length,
      omitted: all.length - findings.length,
    });
  }

  // Hash stable graph structure (ignoring volatile generatedAt timestamps).
  const graphSha256 = canonicalHash({
    version: graph.version,
    nodes: graph.nodes,
    edges: graph.edges,
    executions: graph.executions ?? [],
  });
  const contentSha256 = canonicalHash({ findings, truncation });
  const identity = {
    schema: PROJECTION_SCHEMA,
    graphSha256,
    rulePack,
    bounds,
    contentSha256,
  };
  return {
    ...identity,
    projectionId: canonicalHash(identity),
    counts: { total: all.length, returned: findings.length, omitted: all.length - findings.length },
    truncated: truncation.length > 0,
    truncation,
    findings,
  };
}

function diffFields(a: ProjectionFinding, b: ProjectionFinding): string[] {
  const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
  fields.delete("findingKey");
  return [...fields]
    .filter((f) => canonicalJson(a[f as keyof ProjectionFinding]) !== canonicalJson(b[f as keyof ProjectionFinding]))
    .sort(compareText);
}

/** Compare two versioned insight projections, checking rule-pack comparability and truncation honesty. */
export function diffInsightProjections(
  before: InsightProjection,
  after: InsightProjection,
  opts: { maxEntries?: number } = {},
): InsightProjectionDiff {
  const maxEntries = opts.maxEntries ?? DEFAULT_PROJECTION_BOUNDS.maxDiffEntries;
  const comparabilityWarnings: string[] = [];
  if (before.rulePack.sha256 !== after.rulePack.sha256) {
    comparabilityWarnings.push(
      `rule packs differ (${before.rulePack.sha256.slice(0, 8)} vs ${after.rulePack.sha256.slice(0, 8)}): added/resolved findings may reflect rule or threshold changes rather than code changes`,
    );
  }
  if (before.truncated || after.truncated) {
    comparabilityWarnings.push("one or both projections were truncated; absent findings are marked indeterminate");
  }

  const beforeMap = new Map(before.findings.map((f) => [f.findingKey, f]));
  const afterMap = new Map(after.findings.map((f) => [f.findingKey, f]));
  const keys = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort(compareText);
  const inputTruncated = before.truncated || after.truncated;

  const allEntries: ProjectionDiffEntry[] = [];
  for (const key of keys) {
    const oldF = beforeMap.get(key);
    const newF = afterMap.get(key);
    if (oldF && !newF) {
      allEntries.push({
        findingKey: key,
        status: "not_present_in_after",
        absence: inputTruncated ? "indeterminate" : "observed",
        changedFields: [],
        before: oldF,
        after: null,
      });
    } else if (!oldF && newF) {
      allEntries.push({
        findingKey: key,
        status: "added",
        absence: null,
        changedFields: [],
        before: null,
        after: newF,
      });
    } else if (oldF && newF && canonicalJson(oldF) !== canonicalJson(newF)) {
      allEntries.push({
        findingKey: key,
        status: "changed",
        absence: null,
        changedFields: diffFields(oldF, newF),
        before: oldF,
        after: newF,
      });
    }
  }

  const entries = allEntries.slice(0, maxEntries);
  const truncation: ProjectionTruncation[] = [...before.truncation, ...after.truncation];
  if (allEntries.length > entries.length) {
    truncation.push({
      dimension: "diff_entries",
      total: allEntries.length,
      returned: entries.length,
      omitted: allEntries.length - entries.length,
    });
    for (const e of entries) if (e.status === "not_present_in_after") e.absence = "indeterminate";
  }

  const truncated = truncation.length > 0;
  const added = allEntries.filter((e) => e.status === "added").length;
  const changed = allEntries.filter((e) => e.status === "changed").length;
  const resolved = allEntries.filter((e) => e.status === "not_present_in_after").length;

  const payload = {
    schema: PROJECTION_DIFF_SCHEMA,
    beforeProjectionId: before.projectionId,
    afterProjectionId: after.projectionId,
    comparable: comparabilityWarnings.length === 0,
    comparabilityWarnings,
    status: truncated ? ("partial" as const) : ("complete" as const),
    absence: truncated ? ("indeterminate" as const) : ("observed" as const),
    truncated,
    truncation,
    counts: { added, changed, resolved, total: allEntries.length, returned: entries.length, omitted: allEntries.length - entries.length },
    entries,
  };
  return { ...payload, diffId: canonicalHash(payload) };
}
