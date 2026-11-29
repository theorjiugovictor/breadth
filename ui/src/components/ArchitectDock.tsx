import { useState } from "react";
import { CheckCircle2, Copy, Cpu, Database, GitBranch, Globe, Plus, RotateCw, Send, Shield, ShieldCheck, Trash2, Waypoints } from "lucide-react";
import type { ConvergenceReport, ProposedNode, TargetPlan } from "@breadth/insights";
import type { ArchitectTool } from "./Hologram3D";

interface Props {
  plan: TargetPlan;
  convergence: ConvergenceReport;
  tool: ArchitectTool;
  wireFromName?: string;
  autoRotate: boolean;
  syncStatus?: string;
  onTool: (t: ArchitectTool) => void;
  onToggleRotate: () => void;
  onAddNode: (node: ProposedNode) => void;
  onRemoveItem: (kind: "addNode" | "addEdge" | "removeNode" | "invariant", id: string) => void;
  onSync: () => void;
  onCopyBrief: () => void;
  onReset: () => void;
}

const PRESETS: { label: string; kind: ProposedNode["kind"]; layer: ProposedNode["layer"]; defaultName: string; icon: typeof Database }[] = [
  { label: "Cache / DB", kind: "datastore", layer: "runtime", defaultName: "redis-cache", icon: Database },
  { label: "Queue", kind: "queue", layer: "messaging", defaultName: "events-queue", icon: Waypoints },
  { label: "Guard", kind: "function", layer: "code", defaultName: "verify_guard", icon: Shield },
  { label: "Service", kind: "service", layer: "code", defaultName: "worker-svc", icon: Cpu },
  { label: "External API", kind: "external_api", layer: "network", defaultName: "api.partner.io", icon: Globe },
];

