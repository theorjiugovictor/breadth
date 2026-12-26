import { useState, type CSSProperties, type ReactNode } from "react";
import { Copy, Cpu, Database, GitBranch, Globe, Plus, Send, Shield, ShieldCheck, RotateCw, Sparkles, Trash2, Waypoints, Workflow } from "lucide-react";
import { isApproved, type ConvergenceReport, type SketchEdit, type TargetPlan } from "@breadth/insights";
import type { SaveState } from "../plan";
import type { ArchitectTool } from "./Hologram3D";

interface Props {
  plan: TargetPlan;
  convergence: ConvergenceReport;
  tool: ArchitectTool;
  wireFromName?: string;
  autoRotate: boolean;
  syncStatus?: { text: string; bad?: boolean };
  saveState: SaveState;
  /** The configured model, when there is one; otherwise drafting goes through the coding agent. */
  llmName?: string;
  drafting: boolean;
  nameOf: (id: string) => string;
  onTool: (t: ArchitectTool) => void;
  onToggleRotate: () => void;
  onDraw: (e: SketchEdit) => void;
  onIntent: (text: string) => void;
  onAnswer: (id: string, answer: string) => void;
  onDraft: () => void;
  onApprove: () => void;
  onCopyBrief: () => void;
  onReset: () => void;
}

const PRESETS = [
  { label: "Cache / DB", kind: "datastore", defaultName: "redis-cache", icon: Database },
  { label: "Queue", kind: "queue", defaultName: "events-queue", icon: Waypoints },
  { label: "Guard", kind: "function", defaultName: "verify_guard", icon: Shield },
  { label: "Service", kind: "service", defaultName: "worker-svc", icon: Cpu },
  { label: "External API", kind: "external_api", defaultName: "api.partner.io", icon: Globe },
];
const MORE = [
  { label: "Function", kind: "function", defaultName: "new_function" },
  { label: "Module", kind: "module", defaultName: "new_module" },
  { label: "Endpoint", kind: "network_endpoint", defaultName: "POST /new" },
  { label: "Infrastructure", kind: "infra_resource", defaultName: "new_resource" },
  { label: "Pipeline", kind: "pipeline", defaultName: "new-pipeline" },
];

const line = "1px solid rgba(148, 163, 184, 0.3)";
const field: CSSProperties = { width: "100%", boxSizing: "border-box", padding: "6px 8px", borderRadius: 7, border: line, background: "rgba(15, 23, 42, 0.8)", color: "#f8fafc", fontSize: 12, fontFamily: "inherit" };
const button: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5, padding: "6px 9px", borderRadius: 7, border: line, background: "transparent", color: "#e2e8f0", fontSize: 12, cursor: "pointer" };
const panel: CSSProperties = { position: "absolute", borderRadius: 14, background: "rgba(9, 14, 28, 0.9)", color: "#e2e8f0", backdropFilter: "blur(12px)", zIndex: 10, boxShadow: "0 10px 30px rgba(0, 0, 0, 0.35)" };

const HINT: Record<Exclude<ArchitectTool, "select">, [string, (n: string) => string]> = {
  wire: ["Click the node the wire starts from", (n) => `Click the node that "${n}" connects to`],
  invariant: ["Click the node that must reach something", (n) => `Click what "${n}" must reach`],
  guard: ["Click the node to protect", (n) => `Click the check that must run before "${n}"`],
  remove: ["Click a node to mark it for removal", () => "Click a node to mark it for removal"],
};

function Item({ color, agent, onDrop, title, children }: { color: string; agent?: boolean; onDrop: () => void; title?: string; children: ReactNode }) {
  return (
    <div className="sketch-item" title={title} style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6, color }}>
      <span style={{ overflowWrap: "anywhere" }}>
        {children}
        {agent && <span style={{ marginLeft: 6, padding: "0 5px", borderRadius: 5, fontSize: 10, background: "rgba(192, 132, 252, 0.2)", color: "#d8b4fe" }}>agent</span>}
      </span>
      <button onClick={onDrop} aria-label="Take off the sketch" title="Take off the sketch" style={{ background: "none", border: 0, color: "#94a3b8", cursor: "pointer" }}>
        ×
      </button>
    </div>
  );
}

