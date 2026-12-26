import type { EdgeKind, FlowEdge, FlowNode, Layer } from "@breadth/schema";
import { isTraffic, type SystemMap } from "@breadth/insights";
import { ancestors, childrenOf, ROOT, type GraphIndex } from "./model";

export const MAX_NODES = 150;
const MAX_GHOSTS = 30;
export const MORE_ID = "__more__";

export interface Filters {
  layers: Set<Layer>;
  edgeKinds: Set<EdgeKind>;
}

export interface ViewNode {
  id: string;
  node: FlowNode;
  /** Outside the current focus, shown for context. */
  ghost: boolean;
  childCount: number;
  /** For the overflow node: how many nodes it stands for. */
  more?: number;
}

export interface ViewEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  /** Sum of underlying edge counts (call sites, spans). */
  count: number;
  /** Number of underlying edges folded into this one. */
  folded: number;
  label?: string;
  protocols: string[];
  loop: boolean;
  conditional: boolean;
  sourcePort?: string;
  targetPort?: string;
  edgeIds: string[];
  hasSamples: boolean;
  /** Semantic relation (implements, verifies, supports, ...): drawn apart from traffic. */
  relation?: string;
  /** All kinds folded into this line, most frequent first. */
  kinds?: EdgeKind[];
  /** Something flows back along the same line. */
  both?: boolean;
}

export interface View {
  focus: string;
  nodes: ViewNode[];
  edges: ViewEdge[];
  /** Map any graph node to the node that represents it in this view (undefined = hidden). */
  repOf: (id: string) => string | undefined;
  hidden: number;
  /** The first screen: parts of the system, not a folder level. */
  overview?: boolean;
}

/**
 * @param pinned nodes to show as themselves (not folded into an ancestor) when they are outside
 *               the focus, e.g. the nodes of the selected insight.
 */