export function ArchitectDock({
  plan,
  convergence,
  tool,
  wireFromName,
  autoRotate,
  syncStatus,
  onTool,
  onToggleRotate,
  onAddNode,
  onRemoveItem,
  onSync,
  onCopyBrief,
  onReset,
}: Props) {
  const [customName, setCustomName] = useState("");
  const totalTargets = convergence.satisfied.length + convergence.remaining.length;

  const spawn = (preset: (typeof PRESETS)[number]) => {
    const name = customName.trim() || preset.defaultName;
    const angle = Math.random() * Math.PI * 2;
    onAddNode({
      id: `ghost:${preset.kind}:${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36).slice(-3)}`,
      name,
      kind: preset.kind,
      layer: preset.layer,
      description: `Proposed ${preset.kind} staged in Architect 3D`,
      pos: { x: Math.cos(angle) * 210, y: preset.layer === "code" ? -20 : preset.layer === "messaging" ? 95 : 55, z: Math.sin(angle) * 210 },
    });
    setCustomName("");
  };

  return (
    <>
      {/* Top-right Eigenvalue Convergence HUD */}
      <aside
        style={{
          position: "absolute",
          right: 16,
          top: 16,
          width: 296,
          maxHeight: "calc(100% - 110px)",
          overflowY: "auto",
          padding: 14,
          borderRadius: 14,
          background: "rgba(9, 14, 28, 0.86)",
          color: "#e2e8f0",
          border: `1px solid ${convergence.converged && totalTargets > 0 ? "rgba(52, 211, 153, 0.55)" : "rgba(56, 189, 248, 0.35)"}`,
          backdropFilter: "blur(12px)",
          fontSize: 12,
          zIndex: 10,
          boxShadow: "0 12px 32px rgba(0, 0, 0, 0.35)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <span style={{ fontWeight: 700, letterSpacing: "0.03em", color: "#7dd3fc" }}>ARCHITECT HUD</span>
          <span
            style={{
              fontWeight: 700,
              fontSize: 12,
              color: convergence.converged && totalTargets > 0 ? "#34d399" : "#38bdf8",
            }}
          >
            {totalTargets === 0 && plan.invariants.length === 0 ? "Ready" : `${convergence.score}% converged`}
          </span>
        </div>

        {/* Eigenvalue progress bar */}
        <div style={{ height: 5, borderRadius: 99, background: "rgba(148, 163, 184, 0.2)", overflow: "hidden", marginBottom: 10 }}>
          <div
            style={{
              height: "100%",
              width: `${totalTargets === 0 && plan.invariants.length === 0 ? 0 : convergence.score}%`,
              background: convergence.converged ? "#34d399" : "#38bdf8",
              transition: "width 240ms ease",
            }}
          />
        </div>

        {tool !== "select" && (
          <div style={{ padding: "6px 8px", borderRadius: 8, background: "rgba(56, 189, 248, 0.14)", color: "#bae6fd", marginBottom: 10 }}>
            {tool === "wire" && (wireFromName ? `Click target node to wire from "${wireFromName}"` : "Click source node in 3D to start wiring")}
            {tool === "invariant" && (wireFromName ? `Click required guard node for "${wireFromName}"` : "Click source node to pin a must_traverse invariant")}
            {tool === "remove" && "Click any node in 3D to toggle removal"}
          </div>
        )}

        {/* Staged items */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
          {plan.addNodes.map((n) => {
            const ok = convergence.satisfied.some((s) => s.id === n.id);
            return (
              <div key={n.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <span style={{ color: ok ? "#34d399" : "#7dd3fc" }}>
                  {ok ? "✓" : "○"} +{n.kind}: <b>{n.name}</b>
                </span>
                <button onClick={() => onRemoveItem("addNode", n.id)} style={{ background: "none", border: 0, color: "#94a3b8", cursor: "pointer" }} title="Remove">
                  ×
                </button>
              </div>
            );
          })}
          {plan.addEdges.map((e) => {
            const ok = convergence.satisfied.some((s) => s.id === e.id);
            return (
              <div key={e.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <span style={{ color: ok ? "#34d399" : "#bae6fd" }}>
                  {ok ? "✓" : "○"} wire {e.label ?? e.kind}
                </span>
                <button onClick={() => onRemoveItem("addEdge", e.id)} style={{ background: "none", border: 0, color: "#94a3b8", cursor: "pointer" }} title="Remove">
                  ×
                </button>
              </div>
            );
          })}
          {plan.removeNodes.map((id) => (
            <div key={id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, color: "#fca5a5" }}>
              <span>− remove {id.split("#").pop() ?? id}</span>
              <button onClick={() => onRemoveItem("removeNode", id)} style={{ background: "none", border: 0, color: "#94a3b8", cursor: "pointer" }} title="Undo">
                ×
              </button>
            </div>
          ))}
          {plan.invariants.map((inv) => {
            const bad = convergence.violations.some((v) => v.invariantId === inv.id);
            return (
              <div key={inv.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, color: bad ? "#f87171" : "#34d399" }}>
                <span>
                  {bad ? "✖" : "✓"} {inv.name}
                </span>
                <button onClick={() => onRemoveItem("invariant", inv.id)} style={{ background: "none", border: 0, color: "#94a3b8", cursor: "pointer" }} title="Remove">
                  ×
                </button>
              </div>
            );
          })}
          {totalTargets === 0 && plan.invariants.length === 0 && (
            <div style={{ opacity: 0.65, lineHeight: 1.45 }}>
              Drop a ghost component below, wire connections, or pin an invariant. Then send the target plan to your coding agent via MCP.
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          <button
            onClick={onSync}
            style={{
              flex: 1,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: "7px 10px",
              borderRadius: 8,
              border: 0,
              background: "#0284c7",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
            title="Publish target plan to breadth MCP (breadth_target_plan) and copy brief"
          >
            <Send size={13} /> Send to Agent
          </button>
          <button
            onClick={onCopyBrief}
            style={{ padding: "7px 9px", borderRadius: 8, border: "1px solid rgba(148,163,184,0.3)", background: "transparent", color: "#e2e8f0", cursor: "pointer" }}
            title="Copy agent brief to clipboard"
          >
            <Copy size={13} />
          </button>
          <button
            onClick={onReset}
            style={{ padding: "7px 9px", borderRadius: 8, border: "1px solid rgba(148,163,184,0.3)", background: "transparent", color: "#f87171", cursor: "pointer" }}
            title="Clear staged plan"
          >
            <Trash2 size={13} />
          </button>
        </div>
        {syncStatus && (
          <div style={{ marginTop: 8, fontSize: 11, color: "#34d399", display: "flex", alignItems: "center", gap: 5 }}>
            <CheckCircle2 size={12} /> {syncStatus}
          </div>
        )}
      </aside>

      {/* Bottom Pick & Drop Palette + Spatial Tool Bar */}
      <div
        style={{
          position: "absolute",
          left: "50%",
          bottom: 18,
          transform: "translateX(-50%)",
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 12px",
          borderRadius: 14,
          background: "rgba(9, 14, 28, 0.88)",
          color: "#e2e8f0",
          border: "1px solid rgba(56, 189, 248, 0.32)",
          backdropFilter: "blur(12px)",
          zIndex: 10,
          boxShadow: "0 10px 28px rgba(0, 0, 0, 0.35)",
          flexWrap: "wrap",
          maxWidth: "calc(100% - 32px)",
        }}
      >
        <input
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
          placeholder="Component name…"
          style={{
            width: 126,
            padding: "5px 8px",
            borderRadius: 7,
            border: "1px solid rgba(148, 163, 184, 0.3)",
            background: "rgba(15, 23, 42, 0.8)",
            color: "#f8fafc",
            fontSize: 12,
          }}
        />
        {PRESETS.map((p) => {
          const Icon = p.icon;
          return (
            <button
              key={p.label}
              onClick={() => spawn(p)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "5px 9px",
                borderRadius: 7,
                border: "1px solid rgba(56, 189, 248, 0.35)",
                background: "rgba(56, 189, 248, 0.12)",
                color: "#bae6fd",
                fontSize: 12,
                cursor: "pointer",
              }}
              title={`Drop ghost ${p.label} into 3D hologram`}
            >
              <Plus size={11} />
              <Icon size={12} />
              {p.label}
            </button>
          );
        })}
        <span style={{ width: 1, height: 20, background: "rgba(148, 163, 184, 0.25)" }} />
        <button
          onClick={() => onTool(tool === "wire" ? "select" : "wire")}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "5px 9px",
            borderRadius: 7,
            border: "1px solid rgba(148, 163, 184, 0.3)",
            background: tool === "wire" ? "#0284c7" : "transparent",
            color: "#fff",
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          <GitBranch size={12} /> Wire
        </button>
        <button
          onClick={() => onTool(tool === "invariant" ? "select" : "invariant")}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "5px 9px",
            borderRadius: 7,
            border: "1px solid rgba(148, 163, 184, 0.3)",
            background: tool === "invariant" ? "#059669" : "transparent",
            color: "#fff",
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          <ShieldCheck size={12} /> Invariant
        </button>
        <button
          onClick={() => onTool(tool === "remove" ? "select" : "remove")}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "5px 9px",
            borderRadius: 7,
            border: "1px solid rgba(148, 163, 184, 0.3)",
            background: tool === "remove" ? "#dc2626" : "transparent",
            color: "#fff",
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          <Trash2 size={12} /> Remove
        </button>
        <button
          onClick={onToggleRotate}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: "5px 8px",
            borderRadius: 7,
            border: "1px solid rgba(148, 163, 184, 0.3)",
            background: autoRotate ? "rgba(56, 189, 248, 0.25)" : "transparent",
            color: "#e2e8f0",
            fontSize: 12,
            cursor: "pointer",
          }}
          title="Toggle gentle 3D orbit"
        >
          <RotateCw size={12} />
        </button>
      </div>
    </>
  );
}
