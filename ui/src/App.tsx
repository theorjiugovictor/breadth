import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { EDGE_KINDS, LAYERS, type FlowGraph, type Insight, type Severity } from "@breadth/schema";
import { applySketch, applyTargetPlan, checkConvergence, findJourneys, systemMap, renderAgentBrief, RULES, runInsights, withoutRemoved, type InvariantRule, type SketchEdit, type TargetPlan } from "@breadth/insights";
import { useSketch } from "./plan";
import { JourneyPlayer } from "./components/Journeys";
import { ancestors, buildIndex, commonAncestor, defaultFocus, ROOT } from "./graph/model";
import { computeView, MORE_ID, type Filters, computeOverview, bundleEdges, LENS, lensHome, lensShowing, type Lens } from "./graph/view";
import { Canvas, type InsightHighlight, type TraceOverlay } from "./components/Canvas";
import { Hologram3D, type ArchitectTool } from "./components/Hologram3D";
import { ArchitectDock } from "./components/ArchitectDock";
import { Sidebar, type SideTab } from "./components/Sidebar";
import { TopBar, Logo } from "./components/TopBar";
import { SidePanel, type Tab } from "./components/SidePanel";
import { TracePlayer } from "./components/TracePlayer";
import { Legend } from "./components/Legend";
import { IS_PAGES, loadDemo, loadInitial, parseGraph, type DemoEntry, type Loaded } from "./data";
import { RepoForm, RepoScan } from "./scan/RepoScan";
import { fetchInfo, useLive, type LiveState, type ServerInfo } from "./live";

