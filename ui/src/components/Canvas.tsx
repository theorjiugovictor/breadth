import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeChange,
} from "@xyflow/react";
import { layoutView, handleId, type Positioned } from "../graph/layout";
import type { View } from "../graph/view";
import type { Severity } from "@breadth/schema";
import { EDGE_HEX, nodeVisual } from "../graph/visual";
import { NodeCard, type CardData } from "./NodeCard";
import { FlowEdge, type EdgeData } from "./FlowEdge";

const nodeTypes = { card: NodeCard };
const edgeTypes = { flow: FlowEdge };

export interface InsightHighlight {
  nodes: Set<string>;
  edges: Set<string>;
  severity: Severity;
}

export interface TraceOverlay {
  activeNode?: string;
  visited: Set<string>;
  runs: Map<string, number>;
  errors: Set<string>;
  traversedEdges: Set<string>;
  currentEdge?: string;
  /** A journey: everything it will pass. What is outside fades; what is still to come stays readable. */
  scope?: { nodes: Set<string>; edges: Set<string> };
}

interface Props {
  view: View;
  selected?: string;
  trace?: TraceOverlay;
  theme: "light" | "dark";
  centerOn?: string;
  /** The selected insight: its nodes/edges are emphasised, everything else dims. */
  highlight?: InsightHighlight;
  /** Insight counts per graph node (map mode badges). */
  flags?: Map<string, { count: number; severity: Severity }>;
  /** Live mode: graph nodes that just appeared or changed. */
  marks?: Map<string, "new" | "edited" | "removed">;
  /** Diff mode: edges added or removed by the change. */
  edgeMarks?: Map<string, "added" | "removed">;
  /** Live mode: keep the viewport when the same level is re-laid out after an update. */
  live?: boolean;
  onSelect: (id: string | undefined) => void;
  onDrill: (id: string) => void;
}

const SEV_RANK: Record<Severity, number> = { critical: 3, warning: 2, info: 1 };