export function computeView(index: GraphIndex, focus: string, filters: Filters, maxNodes = MAX_NODES, pinned?: Set<string>): View {
  const focusChain = focus === ROOT ? [ROOT] : [ROOT, ...ancestors(index, focus), focus];

  // A node is shown if its layer is on, or if something inside it is.
  const layerMemo = new Map<string, boolean>();
  const layerVisible = (id: string): boolean => {
    if (layerMemo.has(id)) return layerMemo.get(id)!;
    layerMemo.set(id, false);
    const n = index.nodes.get(id);
    const v = !!n && (filters.layers.has(n.layer) || (index.children.get(id) ?? []).some(layerVisible));
    layerMemo.set(id, v);
    return v;
  };

  const inside = childrenOf(index, focus).filter(layerVisible);
  const insideSet = new Set(inside);

  // rep: the node standing for `id` at this level. Inside the focus: the focus child containing it.
  // Outside: the first ancestor that diverges from the focus chain (a "ghost" for context).
  const repMemo = new Map<string, string | undefined>();
  const rawRep = (id: string): string | undefined => {
    if (repMemo.has(id)) return repMemo.get(id);
    let rep: string | undefined;
    if (index.nodes.has(id)) {
      const chain = [ROOT, ...ancestors(index, id), id];
      const k = chain.indexOf(focus);
      if (focus !== ROOT && id === focus) rep = focus;
      else if (k >= 0 && k < chain.length - 1) rep = chain[k + 1];
      else if (pinned?.has(id) && !focusChain.includes(id)) rep = id;
      else if (pinned && k < 0 && chain.some((c) => pinned.has(c) && !focusChain.includes(c))) rep = chain.find((c) => pinned.has(c) && !focusChain.includes(c));
      else {
        let i = 0;
        while (i < chain.length && i < focusChain.length && chain[i] === focusChain[i]) i++;
        rep = chain[i];
      }
      if (rep !== undefined && !layerVisible(rep)) rep = undefined;
    }
    repMemo.set(id, rep);
    return rep;
  };

  const kindOn = (e: FlowEdge) => filters.edgeKinds.has(e.kind);

  const aggregate = (map: (rep: string) => string) => {
    const agg = new Map<string, ViewEdge>();
    for (const e of index.graph.edges) {
      if (!kindOn(e)) continue;
      const ra = rawRep(e.from.node);
      const rb = rawRep(e.to.node);
      if (ra === undefined || rb === undefined) continue;
      const a = map(ra);
      const b = map(rb);
      const aInside = insideSet.has(ra) || a === MORE_ID;
      const bInside = insideSet.has(rb) || b === MORE_ID;
      if (!aInside && !bInside) continue;
      if (a === b && !(e.from.node === e.to.node && ra === e.from.node)) continue;
      const direct = ra === e.from.node && rb === e.to.node && a === ra && b === rb;
      const sp = direct ? e.from.port : undefined;
      const tp = direct ? e.to.port : undefined;
      const key = `${a}|${sp ?? ""}|${b}|${tp ?? ""}|${e.kind}|${e.relation ?? ""}`;
      let v = agg.get(key);
      if (!v) {
        v = {
          id: key,
          source: a,
          target: b,
          kind: e.kind,
          count: 0,
          folded: 0,
          protocols: [],
          loop: false,
          conditional: true,
          sourcePort: sp,
          targetPort: tp,
          edgeIds: [],
          hasSamples: false,
          relation: e.relation,
        };
        agg.set(key, v);
      }
      v.count += e.count ?? 1;
      v.folded += 1;
      v.edgeIds.push(e.id);
      if (e.protocol && !v.protocols.includes(e.protocol)) v.protocols.push(e.protocol);
      if (e.loop) v.loop = true;
      if (!e.conditional) v.conditional = false;
      if (e.samples?.length) v.hasSamples = true;
      if (e.label) {
        const labels = v.label ? v.label.split(" · ") : [];
        if (!labels.includes(e.label) && labels.length < 2) v.label = [...labels, e.label].join(" · ");
      }
    }
    return [...agg.values()];
  };

  let edges = aggregate((r) => r);

  // Ghost nodes: keep the most connected ones.
  const ghostDegree = new Map<string, number>();
  for (const e of edges) {
    for (const r of [e.source, e.target]) if (!insideSet.has(r)) ghostDegree.set(r, (ghostDegree.get(r) ?? 0) + e.count);
  }
  // Pinned ghosts are always kept, even without edges at this level.
  for (const id of pinned ?? []) {
    const r = rawRep(id);
    if (r && !insideSet.has(r) && !ghostDegree.has(r)) ghostDegree.set(r, Number.MAX_SAFE_INTEGER);
  }
  const ghosts = [...ghostDegree.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_GHOSTS).map(([id]) => id);
  const ghostSet = new Set(ghosts);

  // Cap the number of rendered nodes; the least connected overflow into one node.
  const insideCap = Math.max(10, maxNodes - ghosts.length);
  let overflow = new Set<string>();
  if (inside.length > insideCap) {
    const degree = new Map<string, number>();
    for (const e of edges) for (const r of [e.source, e.target]) degree.set(r, (degree.get(r) ?? 0) + e.count);
    const ranked = [...inside].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || (index.descendants.get(b) ?? 0) - (index.descendants.get(a) ?? 0));
    overflow = new Set(ranked.slice(insideCap - 1));
    edges = aggregate((r) => (overflow.has(r) ? MORE_ID : r));
  }
  edges = edges.filter((e) => (insideSet.has(e.source) || ghostSet.has(e.source) || e.source === MORE_ID) && (insideSet.has(e.target) || ghostSet.has(e.target) || e.target === MORE_ID));

  const nodes: ViewNode[] = [];
  for (const id of inside) {
    if (overflow.has(id)) continue;
    nodes.push({ id, node: index.nodes.get(id)!, ghost: false, childCount: index.children.get(id)?.length ?? 0 });
  }
  if (overflow.size) {
    nodes.push({
      id: MORE_ID,
      node: { id: MORE_ID, name: `${overflow.size} more`, kind: "module", layer: "code", description: "Less connected nodes, grouped to keep the canvas readable. Search or drill in to see them." },
      ghost: false,
      childCount: 0,
      more: overflow.size,
    });
  }
  for (const id of ghosts) {
    const n = index.nodes.get(id);
    if (n) nodes.push({ id, node: n, ghost: true, childCount: index.children.get(id)?.length ?? 0 });
  }

  const repOf = (id: string) => {
    const r = rawRep(id);
    if (r === undefined) return undefined;
    if (overflow.has(r)) return MORE_ID;
    return insideSet.has(r) || ghostSet.has(r) ? r : undefined;
  };

  return { focus, nodes, edges, repOf, hidden: overflow.size };
}