type Theme = "light" | "dark";
type ChangeMark = { kind: "new" | "edited"; at: number };
/** How long "new" / "edited" badges stay on cards after a live update. */
const MARK_MS = 20_000;
/** Which changed node to follow: functions first, then other leaves, then files and folders. */
const FOLLOW_RANK: Record<string, number> = { function: 0, network_endpoint: 1, datastore: 1, queue: 1, external_api: 1, infra_resource: 1, module: 3 };

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem("breadth-theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* storage blocked */
  }
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
  const [loaded, setLoaded] = useState<Loaded>();
  const [demos, setDemos] = useState<DemoEntry[]>([]);
  const [error, setError] = useState<string>();
  const [booting, setBooting] = useState(true);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [repo, setRepo] = useState(() => new URLSearchParams(location.search).get("repo") ?? undefined);
  const [info, setInfo] = useState<ServerInfo>();
  const live = useLive(!!info?.live, setLoaded);

  const scanRepo = useCallback((r: string | undefined) => {
    const url = new URL(location.href);
    if (r) url.searchParams.set("repo", r);
    else url.searchParams.delete("repo");
    history.replaceState(null, "", url);
    setRepo(r);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("breadth-theme", theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  useEffect(() => {
    if (repo) {
      setBooting(false);
      return;
    }
    Promise.all([loadInitial(), fetchInfo()])
      .then(([{ loaded, demos }, info]) => {
        setDemos(demos);
        setInfo(info);
        if (loaded) setLoaded(info?.live ? { ...loaded, origin: "live" } : loaded);
      })
      .catch((e) => setError(String(e.message ?? e)))
      .finally(() => setBooting(false));
  }, []);

  const openText = useCallback((text: string, name: string) => {
    try {
      setLoaded(parseGraph(text, name));
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onFiles = useCallback(
    (files: FileList | null) => {
      const f = files?.[0];
      if (!f) return;
      f.text().then((t) => openText(t, f.name));
    },
    [openText],
  );

  // Drag & drop a flowgraph.json anywhere.
  useEffect(() => {
    const over = (e: DragEvent) => {
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      onFiles(e.dataTransfer?.files ?? null);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [onFiles]);

  const hidden = (
    <input ref={fileInput} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => onFiles(e.target.files)} />
  );

  if (repo && !loaded) {
    return (
      <RepoScan
        key={repo}
        input={repo}
        onDone={setLoaded}
        onCancel={() => {
          scanRepo(undefined);
          setBooting(true);
          loadInitial()
            .then(({ loaded, demos }) => {
              setDemos(demos);
              if (loaded) setLoaded(loaded);
            })
            .finally(() => setBooting(false));
        }}
      />
    );
  }

  if (booting) return <div className="center-screen empty-note">Loading…</div>;

  if (!loaded) {
    return (
      <div className="center-screen">
        {hidden}
        {dragging && <div className="drop-overlay" />}
        <div className="drop">
          <Logo />
          <h1>Open a flowgraph</h1>
          <p>Scan a public GitHub repository right here in the browser:</p>
          <RepoForm onSubmit={scanRepo} autoFocus />
          <p style={{ marginTop: 22 }}>
            Or run <code>breadth scan .</code> then <code>breadth serve</code>, or drop a <code>flowgraph.json</code> here.
          </p>
          {error && <p style={{ color: "var(--err)", whiteSpace: "pre-wrap" }}>{error}</p>}
          <button className="btn" onClick={() => fileInput.current?.click()}>
            Choose file
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {hidden}
      {dragging && <div className="drop-overlay" />}
      <ReactFlowProvider>
        <Workspace
          // A live graph changes in place: keep the workspace (focus, selection) across updates.
          key={loaded.origin === "live" ? "live" : loaded.name + loaded.graph.generatedAt}
          graph={loaded.graph}
          name={loaded.name}
          notice={loaded.notice}
          initialTab={loaded.origin === "repo" && (loaded.graph.insights?.length ?? 0) > 0 ? "insights" : "explore"}
          demos={demos}
          live={loaded.origin === "live" ? live : undefined}
          llm={info?.llm ?? undefined}
          theme={theme}
          onTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          onOpenFile={() => fileInput.current?.click()}
          onDemo={(d) => loadDemo(d).then(setLoaded).catch((e) => setError(e.message))}
        />
      </ReactFlowProvider>
    </>
  );
}

/** Breadcrumb root: the scanned project's name when known, else the file name. */
function rootLabel(graph: FlowGraph, file: string): string {
  const target = graph.sources?.find((s) => s.target)?.target;
  if (target && !target.endsWith(".json")) return target.replace(/\/+$/, "").split(/[\\/]/).pop() || file;
  return file.replace(/\.json$/, "");
}

interface WorkspaceProps {
  graph: FlowGraph;
  name: string;
  notice?: string;
  initialTab: SideTab;
  demos: DemoEntry[];
  live?: LiveState;
  llm?: { name: string; remote: boolean };
  theme: Theme;
  onTheme: () => void;
  onOpenFile: () => void;
  onDemo: (d: DemoEntry) => void;
}

function Workspace({ graph, name, notice, initialTab, demos, live, llm, theme, onTheme, onOpenFile, onDemo }: WorkspaceProps) {
  const [showNotice, setShowNotice] = useState(!!notice);
  const sketch = useSketch(live?.plan);
  const targetPlan = sketch.plan;
  const [drafting, setDrafting] = useState(false);
  const [archTool, setArchTool] = useState<ArchitectTool>("select");
  const [wireFrom, setWireFrom] = useState<string>();
  const [autoRotate, setAutoRotate] = useState(true);
  const [syncStatus, setSyncStatus] = useState<{ text: string; bad?: boolean }>();
  /** With recognisable parts, the first screen is the system itself; without, the highest useful level. */
  const [lens, setLens] = useState<Lens>(() => (systemMap(graph).parts.size ? "system" : "all"));
  const [focus, setFocus] = useState(() => (lens === "system" ? ROOT : defaultFocus(buildIndex(graph))));
  const effectiveGraph = useMemo(() => (sketch.empty ? graph : applyTargetPlan(graph, targetPlan, focus)), [graph, targetPlan, sketch.empty, focus]);
  const index = useMemo(() => buildIndex(effectiveGraph), [effectiveGraph]);
  const [selected, setSelected] = useState<string>();
  const [centerOn, setCenterOn] = useState<string>();
  const [filters, setFilters] = useState<Filters>(() => ({ layers: new Set(lens === "system" ? LENS.system.layers : LAYERS), edgeKinds: new Set(EDGE_KINDS) }));
  const system = useMemo(() => systemMap(effectiveGraph), [effectiveGraph]);
  const journeys = useMemo(() => findJourneys(withoutRemoved(graph)), [graph]);
  const [journeyId, setJourneyId] = useState<string>();
  const [journeyStep, setJourneyStep] = useState(0);
  const [mode, setMode] = useState<"map" | "trace" | "architect">("map");
  const [execId, setExecId] = useState(index.executions[0]?.id);
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [follow, setFollow] = useState(true);
  const [sideOpen, setSideOpen] = useState(true);
  const [tab, setTab] = useState<Tab>("overview");

  const [sideTab, setSideTab] = useState<SideTab>(graph.diff ? "changes" : live ? "live" : initialTab);
  const [activeChange, setActiveChange] = useState<number>();
  const [activeInsight, setActiveInsight] = useState<string>();
  const pendingStep = useRef<string>();
  const [followAgent, setFollowAgent] = useState(true);
  const [marks, setMarks] = useState<Map<string, ChangeMark>>(new Map());

  // A live graph was replaced: drop state that points at nodes that no longer exist.
  useEffect(() => {
    if (focus !== ROOT && !index.nodes.has(focus)) setFocus(ROOT);
    if (execId && !index.executions.some((x) => x.id === execId)) setExecId(index.executions[0]?.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  // Built-in rules always run on the loaded graph; findings from other tools in the file are kept.
  const insights: Insight[] = useMemo(() => {
    // A diff graph also holds what was removed; rules look at the new version only.
    const computed = runInsights(withoutRemoved(graph));
    const known = new Set(RULES.map((r) => r.id));
    const foreign = (graph.insights ?? []).filter((i) => !known.has(i.rule) && i.nodes.every((n) => index.nodes.has(n)));
    return [...computed, ...foreign];
  }, [graph, index]);
  const change = mode === "map" && activeChange !== undefined ? graph.diff?.changes[activeChange] : undefined;
  const insight = mode === "map" ? (insights.find((i) => i.id === activeInsight) ?? (change && { id: "change", rule: "change", title: change.text, severity: ({ high: "critical", medium: "warning", low: "info" } as const)[change.severity], nodes: change.nodes.filter((n) => index.nodes.has(n)), edges: change.edges })) : undefined;
  // Steps on shared nodes (a database, a topic, a third-party API) are followed from the caller's
  // level, with the shared node pinned next to it instead of opening wherever it lives.
  const exec0 = index.executions.find((x) => x.id === execId);
  const step0 = mode === "trace" ? exec0?.steps[stepIdx] : undefined;
  const sharedStep = !!step0 && ["datastore", "queue", "external_api"].includes(index.nodes.get(step0.node)?.kind ?? "");
  const followNode = useMemo(() => {
    if (!step0) return undefined;
    if (!sharedStep || !step0.parent) return step0.node;
    return exec0?.steps.find((s) => s.id === step0.parent)?.node ?? step0.node;
  }, [step0, sharedStep, exec0]);
  const pinned = useMemo(
    () => (insight ? new Set(insight.nodes) : sharedStep && step0 ? new Set([step0.node]) : undefined),
    [insight, sharedStep, step0],
  );
  const highlight: InsightHighlight | undefined = useMemo(
    () => (insight ? { nodes: new Set(insight.nodes), edges: new Set(insight.edges ?? []), severity: insight.severity } : undefined),
    [insight],
  );
  const flags = useMemo(() => {
    const rank: Record<Severity, number> = { critical: 3, warning: 2, info: 1 };
    const m = new Map<string, { count: number; severity: Severity }>();
    for (const i of insights) {
      const subject = i.nodes[0];
      const cur = m.get(subject);
      m.set(subject, { count: (cur?.count ?? 0) + 1, severity: cur && rank[cur.severity] > rank[i.severity] ? cur.severity : i.severity });
    }
    return m;
  }, [insights]);

  const overview = lens === "system" && focus === ROOT && system.parts.size > 0;
  const view = useMemo(() => {
    const v = overview ? computeOverview(index, system, pinned) : computeView(index, focus, filters, undefined, pinned);
    return { ...v, edges: bundleEdges(v.edges) };
  }, [overview, system, index, focus, filters, pinned]);
  const lenses = useMemo(() => {
    const layers = new Set(graph.nodes.map((n) => n.layer));
    const has = (["infra", "delivery", "specs"] as const).filter((l) => layers.has(LENS[l].layers[0]));
    return [...(system.parts.size ? (["system"] as const) : []), ...has, ...(has.length || !system.parts.size ? (["all"] as const) : [])];
  }, [graph, system]);
  const applyLens = useCallback((l: Lens) => {
    setLens(l);
    if (l !== "custom") setFilters((f) => ({ ...f, layers: new Set(LENS[l].layers) }));
  }, []);
  /** Something is about to be shown: switch the lens if the current one hides it. */
  const ensureVisible = useCallback((ids: string[]) => {
    const next = lensShowing(index, ids, lens, filters.layers);
    if (next !== lens) applyLens(next);
  }, [index, lens, filters.layers, applyLens]);
  const journey = mode === "map" ? journeys.find((j) => j.id === journeyId) : undefined;
  const jStep = journey && Math.min(journeyStep, journey.steps.length - 1);
  const exec = index.executions.find((x) => x.id === execId);
  const step = mode === "trace" ? exec?.steps[stepIdx] : undefined;

  const goTo = useCallback((id: string) => {
    setFocus(id);
    setCenterOn(undefined);
  }, []);

  /** Open a node: the panel closes so the new level gets the full canvas. */
  const drill = useCallback(
    (id: string) => {
      if (mode === "map") setSelected(undefined);
      goTo(id);
    },
    [goTo, mode],
  );

  /** Show a node: open its parent level, select it, centre on it. */
  const reveal = useCallback(
    (id: string) => {
      const parent = index.nodes.get(id)?.parent;
      const level = parent && index.nodes.has(parent) ? parent : ROOT;
      ensureVisible([id]);
      setFocus(lens === "system" && (system.parts.has(id) || system.resources.has(id)) ? ROOT : level);
      setSelected(id);
      setCenterOn(id);
    },
    [index, ensureVisible, lens, system],
  );

  const selectInsight = useCallback(
    (id: string | undefined) => {
      setActiveInsight(id);
      setActiveChange(undefined);
      const i = insights.find((x) => x.id === id);
      if (!i) return;
      setMode("map");
      setJourneyId(undefined);
      ensureVisible(i.nodes);
      // Open the level that holds the subject; other involved nodes are pinned as context.
      const lca = commonAncestor(index, i.nodes);
      const subjectParent = index.nodes.get(i.nodes[0])?.parent;
      const level = lca !== ROOT || i.nodes.length === 1 ? lca : subjectParent && index.nodes.has(subjectParent) ? subjectParent : ROOT;
      setFocus(level);
      setSelected(i.nodes[0]);
      setCenterOn(undefined);
    },
    [insights, index, ensureVisible],
  );

  const selectChange = useCallback(
    (i: number | undefined) => {
      setActiveChange(i);
      setActiveInsight(undefined);
      const c = i === undefined ? undefined : graph.diff?.changes[i];
      const ids = c?.nodes.filter((n) => index.nodes.has(n)) ?? [];
      if (!ids.length) return;
      setMode("map");
      setJourneyId(undefined);
      ensureVisible(ids);
      const lca = commonAncestor(index, ids);
      const subjectParent = index.nodes.get(ids[0])?.parent;
      setFocus(lca !== ROOT || ids.length === 1 ? lca : subjectParent && index.nodes.has(subjectParent) ? subjectParent : ROOT);
      setSelected(ids[0]);
      setCenterOn(undefined);
    },
    [graph, index, ensureVisible],
  );

  // The change set as badges: added, edited and removed nodes, added and removed edges.
  const diffMarks = useMemo(() => {
    const d = graph.diff;
    if (!d) return undefined;
    const m = new Map<string, "new" | "edited" | "removed">();
    for (const id of d.changed) m.set(id, "edited");
    for (const id of d.added) m.set(id, "new");
    for (const id of d.removed) m.set(id, "removed");
    return m;
  }, [graph]);
  const edgeMarks = useMemo(() => {
    const d = graph.diff;
    if (!d) return undefined;
    return new Map<string, "added" | "removed">([...d.edgesAdded.map((id) => [id, "added"] as const), ...d.edgesRemoved.map((id) => [id, "removed"] as const)]);
  }, [graph]);

  const replayInsight = useCallback((i: Insight) => {
    if (!i.execution) return;
    setActiveInsight(undefined);
    pendingStep.current = i.steps?.[0];
    setExecId(i.execution);
    setMode("trace");
  }, []);

  // Entering trace mode: open the level that contains the whole run.
  useEffect(() => {
    if (mode !== "trace" || !exec) return;
    const ids = [...new Set(exec.steps.map((s) => s.node))];
    ensureVisible(ids);
    setFocus(commonAncestor(index, ids));
    const pending = pendingStep.current ? exec.steps.findIndex((st) => st.id === pendingStep.current) : -1;
    pendingStep.current = undefined;
    setStepIdx(Math.max(0, pending));
    setPlaying(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, execId]);

  // Follow: when the active node is hidden inside a card, drill to its level.
  useEffect(() => {
    if (!step || !followNode) return;
    setSelected(step.node);
    if (!follow) return;
    const rep = view.repOf(followNode);
    if (rep === followNode) return;
    const parent = index.nodes.get(followNode)?.parent;
    const target = parent && index.nodes.has(parent) ? parent : ROOT;
    // Only drill down into the containing card; never jump sideways.
    if (rep === undefined || rep === MORE_ID || ancestors(index, followNode).includes(rep) || rep === focus) setFocus(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step?.id, follow]);

  // Playback.
  useEffect(() => {
    if (mode !== "trace" || !playing || !exec) return;
    if (stepIdx >= exec.steps.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setStepIdx((i) => i + 1), 1100);
    return () => clearTimeout(t);
  }, [mode, playing, stepIdx, exec]);

  const openJourney = useCallback((id: string | undefined) => {
    setJourneyId(id);
    setJourneyStep(0);
    setPlaying(!!id);
    if (!id) return;
    setMode("map");
    setActiveInsight(undefined);
    setActiveChange(undefined);
    setSelected(undefined);
    applyLens("system");
    goTo(ROOT);
  }, [applyLens, goTo]);

  useEffect(() => {
    if (!playing || !journey || jStep === undefined) return;
    if (jStep >= journey.steps.length - 1) {
      setPlaying(false);
      return;
    }
    // Long enough to read the sentence.
    const t = setTimeout(() => setJourneyStep(jStep + 1), 1100 + journey.steps[jStep].text.length * 32);
    return () => clearTimeout(t);
  }, [playing, journey, jStep]);

  const trace: TraceOverlay | undefined = useMemo(() => {
    if (journey && jStep !== undefined) {
      const done = journey.steps.slice(0, jStep + 1);
      const nodesOf = (steps: typeof done) => new Set(steps.flatMap((s) => [...s.through, s.node]));
      return {
        activeNode: journey.steps[jStep].node,
        visited: nodesOf(done),
        runs: new Map(),
        errors: new Set(),
        traversedEdges: new Set(done.flatMap((s) => s.edges)),
        // The line that arrives at this step, not every line passed on the way.
        currentEdge: journey.steps[jStep].edges.at(-1),
        scope: { nodes: nodesOf(journey.steps), edges: new Set(journey.steps.flatMap((s) => s.edges)) },
      };
    }
    if (mode !== "trace" || !exec) return undefined;
    const done = exec.steps.slice(0, stepIdx + 1);
    const runs = new Map<string, number>();
    for (const s of exec.steps) runs.set(s.node, (runs.get(s.node) ?? 0) + 1);
    return {
      activeNode: step?.node,
      visited: new Set(done.map((s) => s.node)),
      runs,
      errors: new Set(done.filter((s) => s.status === "error").map((s) => s.node)),
      traversedEdges: new Set(done.map((s) => s.via).filter(Boolean) as string[]),
      currentEdge: step?.via,
    };
  }, [mode, exec, stepIdx, step, journey, jStep]);

  // Live: badge what just changed and follow the agent to it.
  useEffect(() => {
    const c = live?.change;
    if (!c) return;
    const now = Date.now();
    setMarks((m) => {
      const next = new Map(m);
      for (const id of c.changed) if (next.get(id)?.kind !== "new") next.set(id, { kind: "edited", at: now });
      for (const id of c.added) next.set(id, { kind: "new", at: now });
      return next;
    });
    if (!followAgent || mode !== "map" || activeInsight || journeyId) return;
    const ids = [...c.added, ...c.changed].filter((id) => index.nodes.has(id));
    const rank = (id: string) => (FOLLOW_RANK[index.nodes.get(id)!.kind] ?? 2) * 2 + (c.added.includes(id) ? 0 : 1);
    const target = ids.sort((a, b) => rank(a) - rank(b))[0];
    if (!target) return;
    const parent = index.nodes.get(target)?.parent;
    ensureVisible([target]);
    setFocus(parent && index.nodes.has(parent) ? parent : ROOT);
    setCenterOn(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.change?.version]);

  // Expire change badges.
  useEffect(() => {
    if (!marks.size) return;
    const oldest = Math.min(...[...marks.values()].map((m) => m.at));
    const t = setTimeout(
      () => setMarks((m) => new Map([...m].filter(([, v]) => Date.now() - v.at < MARK_MS))),
      Math.max(50, oldest + MARK_MS - Date.now()),
    );
    return () => clearTimeout(t);
  }, [marks]);
  const markKinds = useMemo(() => new Map([...marks].map(([id, m]) => [id, m.kind])), [marks]);

  // Keyboard: Esc closes the panel, Backspace goes up a level, arrows step through a trace.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["INPUT", "SELECT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)) return;
      if (journey && jStep !== undefined) {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          setPlaying(false);
          setJourneyStep(e.key === "ArrowRight" ? Math.min(journey.steps.length - 1, jStep + 1) : Math.max(0, jStep - 1));
        }
        // On a focused button, space already presses it.
        if (e.key === " " && !(e.target as HTMLElement)?.closest?.("button")) {
          e.preventDefault();
          setPlaying((p) => !p);
        }
      }
      if (e.key === "Escape") {
        if (selected) setSelected(undefined);
        else setJourneyId(undefined);
        setSelected(undefined);
        setActiveInsight(undefined);
        setActiveChange(undefined);
      }
      if (e.key === "Backspace" && focus !== ROOT) {
        const p = lens === "system" && system.parts.has(focus) ? undefined : index.nodes.get(focus)?.parent;
        goTo(p && index.nodes.has(p) ? p : ROOT);
      }
      if (mode === "trace" && exec) {
        if (e.key === "ArrowRight") setStepIdx((i) => Math.min(exec.steps.length - 1, i + 1));
        if (e.key === "ArrowLeft") setStepIdx((i) => Math.max(0, i - 1));
        if (e.key === " ") {
          e.preventDefault();
          setPlaying((p) => !p);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus, index, mode, exec, goTo, journey, jStep, selected, lens, system]);

  const selectedReal = selected && index.nodes.has(selected) ? selected : undefined;
  const convergence = useMemo(() => checkConvergence(graph, targetPlan), [graph, targetPlan]);

  /** Edit the sketch with the same rules the agent's edits go through; what cannot be done is shown. */
  const draw = useCallback(
    (e: SketchEdit) => {
      let problems: string[] = [];
      sketch.edit((p) => {
        const r = applySketch(p, graph, e, "human");
        problems = r.problems;
        return r.plan;
      });
      setSyncStatus(problems.length ? { text: problems.join(". "), bad: true } : undefined);
    },
    [graph, sketch.edit],
  );

  const handleArchNodeAction = useCallback(
    (id: string) => {
      if (id === MORE_ID) return;
      const staged = targetPlan.addNodes.some((n) => n.id === id);
      if (archTool === "remove") {
        draw(staged || targetPlan.removeNodes.includes(id) ? { drop: [id] } : { remove: [id] });
        return;
      }
      if (archTool === "select") return;
      if (!wireFrom || wireFrom === id) {
        setWireFrom(wireFrom ? undefined : id);
        return;
      }
      if (archTool === "wire") draw({ wire: [{ from: wireFrom, to: id }] });
      else {
        const rule: InvariantRule = archTool === "guard" ? { type: "must_be_guarded", target: wireFrom, by: id } : { type: "must_traverse", from: wireFrom, through: id };
        draw({ rules: [{ rule }] });
      }
      setWireFrom(undefined);
    },
    [archTool, wireFrom, targetPlan, draw],
  );

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const approve = async () => {
    sketch.edit((p) => p, "approved");
    const saved = await sketch.flush();
    const copied = await copy(renderAgentBrief({ ...targetPlan, status: "approved" }, convergence));
    setSyncStatus(
      saved
        ? { text: `Approved. Tell your agent: "Build the approved breadth plan"${copied ? " (the brief is on your clipboard too)" : ""}.` }
        : { text: copied ? "Copied the brief. Paste it to your agent." : "Could not save or copy the plan.", bad: !copied },
    );
  };

  const draftWithAi = async () => {
    const request = targetPlan.intent?.trim();
    if (!request) return setSyncStatus({ text: "Say what you want to change first.", bad: true });
    if (!llm) {
      await sketch.flush();
      const ok = await copy(`Help me plan this change on the breadth sketch before writing any code. Read the sketch with breadth_target_plan, draw your proposal with breadth_sketch, and ask me what you need to know.\n\nWhat I want: ${request}`);
      return setSyncStatus(ok ? { text: "Prompt copied. Paste it to your coding agent and its proposal appears here." } : { text: "Ask your coding agent to plan this with breadth_sketch." });
    }
    setDrafting(true);
    setSyncStatus(undefined);
    try {
      await sketch.flush();
      const res = await fetch("/api/plan/draft", { method: "POST", headers: { "content-type": "application/json", "x-breadth": "1" }, body: JSON.stringify({ request }) });
      const d = (await res.json()) as { plan?: TargetPlan; applied?: string[]; problems?: string[]; error?: string };
      if (!res.ok) throw new Error(d.error ?? "the model did not answer");
      if (d.plan) sketch.receive(d.plan);
      setSyncStatus({ text: `${d.applied?.length ? `${llm.name} suggested ${d.applied.length} change${d.applied.length === 1 ? "" : "s"}. Keep or remove each one.` : "Nothing to add."}${d.problems?.length ? ` Left out: ${d.problems.join(". ")}` : ""}` });
    } catch (e) {
      setSyncStatus({ text: (e as Error).message, bad: true });
    } finally {
      setDrafting(false);
    }
  };

  return (
    <div className={`app${sideOpen ? "" : " no-side"}${graph.diff ? " diff-mode" : ""}`}>
      <TopBar
        index={index}
        focus={focus}
        mode={mode}
        theme={theme}
        graphName={rootLabel(graph, name)}
        fileName={name}
        demos={demos}
        onFocus={goTo}
        onMode={(m) => {
          setMode(m);
          setPlaying(false);
          if (m === "trace") setTab("overview");
        }}
        onTheme={onTheme}
        onToggleSide={() => setSideOpen((s) => !s)}
        onOpenFile={onOpenFile}
        onDemo={onDemo}
        live={live}
      />
      <Sidebar
        index={index}
        filters={filters}
        onFilters={(f) => {
          setFilters(f);
          if (f.layers !== filters.layers) setLens("custom");
        }}
        lens={lens}
        lenses={lenses}
        onLens={(l) => {
          applyLens(l);
          setJourneyId(undefined);
          setActiveInsight(undefined);
          setActiveChange(undefined);
          setSelected(undefined);
          goTo(lensHome(index, l));
        }}
        journeys={journeys}
        activeJourney={journey?.id}
        journeyStep={jStep ?? 0}
        onJourney={openJourney}
        onJourneyStep={(i) => {
          setJourneyStep(i);
          setPlaying(false);
        }}
        onPick={reveal}
        tab={sideTab}
        onTab={setSideTab}
        insights={insights}
        activeInsight={activeInsight}
        onInsight={selectInsight}
        onReplay={replayInsight}
        live={live}
        followAgent={followAgent}
        onFollowAgent={setFollowAgent}
        activeChange={activeChange}
        onChange={selectChange}
      />
      <main className="canvas-area">
        {mode === "architect" ? (
          <>
            <Hologram3D
              view={view}
              selected={selectedReal ? view.repOf(selectedReal) : undefined}
              theme={theme}
              tool={archTool}
              wireFrom={wireFrom}
              autoRotate={autoRotate}
              onSelect={(id) => setSelected(id === MORE_ID ? undefined : id)}
              onDrill={drill}
              onNodeAction={handleArchNodeAction}
            />
            <ArchitectDock
              plan={targetPlan}
              convergence={convergence}
              tool={archTool}
              wireFromName={wireFrom ? index.nodes.get(wireFrom)?.name ?? wireFrom : undefined}
              autoRotate={autoRotate}
              syncStatus={syncStatus}
              onTool={(t) => {
                setArchTool(t);
                setWireFrom(undefined);
              }}
              onToggleRotate={() => setAutoRotate((r) => !r)}
              saveState={sketch.saveState}
              llmName={llm?.name}
              drafting={drafting}
              nameOf={(id) => index.nodes.get(id)?.name ?? id}
              onDraw={draw}
              onIntent={(intent) => sketch.edit((p) => ({ ...p, intent }))}
              onAnswer={(id, answer) => sketch.edit((p) => ({ ...p, questions: p.questions?.map((q) => (q.id === id ? { ...q, answer } : q)) }))}
              onDraft={draftWithAi}
              onApprove={approve}
              onCopyBrief={async () => setSyncStatus((await copy(renderAgentBrief(targetPlan, convergence))) ? { text: "Copied the brief." } : { text: "The browser blocked the clipboard.", bad: true })}
              onReset={() => {
                sketch.clear();
                setWireFrom(undefined);
                setSyncStatus(undefined);
              }}
            />
          </>
        ) : (
          <Canvas
            view={view}
            selected={selectedReal ? view.repOf(selectedReal) : undefined}
            trace={trace}
            theme={theme}
            centerOn={centerOn}
            highlight={highlight}
            flags={flags}
            marks={diffMarks ? new Map([...diffMarks, ...markKinds]) : live ? markKinds : undefined}
            edgeMarks={edgeMarks}
            live={!!live}
            onSelect={(id) => setSelected(id === MORE_ID ? undefined : id)}
            onDrill={drill}
          />
        )}
        {insight && (
          <div className="insight-banner">
            <span>{insight.title}</span>
            <button
              onClick={() => {
                setActiveInsight(undefined);
                setActiveChange(undefined);
              }}
            >
              Clear
            </button>
          </div>
        )}
        {showNotice && notice && !insight && (
          <div className="insight-banner">
            <span>{notice}</span>
            <button onClick={() => setShowNotice(false)}>Dismiss</button>
          </div>
        )}
        {view.nodes.length === 0 && <div className="canvas-note">Nothing to show here with the current filters.</div>}
        {view.hidden > 0 && !insight && <div className="canvas-note">{view.hidden} less connected nodes are grouped. Search or drill in to see them.</div>}
        {!journey && <Legend kinds={new Set(view.edges.map((e) => e.kind))} />}
        {journey && jStep !== undefined && (
          <JourneyPlayer
            journey={journey}
            stepIdx={jStep}
            playing={playing}
            onStep={(i) => {
              setJourneyStep(i);
              setPlaying(false);
            }}
            onPlay={setPlaying}
            onClose={() => openJourney(undefined)}
          />
        )}
        {mode === "trace" && exec && (
          <TracePlayer
            index={index}
            exec={exec}
            stepIdx={stepIdx}
            playing={playing}
            follow={follow}
            onExec={setExecId}
            onStep={(i) => {
              setStepIdx(i);
              setPlaying(false);
            }}
            onPlay={setPlaying}
            onFollow={setFollow}
          />
        )}
      </main>
      {selectedReal && (
        <SidePanel
          key={selectedReal}
          index={index}
          nodeId={selectedReal}
          execId={mode === "trace" ? execId : undefined}
          activeStep={step}
          onSelect={reveal}
          onDrill={drill}
          onClose={() => setSelected(undefined)}
          tab={tab}
          onTab={setTab}
          llm={llm}
        />
      )}
    </div>
  );
}
