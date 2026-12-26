import { useMemo, useState } from "react";
import { Check, Compass, GitCompareArrows, Lightbulb, Radio, Search } from "lucide-react";
import { EDGE_KINDS, LAYERS, type EdgeKind, type FlowNode, type Insight, type Layer } from "@breadth/schema";
import { InsightsList } from "./InsightsList";
import { LiveFeed } from "./LiveFeed";
import { ChangesList } from "./ChangesList";
import type { LiveState } from "../live";
import type { GraphIndex } from "../graph/model";
import { ancestors } from "../graph/model";
import { EDGE_STYLE, LAYER_LABEL, edgeColor, nodeVisual } from "../graph/visual";
import { LENS, type Filters, type Lens } from "../graph/view";
import type { Journey } from "@breadth/insights";
import { JourneyList } from "./Journeys";

export type SideTab = "explore" | "insights" | "live" | "changes";

interface Props {
  index: GraphIndex;
  filters: Filters;
  onFilters: (f: Filters) => void;
  lens: Lens;
  lenses: Exclude<Lens, "custom">[];
  onLens: (l: Exclude<Lens, "custom">) => void;
  journeys: Journey[];
  activeJourney?: string;
  journeyStep: number;
  onJourney: (id: string | undefined) => void;
  onJourneyStep: (i: number) => void;
  onPick: (id: string) => void;
  tab: SideTab;
  onTab: (t: SideTab) => void;
  insights: Insight[];
  activeInsight?: string;
  onInsight: (id: string | undefined) => void;
  onReplay: (i: Insight) => void;
  live?: LiveState;
  followAgent?: boolean;
  onFollowAgent?: (on: boolean) => void;
  activeChange?: number;
  onChange?: (i: number | undefined) => void;
}

function search(index: GraphIndex, q: string): FlowNode[] {
  const query = q.trim().toLowerCase();
  if (!query) return [];
  const scored: [number, FlowNode][] = [];
  for (const n of index.graph.nodes) {
    const name = n.name.toLowerCase();
    let s = -1;
    if (name === query) s = 0;
    else if (name.startsWith(query)) s = 1;
    else if (name.includes(query)) s = 2;
    else if (n.id.toLowerCase().includes(query) || n.source?.file?.toLowerCase().includes(query)) s = 3;
    else if (n.description?.toLowerCase().includes(query)) s = 4;
    if (s >= 0) scored.push([s * 1000 + Math.min(999, name.length), n]);
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, 30).map(([, n]) => n);
}

