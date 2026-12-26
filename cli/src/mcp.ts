import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { FlowEdge, FlowGraph, FlowNode, Insight, UncertaintyFlag } from "@breadth/schema";
import { runCollectors, type CollectorOptions } from "@breadth/collectors";
import { applySketch, checkConvergence, checkInvariants, COMPONENT_LAYER, emptyTargetPlan, renderAgentBrief, runInsights, searchConcepts, TARGET_PLAN_FILE, validateTargetPlan, type BreadthOntology, type TargetPlan } from "@breadth/insights";
import { loadOntology } from "./config.js";
import { AGENTS } from "./hook.js";
import { LOCAL_HEADER } from "./serve.js";
import { diffRefs } from "./diff.js";

/**
 * `breadth mcp`: a Model Context Protocol server (stdio) for any coding agent.
 *
 * Agents get the graph as tools (find, callers and callees, impact of a change, insights),
 * and can report what they are working on to the live canvas. MCP only hears from an agent
 * when it calls a tool, so edits are still captured by hooks and file watching; this adds
 * what those cannot: the agent's own view of its task, and the graph as context for it.
 */

export interface McpOptions {
  root: string;
  port: string;
  version: string;
  collectorOptions?: CollectorOptions;
  /** Defaults to the process's stdin/stdout. */
  input?: NodeJS.ReadableStream;
  output?: { write(chunk: string): unknown };
}

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, ctx: Ctx) => Promise<string>;
}

interface Ctx {
  graph: () => Promise<{ graph: FlowGraph; live: boolean }>;
  ontology: () => BreadthOntology | undefined;
  targetPlan: () => Promise<TargetPlan | null>;
  /** Save an edited sketch. Returns the current one instead when somebody else saved first. */
  savePlan: (plan: TargetPlan) => Promise<{ saved?: TargetPlan; conflict?: TargetPlan; live: boolean }>;
  report: (summary: string, files: string[]) => Promise<boolean>;
  changes: (base?: string) => Promise<string>;
}

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

function where(n: FlowNode): string {
  return n.source?.file ? ` ${n.source.file}${n.source.line ? `:${n.source.line}` : ""}` : "";
}
function line(n: FlowNode): string {
  return `- ${n.name} (${n.metadata?.subkind ?? n.kind})${where(n)}  [${n.id}]`;
}

function findNodes(g: FlowGraph, q: string, limit = 20): FlowNode[] {
  const query = q.trim().toLowerCase();
  const scored: [number, FlowNode][] = [];
  for (const n of g.nodes) {
    const name = n.name.toLowerCase();
    let s: number | undefined;
    if (n.id === q) s = -1;
    else if (name === query) s = 0;
    else if (name.startsWith(query)) s = 1;
    else if (name.includes(query)) s = 2;
    else if (n.source?.file?.toLowerCase().includes(query) || n.id.toLowerCase().includes(query)) s = 3;
    if (s !== undefined) scored.push([s * 1000 + Math.min(999, name.length), n]);
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, limit).map(([, n]) => n);
}

function resolveNodeDetailed(g: FlowGraph, ref: string): { node?: FlowNode; ambiguous: boolean; alternatives: FlowNode[] } {
  const exact = g.nodes.find((n) => n.id === ref || n.aliases?.includes(ref));
  if (exact) return { node: exact, ambiguous: false, alternatives: [] };
  const exactName = g.nodes.filter((n) => n.name === ref);
  if (exactName.length === 1) return { node: exactName[0], ambiguous: false, alternatives: [] };
  if (exactName.length > 1) return { node: exactName[0], ambiguous: true, alternatives: exactName.slice(1, 5) };
  const hits = findNodes(g, ref, 5);
  return { node: hits[0], ambiguous: hits.length > 1 && hits[0].name.toLowerCase() === hits[1].name.toLowerCase(), alternatives: hits.slice(1, 5) };
}

function resolveNode(g: FlowGraph, ref: string): FlowNode | undefined {
  return resolveNodeDetailed(g, ref).node;
}

function edgeProvenanceTag(e: FlowEdge): string {
  return `[${e.provenance ?? ((e.samples?.length ?? 0) > 0 ? "observed" : "declared")}]`;
}

function formatUncertainty(flags: UncertaintyFlag[]): string {
  return flags.length ? `Uncertainty: ${[...new Set(flags)].join(", ")}` : "";
}