export function Canvas({ view, selected, trace, theme, centerOn, highlight, flags, marks, edgeMarks, live, onSelect, onDrill }: Props) {
  const [positions, setPositions] = useState<Map<string, Positioned>>(new Map());
  const [routes, setRoutes] = useState<Map<string, { x: number; y: number }[]>>(new Map());
  const [layoutKey, setLayoutKey] = useState(0);
  const rf = useReactFlow();
  const lastFit = useRef<{ focus?: string; centerOn?: string }>({});
  const viewRef = useRef(view);

  useEffect(() => {
    viewRef.current = view;
    let cancelled = false;
    layoutView(view).then((layout) => {
      if (cancelled) return;
      setPositions(layout.nodes);
      setRoutes(layout.routes);
      setLayoutKey((k) => k + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [view]);

  // Fit (or centre on a searched node) after each new layout.
  useEffect(() => {
    if (!layoutKey) return;
    const same = live && lastFit.current.focus === view.focus && lastFit.current.centerOn === centerOn;
    lastFit.current = { focus: view.focus, centerOn };
    if (same) return;
    const t = setTimeout(() => {
      const p = centerOn ? positions.get(centerOn) : undefined;
      if (p) rf.setCenter(p.x + p.width / 2, p.y + p.height / 2, { zoom: 1.1, duration: 350 });
      else rf.fitView({ padding: view.overview ? 0.07 : 0.14, duration: 300, maxZoom: 1.15 });
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  // Map trace state (graph node ids) onto the nodes drawn at this level.
  const overlay = useMemo(() => {
    const active = trace?.activeNode ? view.repOf(trace.activeNode) : undefined;
    const visited = new Set<string>();
    const runs = new Map<string, number>();
    const errors = new Set<string>();
    if (trace) {
      for (const id of trace.visited) {
        const r = view.repOf(id);
        if (r) visited.add(r);
      }
      for (const [id, n] of trace.runs) {
        const r = view.repOf(id);
        if (r) runs.set(r, (runs.get(r) ?? 0) + n);
      }
      for (const id of trace.errors) {
        const r = view.repOf(id);
        if (r) errors.add(r);
      }
    }
    const hl = new Set<string>();
    for (const id of highlight?.nodes ?? []) {
      const r = view.repOf(id);
      if (r) hl.add(r);
    }
    const flagged = new Map<string, { count: number; severity: Severity }>();
    for (const [id, f] of flags ?? []) {
      const r = view.repOf(id);
      if (!r) continue;
      const cur = flagged.get(r);
      flagged.set(r, {
        count: (cur?.count ?? 0) + f.count,
        severity: cur && SEV_RANK[cur.severity] > SEV_RANK[f.severity] ? cur.severity : f.severity,
      });
    }
    const changed = new Map<string, "new" | "edited" | "removed">();
    for (const [id, kind] of marks ?? []) {
      const r = view.repOf(id);
      if (!r || changed.get(r) === "new" || (changed.get(r) === "removed" && r === id)) continue;
      changed.set(r, r === id ? kind : "edited");
    }
    return { active, visited, runs, errors, hl, flagged, changed };
  }, [trace, view, highlight, flags, marks]);

  // Pointing at a card or a line names its connections; selecting a card fades the rest.
  const [hover, setHover] = useState<{ node?: string; edge?: string }>({});
  const near = useMemo(() => {
    if (!selected || trace || highlight || !view.nodes.some((n) => n.id === selected)) return undefined;
    const s = new Set([selected]);
    for (const e of view.edges) {
      if (e.source === selected) s.add(e.target);
      if (e.target === selected) s.add(e.source);
    }
    return s;
  }, [selected, view, trace, highlight]);
  const scope = useMemo(() => {
    if (!trace?.scope) return undefined;
    const nodes = new Set<string>();
    for (const id of trace.scope.nodes) {
      const r = view.repOf(id);
      if (r) nodes.add(r);
    }
    return { nodes, edges: trace.scope.edges };
  }, [trace, view]);

  const selfLoops = useMemo(() => new Set(view.edges.filter((e) => e.source === e.target).map((e) => e.source)), [view]);

  const nodes: Node[] = useMemo(() => {
    return view.nodes
      .filter((n) => positions.has(n.id))
      .map((n) => {
        const p = positions.get(n.id)!;
        const data: CardData = {
          v: n,
          selected: selected === n.id,
          active: overlay.active === n.id,
          visited: overlay.visited.has(n.id),
          dim: highlight ? !overlay.hl.has(n.id) : scope ? !scope.nodes.has(n.id) : trace ? !overlay.visited.has(n.id) && overlay.active !== n.id : !!near && !near.has(n.id),
          insight: highlight && overlay.hl.has(n.id) ? highlight.severity : undefined,
          flag: !trace && !highlight ? overlay.flagged.get(n.id) : undefined,
          runs: trace && !scope ? (overlay.runs.get(n.id) ?? 0) : 0,
          error: overlay.errors.has(n.id),
          hasSelfLoop: selfLoops.has(n.id),
          change: overlay.changed.get(n.id),
        };
        return { id: n.id, type: "card", position: { x: p.x, y: p.y }, data, draggable: true, selectable: false, initialWidth: p.width, initialHeight: p.height };
      });
  }, [view, positions, selected, overlay, trace, selfLoops, highlight, near, scope]);

  const edges: Edge[] = useMemo(() => {
    const byId = new Map(view.nodes.map((n) => [n.id, n]));
    const hex = EDGE_HEX[theme];
    return view.edges
      .filter((e) => positions.has(e.source) && positions.has(e.target))
      .map((e) => {
        const flaggedEdge =
          !!highlight &&
          (e.edgeIds.some((id) => highlight.edges.has(id)) || (!highlight.edges.size && overlay.hl.has(e.source) && overlay.hl.has(e.target)));
        const traversed = (!!trace && e.edgeIds.some((id) => trace.traversedEdges.has(id))) || flaggedEdge;
        const current = !!trace?.currentEdge && e.edgeIds.includes(trace.currentEdge);
        const marksOf = edgeMarks ? e.edgeIds.map((id) => edgeMarks.get(id)) : [];
        const diff = marksOf.includes("added") ? "added" : marksOf.length && marksOf.every((m) => m === "removed") ? "removed" : undefined;
        const touches = (id: string | undefined) => !!id && (e.source === id || e.target === id);
        const showLabel = hover.edge === e.id || touches(hover.node) || (scope ? current : traversed) || (!trace && !highlight && touches(selected));
        const faded = scope ? !e.edgeIds.some((id) => scope.edges.has(id)) : trace || highlight ? !traversed : !!near && !touches(selected);
        const data: EdgeData = { e, traversed, showLabel, diff, route: routes.get(e.id) };
        const color = traversed ? "#ff6d5a" : hex[e.kind];
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: handleId(byId.get(e.source), "out", e.sourcePort),
          targetHandle: handleId(byId.get(e.target), "in", e.targetPort),
          type: "flow",
          data,
          className: [traversed && "traversed", current && "current", faded && "dim"].filter(Boolean).join(" "),
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
          ...(e.both ? { markerStart: { type: MarkerType.ArrowClosed, color, width: 14, height: 14, orient: "auto-start-reverse" } } : {}),
          zIndex: showLabel ? 3 : traversed ? 2 : 0,
        } satisfies Edge;
      });
  }, [view, positions, trace, theme, highlight, overlay, edgeMarks, hover, selected, near, scope, routes]);

  // The side panel takes room on the right: bring back what the selected card connects to.
  useEffect(() => {
    if (!near) return;
    const t = setTimeout(() => {
      const box = document.querySelector(".react-flow")?.getBoundingClientRect();
      const { x, y, zoom } = rf.getViewport();
      const hidden = [...near].some((id) => {
        const p = positions.get(id);
        return !!p && !!box && (p.x * zoom + x < 0 || (p.x + p.width) * zoom + x > box.width || p.y * zoom + y < 0 || (p.y + p.height) * zoom + y > box.height);
      });
      if (hidden) rf.fitView({ nodes: [...near].map((id) => ({ id })), padding: 0.1, duration: 300, maxZoom: Math.max(zoom, 0.75) });
    }, 120);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, layoutKey]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    // A card that was moved by hand: its lines no longer follow the computed way around.
    const moved = new Set(changes.flatMap((c) => (c.type === "position" && c.position && c.dragging ? [c.id] : [])));
    if (moved.size) setRoutes((prev) => new Map([...prev].filter(([id]) => !viewRef.current.edges.some((e) => e.id === id && (moved.has(e.source) || moved.has(e.target))))));
    setPositions((prev) => {
      let next: Map<string, Positioned> | undefined;
      for (const c of changes) {
        if (c.type === "position" && c.position) {
          next ??= new Map(prev);
          const p = next.get(c.id);
          if (p) next.set(c.id, { ...p, x: c.position.x, y: c.position.y });
        }
      }
      return next ?? prev;
    });
  }, []);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onNodeClick={(_, n) => onSelect(n.id)}
      onNodeDoubleClick={(_, n) => {
        const v = view.nodes.find((x) => x.id === n.id);
        if (v && v.childCount > 0) onDrill(n.id);
      }}
      onPaneClick={() => onSelect(undefined)}
      onNodeMouseEnter={(_, n) => setHover({ node: n.id })}
      onNodeMouseLeave={() => setHover({})}
      onEdgeMouseEnter={(_, e) => setHover({ edge: e.id })}
      onEdgeMouseLeave={() => setHover({})}
      colorMode={theme}
      minZoom={0.08}
      maxZoom={2.2}
      nodesConnectable={false}
      elementsSelectable={false}
      zoomOnDoubleClick={false}
      proOptions={{ hideAttribution: true }}
      fitView
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1.3} color="var(--dots)" />
      <Controls showInteractive={false} position="bottom-right" />
      <MiniMap
        position="top-right"
        pannable
        zoomable
        nodeColor={(n) => nodeVisual((n.data as CardData).v.node).color}
        nodeBorderRadius={6}
        maskColor={theme === "dark" ? "rgba(0,0,0,0.45)" : "rgba(240,241,245,0.65)"}
        style={{ width: 150, height: 100, background: "var(--surface)" }}
      />
    </ReactFlow>
  );
}