export function Sidebar({ index, filters, onFilters, lens, lenses, onLens, journeys, activeJourney, journeyStep, onJourney, onJourneyStep, onPick, tab, onTab, insights, activeInsight, onInsight, onReplay, live, followAgent, onFollowAgent, activeChange, onChange }: Props) {
  const [q, setQ] = useState("");
  const [hl, setHl] = useState(0);
  const results = useMemo(() => search(index, q), [index, q]);

  const layerCounts = useMemo(() => {
    const m = new Map<Layer, number>();
    for (const n of index.graph.nodes) m.set(n.layer, (m.get(n.layer) ?? 0) + 1);
    return m;
  }, [index]);
  const edgeCounts = useMemo(() => {
    const m = new Map<EdgeKind, number>();
    for (const e of index.graph.edges) m.set(e.kind, (m.get(e.kind) ?? 0) + 1);
    return m;
  }, [index]);

  const toggleLayer = (l: Layer) => {
    const s = new Set(filters.layers);
    if (s.has(l)) s.delete(l);
    else s.add(l);
    onFilters({ ...filters, layers: s });
  };
  const toggleEdge = (k: EdgeKind) => {
    const s = new Set(filters.edgeKinds);
    if (s.has(k)) s.delete(k);
    else s.add(k);
    onFilters({ ...filters, edgeKinds: s });
  };
  const pick = (id: string) => {
    onPick(id);
    setQ("");
  };

  const worst = insights.some((i) => i.severity === "critical") ? "critical" : insights.some((i) => i.severity === "warning") ? "warning" : "info";
  const tabs = (
    <div className="side-tabs" role="tablist">
      {index.graph.diff && (
        <button className={tab === "changes" ? "on" : ""} onClick={() => onTab("changes")} role="tab" aria-selected={tab === "changes"}>
          <GitCompareArrows size={14} /> Changes{" "}
          {index.graph.diff.changes.length > 0 && <span className={`count-pill sev-${index.graph.diff.changes.some((c) => c.severity === "high") ? "critical" : "warning"}`}>{index.graph.diff.changes.length}</span>}
        </button>
      )}
      {live && (
        <button className={tab === "live" ? "on" : ""} onClick={() => onTab("live")} role="tab" aria-selected={tab === "live"}>
          <Radio size={14} /> Live
        </button>
      )}
      <button className={tab === "explore" ? "on" : ""} onClick={() => onTab("explore")} role="tab" aria-selected={tab === "explore"}>
        <Compass size={14} /> Explore
      </button>
      <button className={tab === "insights" ? "on" : ""} onClick={() => onTab("insights")} role="tab" aria-selected={tab === "insights"}>
        <Lightbulb size={14} /> Insights {insights.length > 0 && <span className={`count-pill sev-${worst}`}>{insights.length}</span>}
      </button>
    </div>
  );

  if (tab === "changes" && index.graph.diff) {
    return (
      <aside className="sidebar">
        {tabs}
        <ChangesList index={index} diff={index.graph.diff} active={activeChange} onSelect={(i) => onChange?.(i)} />
      </aside>
    );
  }

  if (tab === "live" && live) {
    return (
      <aside className="sidebar">
        {tabs}
        <LiveFeed index={index} live={live} followAgent={!!followAgent} onFollowAgent={(on) => onFollowAgent?.(on)} onNode={onPick} />
      </aside>
    );
  }

  if (tab === "insights") {
    return (
      <aside className="sidebar">
        {tabs}
        <InsightsList index={index} insights={insights} active={activeInsight} onSelect={onInsight} onReplay={onReplay} onNode={onPick} />
      </aside>
    );
  }

  return (
    <aside className="sidebar">
      {tabs}
      <div className="search">
        <Search size={15} />
        <input
          placeholder="Search nodes…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setHl(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setHl((h) => Math.min(results.length - 1, h + 1));
            if (e.key === "ArrowUp") setHl((h) => Math.max(0, h - 1));
            if (e.key === "Enter" && results[hl]) pick(results[hl].id);
            if (e.key === "Escape") setQ("");
          }}
          aria-label="Search nodes"
        />
      </div>
      {q && (
        <div className="results">
          {results.length === 0 && <div className="result empty-note">No matches</div>}
          {results.map((n, i) => {
            const { Icon, color } = nodeVisual(n);
            const path = ancestors(index, n.id)
              .map((a) => index.nodes.get(a)?.name)
              .join(" › ");
            return (
              <button key={n.id} className={`result${i === hl ? " hl" : ""}`} onClick={() => pick(n.id)} onMouseEnter={() => setHl(i)}>
                <Icon size={15} color={color} style={{ flex: "none" }} />
                <div style={{ minWidth: 0 }}>
                  <div className="r-name">{n.name}</div>
                  {path && <div className="r-path">{path}</div>}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {!q && <JourneyList journeys={journeys} active={activeJourney} stepIdx={journeyStep} onOpen={onJourney} onStep={onJourneyStep} />}

      {lenses.length > 1 && (
        <div className="group">
          <div className="section-title">Show</div>
          <div className="lenses">
            {lenses.map((l) => (
              <button key={l} className={lens === l ? "on" : ""} aria-pressed={lens === l} title={LENS[l].title} onClick={() => onLens(l)}>
                {LENS[l].label}
              </button>
            ))}
          </div>
        </div>
      )}

      <details className="advanced">
        <summary>Layers and connections</summary>
      <div className="group">
        <div className="section-title">
          Layers
          <button onClick={() => onFilters({ ...filters, layers: new Set(LAYERS) })}>all</button>
        </div>
        {LAYERS.map((l) => {
          const on = filters.layers.has(l);
          const count = layerCounts.get(l) ?? 0;
          return (
            <button key={l} className={`toggle-row${on ? "" : " off"}`} onClick={() => toggleLayer(l)} disabled={!count} style={{ opacity: count ? 1 : 0.45 }}>
              <span className="check">{on && <Check size={11} strokeWidth={3} />}</span>
              {LAYER_LABEL[l]}
              <span className="count">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="group">
        <div className="section-title">
          Connections
          <button onClick={() => onFilters({ ...filters, edgeKinds: new Set(EDGE_KINDS) })}>all</button>
        </div>
        {EDGE_KINDS.map((k) => {
          const on = filters.edgeKinds.has(k);
          const count = edgeCounts.get(k) ?? 0;
          return (
            <button key={k} className={`toggle-row${on ? "" : " off"}`} onClick={() => toggleEdge(k)} disabled={!count} style={{ opacity: count ? 1 : 0.45 }}>
              <span className="check">{on && <Check size={11} strokeWidth={3} />}</span>
              <svg width="22" height="6" style={{ flex: "none" }}>
                <line x1="1" y1="3" x2="21" y2="3" stroke={edgeColor(k)} strokeWidth={2} strokeDasharray={EDGE_STYLE[k].dash} />
              </svg>
              {EDGE_STYLE[k].label}
              <span className="count">{count}</span>
            </button>
          );
        })}
      </div>
      </details>
      <div className="side-foot">
        Click a card to see what it connects to. Double-click to look inside. Point at a line to read it. Use the breadcrumbs to go back up.
      </div>
    </aside>
  );
}