/** Edges between nodes, with calls into a node's children counted as calls into the node. */
function edgeIndex(g: FlowGraph) {
  const incoming = new Map<string, FlowEdge[]>();
  const outgoing = new Map<string, FlowEdge[]>();
  for (const e of g.edges) {
    if (e.from.node === e.to.node) continue;
    (incoming.get(e.to.node) ?? incoming.set(e.to.node, []).get(e.to.node)!).push(e);
    (outgoing.get(e.from.node) ?? outgoing.set(e.from.node, []).get(e.from.node)!).push(e);
  }
  return { incoming, outgoing };
}

function insightLine(i: Insight, byId: Map<string, FlowNode>): string {
  const subject = byId.get(i.nodes[0]);
  return `- [${i.severity}] ${i.title}${subject ? ` — ${subject.name}${where(subject)}` : ""}${i.detail ? `\n  ${i.detail.split("\n")[0]}` : ""}`;
}


/** Requirements a node implements or verifies, or every open spec change (breadth_requirements). */
export function requirementsText(g: FlowGraph, ref?: string): string {
  const reqs = g.nodes.filter((n) => n.role === "requirement");
  if (!reqs.length) return "This repository keeps no specs (OpenSpec, Spec Kit or Kiro), so there are no requirements to check against.";
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const { incoming } = edgeIndex(g);
  const stale = new Set((g.insights ?? []).filter((i) => i.id.startsWith("evidence-status:stale:")).map((i) => i.nodes[0]));
  const reqOf = (n: FlowNode | undefined) => (n?.role === "scenario" ? byId.get(n.parent ?? "") : n);
  const describe = (r: FlowNode): string[] => {
    const into = incoming.get(r.id) ?? [];
    const scenarios = g.nodes.filter((n) => n.role === "scenario" && n.parent === r.id);
    const by = (rel: string, ids: string[]) => [...new Set(g.edges.filter((e) => e.relation === rel && ids.includes(e.to.node)).map((e) => byId.get(e.from.node)?.name ?? e.from.node))];
    const evidence = into.filter((e) => e.relation === "supports" || e.relation === "contradicts").map((e) => byId.get(e.from.node)).filter(Boolean) as FlowNode[];
    const unresolved = (r.metadata?.unresolved as string[] | undefined) ?? [];
    const change = byId.get(r.parent ?? "")?.metadata?.change ?? r.metadata?.change;
    return [
      `- ${r.name}${where(r)}  [${r.id}]${change ? ` (change ${String(change)})` : ""}`,
      r.description ? `  ${r.description.slice(0, 300)}` : "",
      ...scenarios.slice(0, 8).map((s) => `  scenario: ${s.name}${(s.metadata?.slos as { text: string }[] | undefined)?.length ? ` — ${(s.metadata!.slos as { text: string }[]).map((x) => x.text).join(", ")}` : ""}`),
      r.metadata?.clarify ? `  open questions: ${(r.metadata.clarify as string[]).join("; ")}` : "",
      r.metadata?.tasks ? `  tasks: ${(r.metadata.tasks as { done: number; total: number }).done}/${(r.metadata.tasks as { done: number; total: number }).total}` : "",
      `  implemented by: ${by("implements", [r.id]).join(", ") || "nothing found"}`,
      `  verified by: ${by("verifies", [r.id, ...scenarios.map((s) => s.id)]).join(", ") || "no test"}`,
      evidence.length ? `  evidence: ${evidence.map((e) => `${String(e.metadata?.verdict ?? "?")}${stale.has(e.id) ? " (stale: behaviour changed since)" : ""} from run ${String(e.metadata?.run ?? e.name)}`).join("; ")}` : "  evidence: none",
      unresolved.length ? `  refers to ${unresolved.join(", ")}, which ${unresolved.length === 1 ? "does" : "do"} not exist` : "",
    ].filter(Boolean);
  };
  if (ref) {
    const n = resolveNode(g, ref);
    if (!n) return "Unknown node. Use breadth_find first.";
    if (n.role === "requirement" || n.role === "scenario") return describe(reqOf(n)!).join("\n");
    const ids = new Set([n.id, ...g.nodes.filter((x) => x.parent === n.id).map((x) => x.id)]);
    const hit = new Map<string, FlowNode>();
    for (const e of g.edges) if ((e.relation === "implements" || e.relation === "verifies") && ids.has(e.from.node)) {
      const r = reqOf(byId.get(e.to.node));
      if (r) hit.set(r.id, r);
    }
    if (!hit.size) return `${n.name} implements or verifies no requirement that breadth knows of (link one with "Implemented by: ${n.name}" in the spec).`;
    return [`${n.name} is linked to ${hit.size} requirement(s):`, ...[...hit.values()].flatMap(describe)].join("\n");
  }
  const changes = g.nodes.filter((n) => n.role === "change" && !n.metadata?.archived);
  const head = changes.map((c) => {
    const t = c.metadata?.tasks as { done: number; total: number } | undefined;
    const own = reqs.filter((r) => (byId.get(r.parent ?? "")?.metadata?.change ?? r.metadata?.change) === c.metadata?.change);
    return `- ${String(c.metadata?.format ?? "spec")} change ${String(c.metadata?.change ?? c.id)}: ${c.name}${t?.total ? ` · tasks ${t.done}/${t.total}` : ""} · ${own.length} requirement(s)`;
  });
  return [
    changes.length ? `Open spec changes:\n${head.join("\n")}\n` : "No open spec changes.\n",
    `Requirements (${reqs.length}${reqs.length > 40 ? ", first 40" : ""}):`,
    ...reqs.slice(0, 40).flatMap(describe),
  ].join("\n");
}