export function ArchitectDock(p: Props) {
  const { plan, convergence, tool } = p;
  const [name, setName] = useState("");
  const total = convergence.satisfied.length + convergence.remaining.length;
  const approved = isApproved(plan);
  const hasItems = total > 0 || plan.invariants.length > 0;
  const open = plan.questions?.filter((q) => !q.answer?.trim()).length ?? 0;
  const built = (id: string) => convergence.satisfied.some((s) => s.id === id);
  const mark = (id: string) => (built(id) ? "✓" : "○");
  const tint = (id: string) => (built(id) ? "#34d399" : "#bae6fd");

  const add = (preset: { kind: string; defaultName: string }) => {
    p.onDraw({ add: [{ name: name.trim() || preset.defaultName, kind: preset.kind }] });
    setName("");
  };
  const toolButton = (t: Exclude<ArchitectTool, "select">, label: string, title: string, on: string, icon: ReactNode) => (
    <button onClick={() => p.onTool(tool === t ? "select" : t)} aria-pressed={tool === t} title={title} style={{ ...button, background: tool === t ? on : "transparent" }}>
      {icon} {label}
    </button>
  );

  return (
    <>
      <aside
        className="sketch-panel"
        style={{ ...panel, right: 16, top: 16, width: 308, maxHeight: "calc(100% - 130px)", overflowY: "auto", padding: 14, fontSize: 12, border: `1px solid ${convergence.converged && hasItems ? "rgba(52, 211, 153, 0.55)" : "rgba(56, 189, 248, 0.35)"}` }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <span style={{ fontWeight: 700, color: "#7dd3fc" }}>
            Sketch <span style={{ fontWeight: 400, color: approved ? "#34d399" : "#fbbf24" }}>{approved ? "approved" : "draft"}</span>
          </span>
          <span style={{ fontWeight: 700, color: convergence.converged && hasItems ? "#34d399" : "#38bdf8" }}>{total > 0 ? `${convergence.score}% complete` : ""}</span>
        </div>
        {total > 0 && (
          <div style={{ height: 5, borderRadius: 99, background: "rgba(148, 163, 184, 0.2)", overflow: "hidden", marginBottom: 10 }}>
            <div style={{ height: "100%", width: `${convergence.score}%`, background: convergence.converged ? "#34d399" : "#38bdf8", transition: "width 240ms ease" }} />
          </div>
        )}

        <label style={{ display: "block", marginBottom: 10 }}>
          <span style={{ display: "block", marginBottom: 4, color: "#94a3b8" }}>What do you want to change?</span>
          <textarea value={plan.intent ?? ""} onChange={(e) => p.onIntent(e.target.value)} rows={3} placeholder="Add refunds, with a fraud check before the money goes back" style={{ ...field, resize: "vertical" }} />
        </label>
        <button
          onClick={p.onDraft}
          disabled={p.drafting}
          title={p.llmName ? `Ask ${p.llmName} to draw a first version, or what is missing` : "Copies a prompt. Your coding agent then draws here over MCP"}
          style={{ ...button, width: "100%", marginBottom: 12, border: "1px solid rgba(192, 132, 252, 0.45)", color: "#e9d5ff", opacity: p.drafting ? 0.6 : 1 }}
        >
          <Sparkles size={13} /> {p.drafting ? "Drawing…" : p.llmName ? (hasItems ? "Suggest what is missing" : "Draft with AI") : "Ask my agent to draw"}
        </button>

        {tool !== "select" && (
          <div style={{ padding: "6px 8px", borderRadius: 8, background: "rgba(56, 189, 248, 0.14)", color: "#bae6fd", marginBottom: 10 }}>{p.wireFromName ? HINT[tool][1](p.wireFromName) : HINT[tool][0]}</div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
          {plan.addNodes.map((n) => (
            <Item key={n.id} color={tint(n.id)} agent={n.by === "agent"} title={n.description} onDrop={() => p.onDraw({ drop: [n.id] })}>
              {mark(n.id)} add {n.kind.replace(/_/g, " ")} <b>{n.name}</b>
            </Item>
          ))}
          {plan.addEdges.map((e) => (
            <Item key={e.id} color={tint(e.id)} agent={e.by === "agent"} title={e.label} onDrop={() => p.onDraw({ drop: [e.id] })}>
              {mark(e.id)} {p.nameOf(e.from)} → {p.nameOf(e.to)} <span style={{ opacity: 0.6 }}>({e.kind.replace(/_/g, " ")})</span>
            </Item>
          ))}
          {plan.removeNodes.map((id) => (
            <Item key={id} color={built(id) ? "#34d399" : "#fca5a5"} onDrop={() => p.onDraw({ drop: [id] })}>
              {mark(id)} remove {built(id) ? (id.split(/[#/]/).pop() ?? id) : p.nameOf(id)}
            </Item>
          ))}
          {plan.invariants.map((inv) => {
            const bad = convergence.violations.some((v) => v.invariantId === inv.id);
            const waiting = convergence.unchecked.find((u) => u.invariantId === inv.id);
            return (
              <Item key={inv.id} color={bad ? "#f87171" : waiting ? "#fbbf24" : "#34d399"} title={waiting?.text ?? inv.description} onDrop={() => p.onDraw({ drop: [inv.id] })}>
                {bad ? "✖" : waiting ? "?" : "✓"} {inv.name}
              </Item>
            );
          })}
          {!hasItems && <div style={{ opacity: 0.7, lineHeight: 1.45 }}>Draw it yourself with the tools below, or describe it above and let the agent draw first. You can both change everything. Nothing is built until you approve it.</div>}
        </div>

        {!!plan.questions?.length && (
          <div style={{ marginBottom: 12, paddingTop: 10, borderTop: line }}>
            <div style={{ color: "#d8b4fe", marginBottom: 6 }}>Questions for you{open ? ` (${open} open)` : ""}</div>
            {plan.questions.map((q) => (
              <label key={q.id} style={{ display: "block", marginBottom: 8 }}>
                <span style={{ display: "block", marginBottom: 3, lineHeight: 1.4 }}>{q.text}</span>
                <input value={q.answer ?? ""} onChange={(e) => p.onAnswer(q.id, e.target.value)} placeholder="Your answer" style={field} />
              </label>
            ))}
          </div>
        )}

        <div style={{ display: "flex", gap: 6 }}>
          <button onClick={p.onApprove} disabled={!hasItems} title="The agent may build it from now on" style={{ ...button, flex: 1, border: 0, background: approved ? "#047857" : "#0284c7", color: "#fff", fontWeight: 600, opacity: hasItems ? 1 : 0.5 }}>
            <Send size={13} /> {approved ? "Approved" : "Approve and send"}
          </button>
          <button onClick={p.onCopyBrief} aria-label="Copy the brief" title="Copy the brief" style={button}>
            <Copy size={13} />
          </button>
          <button onClick={p.onReset} aria-label="Clear the sketch" title="Clear the sketch" style={{ ...button, color: "#f87171" }}>
            <Trash2 size={13} />
          </button>
        </div>
        <div style={{ marginTop: 8, fontSize: 11, lineHeight: 1.4, color: p.syncStatus?.bad ? "#fca5a5" : p.syncStatus ? "#34d399" : "#94a3b8" }}>
          {p.syncStatus?.text ?? { saving: "Saving…", saved: "Saved. Your agent sees this sketch.", local: "" }[p.saveState]}
        </div>
      </aside>

      <div style={{ ...panel, left: "50%", bottom: 18, transform: "translateX(-50%)", display: "flex", alignItems: "center", justifyContent: "center", gap: 7, padding: "8px 12px", border: "1px solid rgba(56, 189, 248, 0.32)", flexWrap: "wrap", width: "max-content", maxWidth: "calc(100% - 32px)", boxSizing: "border-box" }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Component name…" aria-label="Component name" style={{ ...field, width: 130 }} />
        {PRESETS.map((x) => (
          <button key={x.label} onClick={() => add(x)} title={`Add: ${x.label}`} style={{ ...button, border: "1px solid rgba(56, 189, 248, 0.35)", background: "rgba(56, 189, 248, 0.12)", color: "#bae6fd" }}>
            <Plus size={11} />
            <x.icon size={12} />
            {x.label}
          </button>
        ))}
        <select
          value=""
          aria-label="Add another kind of component"
          onChange={(e) => {
            const x = MORE.find((m) => m.label === e.target.value);
            if (x) add(x);
          }}
          style={{ ...button, background: "#0f1a30", color: "#bae6fd" }}
        >
          <option value="">More…</option>
          {MORE.map((x) => (
            <option key={x.label}>{x.label}</option>
          ))}
        </select>
        <span style={{ width: 1, height: 20, background: "rgba(148, 163, 184, 0.25)" }} />
        {toolButton("wire", "Wire", "Connect two nodes", "#0284c7", <GitBranch size={12} />)}
        {toolButton("invariant", "Must reach", "Rule: one node must reach another", "#059669", <Workflow size={12} />)}
        {toolButton("guard", "Must be guarded", "Rule: every path to a node must pass a check", "#059669", <ShieldCheck size={12} />)}
        {toolButton("remove", "Remove", "Mark a node for removal", "#dc2626", <Trash2 size={12} />)}
        <button onClick={p.onToggleRotate} aria-pressed={p.autoRotate} aria-label="Slow rotation" title="Slow rotation" style={{ ...button, background: p.autoRotate ? "rgba(56, 189, 248, 0.25)" : "transparent" }}>
          <RotateCw size={12} />
        </button>
      </div>
    </>
  );
}
