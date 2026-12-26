import type { FlowEdge, FlowGraph, FlowNode } from "@breadth/schema";
import { isTraffic, systemMap, TEST_FILE, type SystemMap } from "./system.js";

export interface JourneyStep {
  /** The node reached. */
  node: string;
  /** What happens, in plain words. */
  text: string;
  /** Every edge and node passed since the previous step. */
  edges: string[];
  through: string[];
  /** Happens only in some cases, or later through a queue. */
  sometimes?: boolean;
  later?: boolean;
}

/** One thing the system does, from where it starts to everything it touches. */
export interface Journey {
  id: string;
  title: string;
  /** Where it starts, as written in the code: "POST /checkout". */
  entry: string;
  steps: JourneyStep[];
  /** The parts and resources it passes. */
  reach: string[];
}

export const SAFEGUARD_NAME = /auth|permission|authori[sz]e|verify|validat|check(?!out)|risk|fraud|sanitiz|guard|acl|rate.?limit|quota|policy/i;
const MAX_STEPS = 40;
const MAX_WALK = 1500;

/** "createOrder", "create_order" -> "create order" */
export const plain = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const singular = (s: string) => (/ies$/.test(s) ? s.replace(/ies$/, "y") : /(ss|us|is)$/.test(s) ? s : s.replace(/s$/, ""));