const TOOLS: Tool[] = [
  {
    name: "breadth_changes",
    description:
      "What your uncommitted and committed changes do in behaviour, compared with a git ref (default: the merge base with the main branch): new database writes, new external API calls, new endpoints, removed call paths, changed signatures and their callers, new loops doing I/O, new findings. Call it before you say a task is done, and mention anything surprising to the user.",
    inputSchema: schema({ base: { type: "string", description: "Git ref to compare with, e.g. HEAD, main, origin/main. Default: merge base with the main branch." } }),
    async run(args, ctx) {
      return ctx.changes(args.base ? String(args.base) : undefined);
    },
  },
  {
    name: "breadth_report_task",
    description:
      "Tell the developer what you are about to work on. Call this once at the start of every task with a one-line summary, and again when the plan changes. It shows up on the live breadth canvas next to the code you change. Cheap and safe: it never fails the task.",
    inputSchema: schema(
      {
        summary: { type: "string", description: "One line: what you are doing and why, e.g. 'Add a cancel endpoint that refunds the order'." },
        files: { type: "array", items: { type: "string" }, description: "Files you expect to touch (optional)." },
      },
      ["summary"],
    ),
    async run(args, ctx) {
      const ok = await ctx.report(String(args.summary ?? "").slice(0, 500), (args.files as string[] | undefined) ?? []);
      return ok ? "Shown on the live canvas." : "Noted (breadth watch is not running, so nothing is shown live).";
    },
  },
  {
    name: "breadth_overview",
    description: "Summary of the codebase graph: top-level systems, services and folders, node counts, and the most important insights. Use it to orient yourself in an unfamiliar repository.",
    inputSchema: schema({}),
    async run(_args, ctx) {
      const { graph: g } = await ctx.graph();
      const byId = new Map(g.nodes.map((n) => [n.id, n]));
      const kinds = new Map<string, number>();
      for (const n of g.nodes) kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + 1);
      const roots = g.nodes.filter((n) => !n.parent || !byId.has(n.parent));
      const kids = new Map<string, number>();
      for (const n of g.nodes) if (n.parent) kids.set(n.parent, (kids.get(n.parent) ?? 0) + 1);
      const sev = { critical: 0, warning: 1, info: 2 } as const;
      const insights = [...(g.insights ?? [])].sort((a, b) => sev[a.severity] - sev[b.severity]);
      return [
        `${g.nodes.length} nodes, ${g.edges.length} edges, ${g.executions?.length ?? 0} recorded runs.`,
        `By kind: ${[...kinds].map(([k, c]) => `${k} ${c}`).join(", ")}.`,
        "",
        "Top level:",
        ...roots.slice(0, 40).map((n) => `${line(n)}${kids.get(n.id) ? ` (${kids.get(n.id)} inside)` : ""}`),
        "",
        `Insights: ${insights.length}`,
        ...insights.slice(0, 10).map((i) => insightLine(i, byId)),
      ].join("\n");
    },
  },
  {
    name: "breadth_find",
    description: "Find functions, classes, files, endpoints, datastores, services, or certified business concepts (from breadth.ontology.json) by name, alias, or path. Returns ids to use with the other breadth tools.",
    inputSchema: schema({ query: { type: "string" }, limit: { type: "number", description: "Default 20." } }, ["query"]),
    async run(args, ctx) {
      const { graph } = await ctx.graph();
      const q = String(args.query ?? "");
      const hits = findNodes(graph, q, Number(args.limit ?? 20));
      const ont = ctx.ontology();
      const concepts = ont ? searchConcepts(ont, q) : [];
      const out: string[] = [];
      if (concepts.length) {
        out.push("Concepts (breadth.ontology.json):");
        for (const c of concepts.slice(0, 10)) {
          out.push(`- [${c.status}] ${c.name} (${c.id}): ${c.description} -> ${c.nodes.join(", ")}`);
        }
        if (hits.length) out.push("");
      }
      if (hits.length) out.push(...hits.map(line));
      return out.length ? out.join("\n") : "No matches.";
    },
  },
  {
    name: "breadth_target_plan",
    description:
      "Read the developer's active Architect Mode target plan (ghost components, target edges, and pinned invariants) and report plan completion: the percentage of plan items that exist in the actual codebase, what remains, and any invariant violations. Build it only when its status is approved; while it is a draft, help with breadth_sketch instead. Call it again after building to verify plan completion reaches 100%.",
    inputSchema: schema({}),
    async run(_args, ctx) {
      const plan = await ctx.targetPlan();
      if (!plan) return "There is no sketch yet. The developer can draw one in `breadth watch` (Architect 3D), or you can start one with breadth_sketch.";
      const { graph } = await ctx.graph();
      const convergence = checkConvergence(graph, plan, ctx.ontology());
      return renderAgentBrief(plan, convergence);
    },
  },
  {
    name: "breadth_sketch",
    description:
      "Draw on the sketch you share with the developer in Architect mode, before any code is written: add components, wire them, mark nodes for removal, pin rules and ask questions. Use it when the developer wants to plan or sketch a change. The developer sees it at once, can change everything, and alone approves it. Refer to existing nodes by id (breadth_find) or by a unique name. Do not write code for a sketch until breadth_target_plan says it is approved.",
    inputSchema: schema({
      title: { type: "string" },
      intent: { type: "string", description: "What the change is for. Kept only if the developer has not written it." },
      add: {
        type: "array",
        items: schema(
          { name: { type: "string" }, kind: { type: "string", enum: Object.keys(COMPONENT_LAYER) }, description: { type: "string" }, inside: { type: "string", description: "Existing service, module or file it belongs to." } },
          ["name", "kind"],
        ),
      },
      wire: {
        type: "array",
        items: schema({ from: { type: "string" }, to: { type: "string" }, label: { type: "string" }, kind: { type: "string", description: "Leave out: it follows from the two ends." } }, ["from", "to"]),
      },
      remove: { type: "array", items: { type: "string" }, description: "Existing nodes that the change deletes." },
      rules: {
        type: "array",
        items: schema(
          {
            name: { type: "string" },
            why: { type: "string" },
            rule: {
              type: "object",
              description:
                'One of {"type":"must_be_guarded","target":..,"by":..,"from"?:..}, {"type":"must_traverse","from":..,"through":..}, {"type":"must_not_call","from":..,"target":..}, {"type":"must_not_reach_external","from":..,"allow"?:[..]}.',
            },
          },
          ["rule"],
        ),
      },
      questions: { type: "array", items: { type: "string" }, description: "Decisions only the developer can make. Read the answers with breadth_target_plan." },
      drop: { type: "array", items: { type: "string" }, description: "Items already on the sketch to take off again, by name or id." },
    }),
    async run(args, ctx) {
      const { graph } = await ctx.graph();
      let plan = (await ctx.targetPlan()) ?? emptyTargetPlan("Sketch");
      for (let attempt = 0; attempt < 4; attempt++) {
        const r = applySketch(plan, graph, args, "agent");
        const notes = r.problems.length ? ["", "Not applied:", ...r.problems.map((p) => `- ${p}`)] : [];
        if (!r.applied.length) return ["Nothing changed on the sketch.", ...notes].join("\n");
        const s = await ctx.savePlan(r.plan);
        if (s.conflict) {
          plan = s.conflict;
          continue;
        }
        return [
          "Sketch updated:",
          ...r.applied.map((a) => `- ${a}`),
          ...notes,
          "",
          s.live ? "The developer sees it in Architect mode now." : "Saved. The developer sees it in Architect mode when `breadth watch` starts.",
          "It is a draft: wait for the developer's approval before writing code.",
        ].join("\n");
      }
      return "The developer is editing the sketch right now. Try again in a moment.";
    },
  },
  {
    name: "breadth_ontology",
    description: "List certified domain concepts and architectural invariants from breadth.ontology.json, and check whether any certified invariants are currently violated. Call before editing critical flows.",
    inputSchema: schema({
      query: { type: "string", description: "Optional business keyword to filter concepts." },
      includeDrafts: { type: "boolean", description: "Include uncertified draft invariants in evaluation." },
    }),
    async run(args, ctx) {
      const ont = ctx.ontology();
      if (!ont) return "No breadth.ontology.json found in this repository. Run `breadth ontology draft` to scaffold one.";
      const { graph } = await ctx.graph();
      const concepts = searchConcepts(ont, String(args.query ?? ""));
      const { violations, unchecked, checked } = checkInvariants(graph, ont, { includeDrafts: Boolean(args.includeDrafts) });
      const out: string[] = [
        `Ontology: ${ont.concepts.length} concept(s), ${ont.invariants.filter((i) => i.status === "certified").length} certified / ${ont.invariants.length} total invariant(s).`,
      ];
      if (concepts.length) {
        out.push("", "Concepts:");
        for (const c of concepts.slice(0, 25)) {
          out.push(`- [${c.status}] ${c.name} (${c.id}): ${c.description} -> ${c.nodes.join(", ")}`);
        }
      }
      if (ont.invariants.length) {
        out.push("", "Invariants:");
        for (const inv of ont.invariants.slice(0, 25)) {
          out.push(`- [${inv.status}/${inv.severity}] ${inv.name} (${inv.id}): ${inv.description}`);
        }
      }
      if (violations.length) {
        out.push("", `Violations (${violations.length}):`);
        for (const v of violations) {
          const tags = [v.provenance, ...v.uncertainty].filter(Boolean).join(", ");
          out.push(`- [${v.severity}] ${v.text}${tags ? ` (${tags})` : ""}`);
        }
      } else if (checked) {
        out.push("", `${checked} rule(s) checked, no violations.`);
      }
      if (unchecked.length) out.push("", `Not checked (${unchecked.length}), so treat as unverified:`, ...unchecked.map((u) => `- [${u.severity}] ${u.text}`));
      return out.join("\n");
    },
  },
  {
    name: "breadth_node",
    description: "Everything breadth knows about one node: where it lives, inputs and outputs, what calls it, what it calls (with declared/observed/measured provenance), data it reads or writes, and insights about it. Accepts an id or a name.",
    inputSchema: schema({ node: { type: "string", description: "Node id or name." } }, ["node"]),
    async run(args, ctx) {
      const { graph: g } = await ctx.graph();
      const res = resolveNodeDetailed(g, String(args.node ?? ""));
      const n = res.node;
      if (!n) return "Unknown node. Use breadth_find first.";
      const byId = new Map(g.nodes.map((x) => [x.id, x]));
      const { incoming, outgoing } = edgeIndex(g);
      const inc = incoming.get(n.id) ?? [];
      const outEdges = outgoing.get(n.id) ?? [];
      const chain: string[] = [];
      for (let p = n.parent; p && byId.has(p) && chain.length < 10; p = byId.get(p)!.parent) chain.unshift(byId.get(p)!.name);
      const rel = (edges: FlowEdge[], side: "from" | "to") =>
        edges.slice(0, 40).map((e) => {
          const other = byId.get(e[side].node);
          return `- ${e.kind}${e.label ? ` ${e.label}` : ""} ${edgeProvenanceTag(e)} ${side === "from" ? "from" : "to"} ${other ? `${other.name}${where(other)}  [${other.id}]` : e[side].node}`;
        });
      const ports = (p?: { name: string; type?: string }[]) => (p?.length ? p.map((x) => `${x.name}${x.type ? `: ${x.type}` : ""}`).join(", ") : "none");
      const children = g.nodes.filter((x) => x.parent === n.id);
      const insights = (g.insights ?? []).filter((i) => i.nodes.includes(n.id));
      const allEdges = [...inc, ...outEdges];
      const flags: UncertaintyFlag[] = [];
      if (allEdges.length > 0 && !allEdges.some((e) => e.provenance === "observed" || e.provenance === "measured" || (e.samples?.length ?? 0) > 0)) {
        flags.push("static-only");
      }
      if (inc.length > 40 || outEdges.length > 40) flags.push("truncated");
      if (res.ambiguous) flags.push("ambiguous");
      return [
        line(n).slice(2),
        res.ambiguous ? `Note: ambiguous name — also matched ${res.alternatives.map((a) => `${a.name} [${a.id}]`).join(", ")}` : "",
        chain.length ? `Inside: ${chain.join(" › ")}` : "",
        n.description ? `Description: ${n.description}` : "",
        `Inputs: ${ports(n.inputs)}`,
        `Outputs: ${ports(n.outputs)}`,
        children.length ? `Contains ${children.length}: ${children.slice(0, 30).map((c) => c.name).join(", ")}` : "",
        "",
        `Incoming (${inc.length}${inc.length > 40 ? ", showing 40" : ""}):`,
        ...rel(inc, "from"),
        `Outgoing (${outEdges.length}${outEdges.length > 40 ? ", showing 40" : ""}):`,
        ...rel(outEdges, "to"),
        insights.length ? `\nInsights:\n${insights.map((i) => insightLine(i, byId)).join("\n")}` : "",
        flags.length ? `\n${formatUncertainty(flags)}` : "",
      ]
        .filter((x) => x !== "")
        .join("\n");
    },
  },
  {
    name: "breadth_impact",
    description:
      "What could break if this node changes: everything that calls it or reads its data, directly or through other nodes (up to `depth` hops), plus the endpoints and services those belong to, with explicit provenance and uncertainty flags. Use before changing a function's signature or behaviour.",
    inputSchema: schema({ node: { type: "string" }, depth: { type: "number", description: "Hops to follow, default 3, max 6." } }, ["node"]),
    async run(args, ctx) {
      const { graph: g } = await ctx.graph();
      const res = resolveNodeDetailed(g, String(args.node ?? ""));
      const n = res.node;
      if (!n) return "Unknown node. Use breadth_find first.";
      const byId = new Map(g.nodes.map((x) => [x.id, x]));
      const { incoming } = edgeIndex(g);
      const depth = Math.min(6, Math.max(1, Number(args.depth ?? 3)));
      const seen = new Map<string, number>([[n.id, 0]]);
      const traversedEdges: FlowEdge[] = [];
      let frontier = [n.id];
      let hitDepthBound = false;
      for (let d = 1; d <= depth && frontier.length; d++) {
        const next: string[] = [];
        for (const id of frontier)
          for (const e of incoming.get(id) ?? [])
            if (["call", "data", "read", "event", "network"].includes(e.kind) && !seen.has(e.from.node)) {
              seen.set(e.from.node, d);
              traversedEdges.push(e);
              next.push(e.from.node);
            }
        frontier = next;
      }
      if (frontier.length) {
        hitDepthBound = frontier.some((id) =>
          (incoming.get(id) ?? []).some((e) => ["call", "data", "read", "event", "network"].includes(e.kind) && !seen.has(e.from.node)),
        );
      }
      seen.delete(n.id);
      const flags: UncertaintyFlag[] = [];
      const observedCount = traversedEdges.filter((e) => e.provenance === "observed" || e.provenance === "measured" || (e.samples?.length ?? 0) > 0).length;
      if (observedCount === 0) flags.push("static-only");
      if (hitDepthBound || seen.size > 80) flags.push("truncated");
      if (res.ambiguous) flags.push("ambiguous");
      if (!seen.size) {
        return `Nothing in the graph depends on ${n.name}. (Dynamic calls and code outside the scanned folder are not visible.)\n${formatUncertainty(flags)}`;
      }
      const rows = [...seen].sort((a, b) => a[1] - b[1]).slice(0, 80);
      const entry = rows.filter(([id]) => byId.get(id)?.kind === "network_endpoint" || byId.get(id)?.kind === "service");
      return [
        `${seen.size} node(s) depend on ${n.name} (${observedCount} observed, ${traversedEdges.length - observedCount} declared edges):`,
        res.ambiguous ? `Note: ambiguous name — also matched ${res.alternatives.map((a) => `${a.name} [${a.id}]`).join(", ")}` : "",
        ...rows.map(([id, d]) => (byId.get(id) ? `${"  ".repeat(d - 1)}${line(byId.get(id)!)}` : `- ${id}`)),
        entry.length ? `\nReachable from: ${entry.map(([id]) => byId.get(id)!.name).join(", ")}` : "",
        flags.length ? `\n${formatUncertainty(flags)}` : "",
      ]
        .filter((x) => x !== "")
        .join("\n");
    },
  },
  {
    name: "breadth_requirements",
    description:
      "Spec requirements (OpenSpec, Spec Kit, Kiro) a function, endpoint or file implements or verifies, with their scenarios, success criteria, tests and evidence (supports, contradicts, stale). Without a node: the open spec changes and all requirements. Call it before changing code a spec covers. Repositories without specs get a one-line answer.",
    inputSchema: schema({ node: { type: "string", description: "Node id or name; a requirement's id or name also works. Optional." } }),
    async run(args, ctx) {
      const { graph } = await ctx.graph();
      return requirementsText(graph, args.node ? String(args.node) : undefined);
    },
  },
  {
    name: "breadth_insights",
    description: "Problems found in the graph (N+1 queries, repeated work, dead code, duplicate logic, unhandled errors, data sent to third parties, ...), optionally only for a file or folder.",
    inputSchema: schema({
      path: { type: "string", description: "Only insights about nodes in this file or folder." },
      severity: { type: "string", enum: ["critical", "warning", "info"], description: "Minimum severity." },
    }),
    async run(args, ctx) {
      const { graph: g } = await ctx.graph();
      const byId = new Map(g.nodes.map((x) => [x.id, x]));
      const rank = { critical: 3, warning: 2, info: 1 } as const;
      const min = rank[(args.severity as keyof typeof rank) ?? "info"] ?? 1;
      const p = args.path ? String(args.path).replace(/^\.\//, "") : undefined;
      const list = (g.insights ?? []).filter(
        (i) => rank[i.severity] >= min && (!p || i.nodes.some((id) => byId.get(id)?.source?.file?.startsWith(p))),
      );
      return list.length ? list.slice(0, 60).map((i) => insightLine(i, byId)).join("\n") : "No insights.";
    },
  },
];

