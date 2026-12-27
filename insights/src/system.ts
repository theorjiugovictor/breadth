import type { FlowEdge, FlowGraph, FlowNode } from "@breadth/schema";

/**
 * What a system is made of, seen from the outside: its parts (services, or packages and folders
 * when there are no services) and the things they share (databases, queues, outside APIs).
 */
export interface SystemMap {
  parts: Set<string>;
  resources: Set<string>;
  /** The part or resource that a node belongs to. */
  partOf: (id: string) => string | undefined;
  /** Test code: it calls everything, but it is not how the system runs. */
  isTest: (id: string) => boolean;
}

export const TEST_FILE = /(^|\/)(tests?|__tests__|spec|fixtures)\/|(^|\/)test_[^/]*$|[._-](test|spec)\.[^/]*$/i;
const RESOURCE = new Set(["datastore", "queue", "external_api"]);
const TRAFFIC = new Set(["call", "data", "network", "event", "read", "write"]);

/** Edges that move something at run time. Relations between records (verifies, supports) do not. */
export const isTraffic = (e: FlowEdge) => TRAFFIC.has(e.kind) && !e.relation;

export function systemMap(graph: FlowGraph): SystemMap {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const children = new Map<string, FlowNode[]>();
  for (const n of graph.nodes) {
    const p = n.parent && byId.has(n.parent) ? n.parent : "";
    const list = children.get(p);
    if (list) list.push(n);
    else children.set(p, [n]);
  }
  const chain = (id: string): string[] => {
    const out: string[] = [];
    for (let n = byId.get(id); n && !out.includes(n.id); n = n.parent ? byId.get(n.parent) : undefined) out.push(n.id);
    return out;
  };

  /** Code that is not a test: only this decides what counts as a part. */
  const real = (n: FlowNode) => n.layer === "code" && n.kind === "function" && !TEST_FILE.test(n.source?.file ?? "");
  const hasCode = new Set<string>();
  for (const n of graph.nodes) if (real(n)) for (const id of chain(n.id)) hasCode.add(id);

  const parts = new Set<string>();
  const isTest = (id: string) => TEST_FILE.test(byId.get(id)?.source?.file ?? "");
  const services = graph.nodes.filter((n) => n.kind === "service" && n.layer === "code");
  if (services.filter((s) => hasCode.has(s.id)).length >= 2) {
    const all = new Set(services.map((s) => s.id));
    for (const s of services) if (!chain(s.id).slice(1).some((id) => all.has(id))) parts.add(s.id);
    // Code next to the services (a shared library) is a part too, as its topmost folder, when it
    // exchanges something with them. A helper script that nothing touches is not.
    const holds = new Set([...parts].flatMap((id) => chain(id)));
    const beside = new Map<string, string>();
    for (const n of graph.nodes) {
      if (!real(n)) continue;
      const up = chain(n.id);
      if (up.some((id) => parts.has(id))) continue;
      const top = [...up].reverse().find((id) => !holds.has(id));
      if (top) beside.set(n.id, top);
    }
    const own = [...parts];
    const inService = (id: string) => chain(id).some((x) => own.includes(x));
    for (const e of graph.edges) {
      if (!isTraffic(e)) continue;
      const [x, y] = [beside.get(e.from.node), beside.get(e.to.node)];
      if (x && inService(e.to.node)) parts.add(x);
      if (y && inService(e.from.node)) parts.add(y);
    }
  } else {
    // One program: go down past the folders that only wrap the next one.
    let level = "";
    for (let i = 0; i < 12; i++) {
      const kids = (children.get(level) ?? []).filter((n) => hasCode.has(n.id));
      if (kids.length !== 1 || !(children.get(kids[0].id) ?? []).some((n) => hasCode.has(n.id))) {
        for (const k of kids) parts.add(k.id);
        break;
      }
      level = kids[0].id;
    }
  }
  for (const n of graph.nodes) if (n.metadata?.proposed === "added" && !RESOURCE.has(n.kind)) parts.add(n.id);

  // Services that are deployed and talk to these, but whose code was not read (another language, another
  // repository): leaving them out would show a system that does not exist.
  for (let grew = parts.size > 0; grew; ) {
    grew = false;
    for (const e of graph.edges) {
      if (e.kind !== "network") continue;
      for (const [a, b] of [[e.from.node, e.to.node], [e.to.node, e.from.node]]) {
        if (byId.get(b)?.kind !== "service" || byId.get(b)?.layer !== "infra" || parts.has(b) || !chain(a).some((x) => parts.has(x))) continue;
        parts.add(b);
        grew = true;
      }
    }
  }

  // "gRPC CartService/GetCart" without its server in the code belongs to the part called cartservice.
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const byName = new Map([...parts].map((id) => [key(byId.get(id)!.name), id]));
  const rpcOwner = (id: string) => {
    const service = /^gRPC (\w+)\//.exec(byId.get(id)?.name ?? "")?.[1];
    return service && (byName.get(key(service)) ?? byName.get(key(service.replace(/Service$/, ""))));
  };

  const partMemo = new Map<string, string | undefined>();
  const part = (id: string) => {
    if (!partMemo.has(id)) partMemo.set(id, chain(id).find((x) => parts.has(x)) ?? (rpcOwner(id) || undefined));
    return partMemo.get(id);
  };

  const isResource = (n: FlowNode | undefined) => !!n && RESOURCE.has(n.kind) && n.metadata?.subkind !== "global" && n.layer !== "resilience";
  const resources = new Set<string>();
  for (const n of graph.nodes) if (isResource(n) && n.metadata?.proposed) resources.add(n.id);
  for (const e of graph.edges) {
    if (!isTraffic(e) || isTest(e.from.node) || isTest(e.to.node)) continue;
    if (isResource(byId.get(e.to.node)) && part(e.from.node)) resources.add(e.to.node);
    if (isResource(byId.get(e.from.node)) && part(e.to.node)) resources.add(e.from.node);
  }
  // A broker is not drawn next to its own topics.
  for (const id of [...resources]) for (const up of chain(id).slice(1)) resources.delete(up);

  return { parts, resources, partOf: (id) => (resources.has(id) ? id : part(id)), isTest };
}