const FLOW_RANK: Record<EdgeKind, number> = { call: 6, event: 6, network: 5, write: 4, data: 4, read: 3, deploy: 2, depends_on: 1 };

/** One line between two cards, whatever and however much flows along it. Loops onto the same card stay apart. */
export function bundleEdges(edges: ViewEdge[]): ViewEdge[] {
  const groups = new Map<string, ViewEdge[]>();
  for (const e of edges) {
    const key = [e.source, e.target].sort().join("|");
    const list = groups.get(key);
    if (list) list.push(e);
    else groups.set(key, [e]);
  }
  return [...groups.values()].map((list) => {
    if (list.length === 1) return list[0];
    // The line points the way of its strongest flow; relations between records only count when alone.
    const lead = [...list].sort((a, b) => Number(!!a.relation) - Number(!!b.relation) || FLOW_RANK[b.kind] - FLOW_RANK[a.kind] || b.count - a.count)[0];
    const kinds = [...new Set([lead, ...[...list].sort((a, b) => b.count - a.count)].map((e) => e.kind))];
    const labels = [...new Set(list.map((e) => e.label).filter((l): l is string => !!l))];
    return {
      ...lead,
      id: `${lead.source}|${lead.target}`,
      kinds,
      both: list.some((e) => e.source === lead.target && e.target === lead.source),
      count: list.reduce((n, e) => n + e.count, 0),
      folded: list.reduce((n, e) => n + e.folded, 0),
      label: labels.slice(0, 2).join(" · ") || undefined,
      protocols: [...new Set(list.flatMap((e) => e.protocols))],
      loop: list.some((e) => e.loop),
      conditional: list.every((e) => e.conditional),
      sourcePort: undefined,
      targetPort: undefined,
      edgeIds: list.flatMap((e) => e.edgeIds),
      hasSamples: list.some((e) => e.hasSamples),
      relation: list.every((e) => e.relation === lead.relation) ? lead.relation : undefined,
    };
  });
}

const MAX_PARTS = 24;

/**
 * The first screen: the parts of the system and what they share, wherever they sit in the folders.
 * Lines run from a part to what it uses, so stores and outside APIs end up on the right.
 */