/** Friendly agent name from the MCP client's self-description. */
export function clientAgent(name: string | undefined): string {
  const n = (name ?? "").toLowerCase();
  if (n.includes("claude")) return AGENTS.claude;
  if (n.includes("cursor")) return AGENTS.cursor;
  if (n.includes("windsurf") || n.includes("cascade")) return AGENTS.windsurf;
  if (n.includes("antigravity")) return AGENTS.antigravity;
  if (n.includes("gemini")) return AGENTS.gemini;
  if (n.includes("codex")) return AGENTS.codex;
  if (n.includes("visual studio code") || n.includes("vscode") || n.includes("copilot")) return AGENTS.copilot;
  return name || "agent";
}

export async function runMcp(opts: McpOptions): Promise<void> {
  const base = `http://127.0.0.1:${opts.port}`;
  let agent = "agent";
  let local: { graph: FlowGraph; at: number } | undefined;

  const planPath = path.join(opts.root, TARGET_PLAN_FILE);
  const readPlanFile = (): TargetPlan | null => {
    if (!existsSync(planPath)) return null;
    try {
      const raw = JSON.parse(readFileSync(planPath, "utf8")) as TargetPlan;
      return validateTargetPlan(raw).length ? null : raw;
    } catch {
      return null;
    }
  };
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  /** Is breadth running for this project? Another project's session must not receive this one's sketch. */
  const planServer = async (): Promise<boolean> => {
    try {
      const res = await fetch(`${base}/api/info`, { signal: AbortSignal.timeout(800) });
      const root = res.ok ? ((await res.json()) as { root?: string }).root : undefined;
      return !!root && real(root) === real(opts.root);
    } catch {
      return false;
    }
  };

  const ctx: Ctx = {
    ontology() {
      return loadOntology(opts.root);
    },
    async targetPlan() {
      if (await planServer()) {
        const res = await fetch(`${base}/api/plan`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) return ((await res.json()) as { plan?: TargetPlan | null }).plan ?? null;
      }
      return readPlanFile();
    },
    async savePlan(plan) {
      if (await planServer()) {
        const res = await fetch(`${base}/api/plan`, {
          method: "POST",
          headers: { "content-type": "application/json", [LOCAL_HEADER]: "1" },
          body: JSON.stringify(plan),
          signal: AbortSignal.timeout(5000),
        });
        const data = (await res.json()) as { plan?: TargetPlan; error?: string };
        if (res.status === 409 && data.plan) return { conflict: data.plan, live: true };
        if (!res.ok) throw new Error(data.error ?? `the sketch could not be saved (${res.status})`);
        return { saved: data.plan, live: true };
      }
      const saved = { ...plan, rev: (plan.rev ?? 0) + 1 };
      mkdirSync(path.dirname(planPath), { recursive: true });
      writeFileSync(planPath, JSON.stringify(saved, null, 2) + "\n");
      return { saved, live: false };
    },
    async changes(base) {
      const { report } = await diffRefs({
        target: opts.root,
        base,
        collectorOptions: { ...opts.collectorOptions, log: undefined },
        ontology: loadOntology(opts.root),
      });
      const c = report.counts;
      const unc = report.uncertainty?.length ? ` [${report.uncertainty.join(", ")}]` : "";
      const head = `Compared ${report.base} with the working tree: +${c.functionsAdded} −${c.functionsRemoved} ~${c.functionsChanged} functions, +${c.edgesAdded} −${c.edgesRemoved} connections.${unc}`;
      if (!report.changes.length) return `${head}\nNo behaviour changes (same calls, data access and endpoints).`;
      return [
        head,
        "",
        ...report.changes.map((x) => {
          const tags = [x.provenance ?? "", ...(x.uncertainty ?? [])].filter(Boolean);
          return `- [${x.severity}] ${x.text}${tags.length ? ` (${tags.join(", ")})` : ""}`;
        }),
      ].join("\n");
    },
    async graph() {
      // Prefer the live session (always current); otherwise scan here, cached for a few seconds.
      try {
        const res = await fetch(`${base}/flowgraph.json`, { signal: AbortSignal.timeout(800) });
        if (res.ok) return { graph: (await res.json()) as FlowGraph, live: true };
      } catch {
        /* no breadth watch */
      }
      if (!local || Date.now() - local.at > 5000) {
        const graph = await runCollectors(opts.root, undefined, { ...opts.collectorOptions, log: undefined });
        graph.insights = runInsights(graph);
        local = { graph, at: Date.now() };
      }
      return { graph: local.graph, live: false };
    },
    async report(summary, files) {
      try {
        const res = await fetch(`${base}/api/activity`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-breadth": "1" },
          body: JSON.stringify({ agent, event: "mcp", prompt: summary, files: files.map((f) => path.resolve(opts.root, f)) }),
          signal: AbortSignal.timeout(1500),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
  };

  const out = opts.output ?? process.stdout;
  const send = (msg: unknown) => out.write(JSON.stringify(msg) + "\n");
  const rl = createInterface({ input: opts.input ?? process.stdin });
  const pending = new Set<Promise<unknown>>();

  rl.on("line", (text) => {
    if (!text.trim()) return;
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(text);
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    const reply = (result: unknown) => msg.id !== undefined && send({ jsonrpc: "2.0", id: msg.id, result });
    const fail = (code: number, message: string) => msg.id !== undefined && send({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
    switch (msg.method) {
      case "initialize": {
        agent = clientAgent((msg.params?.clientInfo as { name?: string } | undefined)?.name);
        return void reply({
          protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "breadth", version: opts.version },
          instructions:
            "breadth maps this codebase as a graph. At the start of each task call breadth_report_task with a one-line summary so the developer can follow your work on the live canvas. When the developer wants to plan or sketch a change, draw it with breadth_sketch and let them edit and approve it. To build a sketch, read it with breadth_target_plan, start only when it is approved, and check plan completion as you build. Use breadth_impact and breadth_ontology before changing critical code, and call breadth_changes before finishing.",
        });
      }
      case "ping":
        return void reply({});
      case "tools/list":
        return void reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === msg.params?.name);
        if (!tool) return void fail(-32602, `unknown tool ${String(msg.params?.name)}`);
        const p = tool
          .run((msg.params?.arguments as Record<string, unknown>) ?? {}, ctx)
          .then((text) => reply({ content: [{ type: "text", text }] }))
          .catch((err: Error) => reply({ content: [{ type: "text", text: `breadth: ${err.message}` }], isError: true }))
          .finally(() => pending.delete(p));
        pending.add(p);
        return;
      }
      default:
        // Notifications (no id) need no answer; unknown requests get "method not found".
        if (msg.id !== undefined) fail(-32601, `method not found: ${msg.method}`);
    }
  });
  await new Promise<void>((resolve) => rl.on("close", resolve));
  await Promise.all(pending);
}