/** "POST /orders" -> "Create order", "GET /orders/:id" -> "View order", "POST /checkout" -> "Checkout". */
export function endpointTitle(name: string): string {
  const [, method = "", route = name] = /^([A-Z]+|\*)\s+(\S+)/.exec(name) ?? [];
  const segments = route.split("/").filter((s) => s && !/^v\d+$/.test(s) && s !== "api");
  const isParam = (s: string) => /^[:{<[*]/.test(s);
  const fixed = segments.filter((s) => !isParam(s));
  const last = fixed[fixed.length - 1];
  if (!last) return method === "GET" || method === "*" ? "Open the home page" : name;
  const one = segments.length > 0 && isParam(segments[segments.length - 1]);
  const noun = plain(last);
  const plural = singular(noun) !== noun;
  if (method === "GET") return one ? `View ${singular(noun)}` : plural ? `List ${noun}` : `View ${noun}`;
  if (method === "DELETE") return `Delete ${singular(noun)}`;
  if (method === "PUT" || method === "PATCH") return `Update ${singular(noun)}`;
  if (method === "POST" && plural) return `Create ${singular(noun)}`;
  // "/orders/:id/cancel": the last word is what happens, the one before says to what.
  const before = fixed[fixed.length - 2];
  return capital(before && singular(plain(before)) !== plain(before) ? `${noun} ${singular(plain(before))}` : noun);
}

/** Checks by machines, not something the system does for anyone. */
const PLUMBING = /\/(_?health\w*|_?ready\w*|_?live(ness)?|metrics|ping|robots\.txt|favicon\.ico|static|assets)\b/i;

/** The handler often says it better than the path: POST /cart is "addToCartHandler". */
function journeyTitle(endpoint: FlowNode, handler: FlowNode | undefined): string {
  const title = endpointTitle(endpoint.name);
  const words = plain(handler?.name ?? "").replace(/\b(handler|handle|controller|endpoint|view)\b/g, "").trim();
  const vague = /^(POST|\*) /.test(endpoint.name) && !/^(Create|Update|Delete) /.test(title) && title !== "Open the home page";
  return vague && words.split(" ").length > 1 ? capital(words) : title;
}

const lineOf = (e: FlowEdge) => {
  const lines = e.metadata?.lines;
  return Array.isArray(lines) && typeof lines[0] === "number" ? lines[0] : Number.MAX_SAFE_INTEGER;
};

/** The main things a system does, found by following every entry point to where it ends. */
export function findJourneys(graph: FlowGraph, map: SystemMap = systemMap(graph), limit = 12): Journey[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, FlowEdge[]>();
  const reads = new Map<string, FlowEdge[]>();
  const incoming = new Map<string, FlowEdge[]>();
  const add = (m: Map<string, FlowEdge[]>, k: string, e: FlowEdge) => {
    const list = m.get(k);
    if (list) list.push(e);
    else m.set(k, [e]);
  };
  const usable = (n: FlowNode | undefined) => !!n && n.kind !== "artifact" && n.metadata?.diff !== "removed" && !TEST_FILE.test(n.source?.file ?? "");
  for (const e of graph.edges) {
    if (!isTraffic(e) || e.from.node === e.to.node || !usable(byId.get(e.from.node)) || !usable(byId.get(e.to.node))) continue;
    // Reads are stored from the store to the reader; in a journey the reader goes to the store.
    if (e.kind === "read") add(reads, e.to.node, e);
    else {
      add(out, e.from.node, e);
      add(incoming, e.to.node, e);
    }
  }
  const nameOf = (id: string | undefined) => (id && byId.get(id)?.name.replace(/\/$/, "")) || "the system";
  const isCode = (n: FlowNode) => n.kind === "function" || (n.kind === "module" && n.metadata?.subkind === "class");

  const walk = (entry: FlowNode, first: JourneyStep, title: string, entryName: string): Journey => {
    const steps: JourneyStep[] = [first];
    const seen = new Set([entry.id]);
    const told = new Set<string>();
    const reach = new Set<string>();
    const home = map.partOf(entry.id);
    if (home) reach.add(home);
    let visits = 0;
    /** Continued after everything that happens directly. */
    const later: { edge: FlowEdge; queue: string }[] = [];

    const visit = (id: string, edges: string[], through: string[], sometimes: boolean, isLater: boolean) => {
      if (visits++ > MAX_WALK) return;
      const here = map.partOf(id);
      let carried = { edges, through };
      const next = [
        ...(out.get(id) ?? []).map((e) => ({ e, to: e.to.node })),
        ...(reads.get(id) ?? []).map((e) => ({ e, to: e.from.node })),
      ].sort((a, b) => lineOf(a.e) - lineOf(b.e));
      const tell = (step: JourneyStep) => {
        if (steps.length < MAX_STEPS) steps.push({ ...step, ...(isLater ? { later: true } : {}) });
        carried = { edges: [], through: [] };
      };
      for (const { e, to } of next) {
        const n = byId.get(to)!;
        const maybe = sometimes || !!e.conditional;
        const passed = () => ({ edges: [...carried.edges, e.id], through: [...carried.through, id, to] });
        if (map.resources.has(to)) {
          const verb = n.kind === "datastore" ? (e.kind === "read" ? "reads from" : e.kind === "write" ? "saves to" : "uses") : n.kind === "queue" ? "announces" : "calls";
          reach.add(to);
          const key = `${here}|${verb}|${to}`;
          if (!told.has(key)) {
            told.add(key);
            tell({ node: to, text: `${capital(nameOf(here))} ${verb} ${n.name}`, ...passed(), ...(maybe ? { sometimes: true } : {}) });
          }
          if (n.kind === "queue") for (const c of out.get(to) ?? []) later.push({ edge: c, queue: to });
          continue;
        }
        if (seen.has(to)) continue;
        if (n.kind === "network_endpoint") {
          seen.add(to);
          const there = map.partOf(to);
          if (there) reach.add(there);
          tell({ node: to, text: there === here ? `${capital(nameOf(here))} handles ${n.name}` : `${capital(nameOf(here))} asks ${nameOf(there)}: ${endpointTitle(n.name).toLowerCase()}`, ...passed(), ...(maybe ? { sometimes: true } : {}) });
          visit(to, [], [], maybe, isLater);
          continue;
        }
        if (!isCode(n)) continue;
        seen.add(to);
        const there = map.partOf(to);
        if (there) reach.add(there);
        const words = plain(n.name);
        if (SAFEGUARD_NAME.test(n.name) && !/error|response|message/i.test(n.name)) {
          tell({ node: to, text: `${capital(nameOf(there))} runs a check: ${words}`, ...passed(), ...(maybe ? { sometimes: true } : {}) });
          visit(to, [], [], maybe, isLater);
        } else if (there !== here) {
          tell({ node: to, text: `${capital(nameOf(here))} uses ${nameOf(there)} to ${words}`, ...passed(), ...(maybe ? { sometimes: true } : {}) });
          visit(to, [], [], maybe, isLater);
        } else {
          // Inside the same part: part of the way, not a step of its own.
          const p = passed();
          const before = steps.length;
          visit(to, p.edges, p.through, maybe, isLater);
          if (steps.length === before) {
            // Nothing worth telling came of it, but it still belongs to this step.
            const last = steps[steps.length - 1];
            last.edges.push(...p.edges.filter((x) => !last.edges.includes(x)));
            last.through.push(...p.through.filter((x) => !last.through.includes(x)));
          }
          carried = { edges: [], through: [] };
        }
      }
    };

    visit(entry.id, [], [], false, false);
    const heard = new Set<string>();
    for (const { edge, queue } of later) {
      const to = edge.to.node;
      const n = byId.get(to)!;
      const there = map.partOf(to);
      // The same message to the same service is one step, whether it lands on a function or on the service itself.
      if (!there || map.resources.has(there) || heard.has(`${queue}|${there}`)) continue;
      const better = later.find((l) => l.queue === queue && map.partOf(l.edge.to.node) === there && isCode(byId.get(l.edge.to.node)!));
      if (better && !isCode(n)) continue;
      heard.add(`${queue}|${there}`);
      reach.add(there);
      if (steps.length < MAX_STEPS) steps.push({ node: to, text: `${capital(nameOf(there))} picks up ${nameOf(queue)}`, edges: [edge.id], through: [queue, to], later: true });
      if (!seen.has(to)) {
        seen.add(to);
        visit(to, [], [], false, true);
      }
    }
    return { id: `journey:${entry.id}`, title, entry: entryName, steps, reach: [...reach] };
  };

  const journeys: Journey[] = [];
  for (const n of graph.nodes) {
    if (n.kind !== "network_endpoint" || !usable(n) || !map.partOf(n.id) || !out.get(n.id)?.length || PLUMBING.test(n.name)) continue;
    // Called by the system itself: a step inside another journey, not where one starts.
    if ((incoming.get(n.id) ?? []).some((e) => map.parts.has(map.partOf(e.from.node) ?? ""))) continue;
    const part = nameOf(map.partOf(n.id));
    journeys.push(walk(n, { node: n.id, text: `A request arrives at ${part}: ${n.name}`, edges: [], through: [n.id] }, journeyTitle(n, byId.get(out.get(n.id)![0].to.node)), n.name));
  }
  for (const n of graph.nodes) {
    if (n.kind !== "queue" || !map.resources.has(n.id) || incoming.get(n.id)?.length || !out.get(n.id)?.length) continue;
    const j = walk(n, { node: n.id, text: `A message arrives: ${n.name}`, edges: [], through: [n.id] }, `When ${plain(n.name)} arrives`, n.name);
    journeys.push(j);
  }
  // Programs without endpoints start at functions that nothing calls.
  const program = !journeys.length;
  if (program) {
    const roots = graph.nodes.filter((n) => n.kind === "function" && n.name !== "constructor" && usable(n) && map.partOf(n.id) && (out.get(n.id)?.length ?? 0) > 1 && !(incoming.get(n.id) ?? []).some((e) => byId.get(e.from.node)?.kind === "function"));
    for (const n of roots) journeys.push(walk(n, { node: n.id, text: `${capital(nameOf(map.partOf(n.id)))} starts: ${plain(n.name)}`, edges: [], through: [n.id] }, n.name === "main" ? `Run ${nameOf(map.partOf(n.id))}` : capital(plain(n.name)), n.name));
  }

  return journeys
    // A function that nothing calls is only a story when it leads somewhere else.
    .filter((j) => j.steps.length > 1 && (!program || j.reach.length > 1))
    .sort((a, b) => b.reach.length - a.reach.length || b.steps.length - a.steps.length || a.title.localeCompare(b.title))
    .slice(0, program ? Math.min(limit, 5) : limit);
}