export function computeOverview(index: GraphIndex, map: SystemMap, pinned?: Set<string>): View {
  const extra = new Set([...(pinned ?? [])].filter((id) => index.nodes.has(id) && !map.partOf(id)));
  const rawRep = (id: string) => (extra.has(id) ? id : map.partOf(id));

  const agg = new Map<string, ViewEdge>();
  const degree = new Map<string, number>();
  for (const e of index.graph.edges) {
    const asked = extra.has(e.from.node) || extra.has(e.to.node);
    if (!asked && (!isTraffic(e) || map.isTest(e.from.node) || map.isTest(e.to.node))) continue;
    const a = rawRep(e.from.node);
    const b = rawRep(e.to.node);
    if (!a || !b || a === b) continue;
    // A read is stored from what is read to the reader: draw who uses what.
    const flip = e.kind === "read";
    const [source, target] = flip ? [b, a] : [a, b];
    const key = `${source}|${target}|${e.kind}|${e.relation ?? ""}`;
    let v = agg.get(key);
    if (!v) {
      v = { id: key, source, target, kind: e.kind, count: 0, folded: 0, protocols: [], loop: false, conditional: true, edgeIds: [], hasSamples: false, relation: e.relation };
      agg.set(key, v);
    }
    v.count += e.count ?? 1;
    v.folded++;
    v.edgeIds.push(e.id);
    if (e.protocol && !v.protocols.includes(e.protocol)) v.protocols.push(e.protocol);
    if (e.loop) v.loop = true;
    if (!e.conditional) v.conditional = false;
    if (e.samples?.length) v.hasSamples = true;
    if (e.label && !v.label?.includes(e.label) && (v.label?.split(" · ").length ?? 0) < 2) v.label = v.label ? `${v.label} · ${e.label}` : e.label;
    for (const id of [source, target]) degree.set(id, (degree.get(id) ?? 0) + (e.count ?? 1));
  }

  const rank = (ids: Iterable<string>) => [...ids].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || (index.descendants.get(b) ?? 0) - (index.descendants.get(a) ?? 0));
  const keep = (id: string) => !!index.nodes.get(id)?.metadata?.proposed || !!pinned?.has(id);
  const parts = rank(map.parts);
  const folded = new Set(parts.length > MAX_PARTS ? parts.slice(MAX_PARTS - 1).filter((id) => !keep(id)) : []);
  const resources = rank(map.resources);
  const dropped = new Set(resources.slice(MAX_PARTS).filter((id) => !keep(id)));

  const nodes: ViewNode[] = [];
  // Graph order, so that a card keeps its place when the numbers change a little.
  for (const n of index.graph.nodes) {
    const isPart = map.parts.has(n.id);
    if ((!isPart && !map.resources.has(n.id) && !extra.has(n.id)) || folded.has(n.id) || dropped.has(n.id)) continue;
    // Ports are detail for the levels below.
    nodes.push({ id: n.id, node: { ...n, inputs: undefined, outputs: undefined }, ghost: false, childCount: index.children.get(n.id)?.length ?? 0 });
  }
  if (folded.size) nodes.push({ id: MORE_ID, node: { id: MORE_ID, name: `${folded.size} more`, kind: "module", layer: "code", description: "Less connected parts. Search to find them." }, ghost: false, childCount: 0, more: folded.size });
  const rep = (id: string) => (folded.has(id) ? MORE_ID : id);
  const edges = [...agg.values()].map((e) => ({ ...e, source: rep(e.source), target: rep(e.target) })).filter((e) => e.source !== e.target && !dropped.has(e.source) && !dropped.has(e.target));

  return {
    focus: ROOT,
    nodes,
    edges,
    repOf: (id) => {
      const r = rawRep(id);
      return r === undefined || dropped.has(r) ? undefined : rep(r);
    },
    hidden: folded.size + dropped.size,
    overview: true,
  };
}

export type Lens = "system" | "infra" | "delivery" | "specs" | "all" | "custom";

export const LENS: Record<Exclude<Lens, "custom">, { label: string; title: string; layers: Layer[] }> = {
  system: { label: "System", title: "Services and what they use", layers: ["code", "runtime", "network", "messaging"] },
  infra: { label: "Infrastructure", title: "Cloud resources, clusters and networks", layers: ["infra", "network"] },
  delivery: { label: "Delivery", title: "Pipelines and what they deploy", layers: ["delivery"] },
  specs: { label: "Specs", title: "Requirements, tests and evidence", layers: ["resilience", "org"] },
  all: { label: "Everything", title: "All layers at once", layers: ["code", "runtime", "network", "messaging", "infra", "delivery", "org", "resilience"] },
};

/** The lens that shows all these nodes, preferring the current one. */
export function lensShowing(index: GraphIndex, ids: string[], current: Lens, layers: Set<Layer>): Lens {
  const need = new Set(ids.map((id) => index.nodes.get(id)?.layer).filter((l): l is Layer => !!l));
  if ([...need].every((l) => layers.has(l))) return current;
  for (const k of ["system", "infra", "delivery", "specs"] as const) if ([...need].every((l) => LENS[k].layers.includes(l))) return k;
  return "all";
}

/** Where a lens opens: for a lens other than System, past the one folder or stack that wraps everything in it. */
export function lensHome(index: GraphIndex, lens: Lens): string {
  if (lens === "system" || lens === "all" || lens === "custom") return ROOT;
  const main = LENS[lens].layers[0];
  const memo = new Map<string, boolean>();
  const holds = (id: string): boolean => {
    if (!memo.has(id)) {
      memo.set(id, false);
      memo.set(id, index.nodes.get(id)?.layer === main || (index.children.get(id) ?? []).some(holds));
    }
    return memo.get(id)!;
  };
  const kids = childrenOf(index, ROOT).filter(holds);
  return kids.length === 1 && index.children.get(kids[0])?.length ? kids[0] : ROOT;
}
