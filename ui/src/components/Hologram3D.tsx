import { useEffect, useMemo, useRef, useState } from "react";
import type { FlowNode } from "@breadth/schema";
import type { View, ViewEdge, ViewNode } from "../graph/view";

export type ArchitectTool = "select" | "wire" | "invariant" | "guard" | "remove";

interface Props {
  view: View;
  selected?: string;
  theme: "light" | "dark";
  tool: ArchitectTool;
  wireFrom?: string;
  autoRotate: boolean;
  onSelect: (id: string) => void;
  onDrill: (id: string) => void;
  onNodeAction: (id: string) => void;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Projected {
  node: FlowNode;
  x: number;
  y: number;
  depth: number;
  scale: number;
  radius: number;
}

const LAYER_Y: Record<string, number> = {
  org: -190,
  delivery: -140,
  network: -95,
  code: -15,
  runtime: 55,
  messaging: 105,
  infra: 155,
  resilience: -155,
};

const KIND_COLOR: Record<string, string> = {
  service: "#38bdf8",
  function: "#818cf8",
  module: "#94a3b8",
  datastore: "#34d399",
  queue: "#c084fc",
  external_api: "#fb923c",
  network_endpoint: "#22d3ee",
  infra_resource: "#f59e0b",
  pipeline: "#f472b6",
  system: "#60a5fa",
  team: "#a78bfa",
  org: "#e879f9",
  artifact: "#fbbf24",
};

const EDGE_COLOR: Record<string, string> = {
  call: "#60a5fa",
  data: "#38bdf8",
  network: "#2dd4bf",
  event: "#c084fc",
  read: "#34d399",
  write: "#fb923c",
  deploy: "#f472b6",
  depends_on: "#94a3b8",
};

/** Deterministic 3D orbital layout grouped by architectural layer. */
function computeLayout3D(viewNodes: ViewNode[]): Map<string, Vec3> {
  const byLayer = new Map<string, FlowNode[]>();
  for (const vn of viewNodes) {
    const n = vn.node;
    const arr = byLayer.get(n.layer) ?? [];
    arr.push(n);
    byLayer.set(n.layer, arr);
  }
  const pos = new Map<string, Vec3>();
  for (const [layer, list] of byLayer) {
    const baseY = LAYER_Y[layer] ?? 0;
    const count = list.length;
    list.forEach((n, idx) => {
      const saved = n.metadata?.pos3d as Vec3 | undefined;
      if (saved && typeof saved.x === "number" && typeof saved.y === "number" && typeof saved.z === "number") {
        pos.set(n.id, saved);
        return;
      }
      const proposed = n.metadata?.proposed === "added";
      const ring = proposed ? 1.35 : count > 10 ? (idx % 2 === 0 ? 1 : 0.58) : 1;
      const radius = Math.max(95, Math.min(260, 75 + count * 11)) * ring;
      const angle = (idx / Math.max(1, count)) * Math.PI * 2 + (layer.charCodeAt(0) % 7) * 0.4;
      const jitterY = ((idx % 3) - 1) * 14;
      pos.set(n.id, {
        x: Math.cos(angle) * radius,
        y: baseY + jitterY,
        z: Math.sin(angle) * radius,
      });
    });
  }
  return pos;
}

/**
 * Interactive 3D Spatial Hologram ("Tony Stark's Parlour") rendered on HTML5 Canvas.
 * Zero external 3D dependencies; full orbit/zoom/pan, animated energy pulses, and live ghost nodes.
 */
export function Hologram3D({ view, selected, theme, tool, wireFrom, autoRotate, onSelect, onDrill, onNodeAction }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef({ yaw: 0.45, pitch: 0.34, zoom: 1.05, panX: 0, panY: 0 });
  const dragRef = useRef<{ mode: "orbit" | "pan"; x: number; y: number; moved: boolean } | null>(null);
  const projectedRef = useRef<Projected[]>([]);
  const [hovered, setHovered] = useState<string>();

  const positions = useMemo(() => computeLayout3D(view.nodes), [view.nodes]);
  const nodeById = useMemo(() => new Map(view.nodes.map((vn) => [vn.id, vn.node])), [view.nodes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let t = 0;

    const project = (p: Vec3, w: number, h: number) => {
      const { yaw, pitch, zoom, panX, panY } = camRef.current;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);

      // Rotate Y (yaw), then X (pitch)
      const x1 = p.x * cy - p.z * sy;
      const z1 = p.x * sy + p.z * cy;
      const y2 = p.y * cp - z1 * sp;
      const z2 = p.y * sp + z1 * cp;

      const fov = 720 * zoom;
      const depth = z2 + 620;
      const scale = fov / Math.max(120, depth);
      return { x: w / 2 + panX + x1 * scale, y: h / 2 + panY + y2 * scale, depth, scale };
    };

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (autoRotate && !dragRef.current) camRef.current.yaw += 0.0022;
      t += 0.014;

      // Holographic space backdrop
      const bg = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, Math.max(w, h) * 0.72);
      if (theme === "dark") {
        bg.addColorStop(0, "#0b1528");
        bg.addColorStop(0.55, "#060b16");
        bg.addColorStop(1, "#03060d");
      } else {
        bg.addColorStop(0, "#f0f7ff");
        bg.addColorStop(0.6, "#e2ecf8");
        bg.addColorStop(1, "#d5e3f4");
      }
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Draw holographic concentric reference rings at y = 0
      for (const r of [110, 200, 290]) {
        ctx.beginPath();
        for (let i = 0; i <= 64; i++) {
          const a = (i / 64) * Math.PI * 2;
          const pt = project({ x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r }, w, h);
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.strokeStyle = theme === "dark" ? "rgba(56, 189, 248, 0.11)" : "rgba(14, 116, 144, 0.14)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Project all nodes
      const projMap = new Map<string, Projected>();
      const list: Projected[] = [];
      for (const vn of view.nodes) {
        const node = vn.node;
        const p3 = positions.get(node.id);
        if (!p3) continue;
        const bob = node.metadata?.proposed === "added" ? Math.sin(t * 2.5 + p3.x) * 5 : 0;
        const p2 = project({ x: p3.x, y: p3.y + bob, z: p3.z }, w, h);
        const baseR = node.kind === "service" || node.kind === "system" ? 15 : node.kind === "datastore" || node.kind === "queue" ? 13 : 10;
        const item: Projected = { node, ...p2, radius: Math.max(5, baseR * p2.scale) };
        projMap.set(node.id, item);
        list.push(item);
      }

      // Draw edges + glowing energy pulses
      for (const e of view.edges as ViewEdge[]) {
        const a = projMap.get(e.source);
        const b = projMap.get(e.target);
        if (!a || !b) continue;
        const proposedAdd = e.edgeIds.some((id) => id.startsWith("ghost:")) || a.node.metadata?.proposed === "added" || b.node.metadata?.proposed === "added";
        const proposedRem = a.node.metadata?.proposed === "removed" || b.node.metadata?.proposed === "removed";
        const active = hovered === e.source || hovered === e.target || selected === e.source || selected === e.target;
        const color = proposedAdd ? "#38bdf8" : proposedRem ? "#f87171" : EDGE_COLOR[e.kind] ?? "#60a5fa";

        ctx.save();
        ctx.beginPath();
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2 - 18 * ((a.scale + b.scale) / 2);
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(mx, my, b.x, b.y);
        if (proposedAdd || proposedRem) ctx.setLineDash([6, 5]);
        ctx.strokeStyle = color;
        ctx.globalAlpha = proposedAdd || active ? 0.92 : proposedRem ? 0.55 : theme === "dark" ? 0.34 : 0.42;
        ctx.lineWidth = proposedAdd || active ? 2.2 : 1.25;
        ctx.stroke();

        // Flowing energy pulse along the quadratic curve
        if (!proposedRem) {
          const u = (t * (proposedAdd ? 0.55 : 0.35) + (e.id.charCodeAt(0) % 13) * 0.08) % 1;
          const inv = 1 - u;
          const px = inv * inv * a.x + 2 * inv * u * mx + u * u * b.x;
          const py = inv * inv * a.y + 2 * inv * u * my + u * u * b.y;
          ctx.beginPath();
          ctx.arc(px, py, active || proposedAdd ? 3.2 : 2.1, 0, Math.PI * 2);
          ctx.fillStyle = proposedAdd ? "#7dd3fc" : color;
          ctx.globalAlpha = 0.95;
          ctx.fill();
        }
        ctx.restore();
      }

      // Painter's algorithm: farthest nodes first
      list.sort((a, b) => b.depth - a.depth);
      projectedRef.current = list;

      for (const item of list) {
        const { node, x, y, radius, scale } = item;
        const proposedAdd = node.metadata?.proposed === "added";
        const proposedRem = node.metadata?.proposed === "removed";
        const isSel = selected === node.id;
        const isHov = hovered === node.id;
        const isWireSrc = wireFrom === node.id;
        const baseColor = proposedAdd ? "#38bdf8" : proposedRem ? "#f87171" : KIND_COLOR[node.kind] ?? "#60a5fa";

        // Outer holographic glow
        const glow = ctx.createRadialGradient(x, y, radius * 0.2, x, y, radius * (isSel || isHov || proposedAdd ? 2.8 : 1.9));
        glow.addColorStop(0, baseColor);
        glow.addColorStop(1, "rgba(0,0,0,0)");
        ctx.save();
        ctx.globalAlpha = isSel || isHov || proposedAdd ? 0.55 : 0.24;
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, y, radius * 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Core orb
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = proposedAdd ? "rgba(56, 189, 248, 0.28)" : baseColor;
        ctx.globalAlpha = proposedRem ? 0.45 : 0.92;
        ctx.fill();
        ctx.lineWidth = isSel || isWireSrc ? 2.5 : proposedAdd ? 1.8 : 1;
        if (proposedAdd || proposedRem) ctx.setLineDash([4, 3]);
        ctx.strokeStyle = isWireSrc ? "#fde047" : isSel || isHov ? "#ffffff" : baseColor;
        ctx.stroke();
        ctx.restore();

        // Crisp label when large enough or highlighted
        if (scale > 0.62 || isSel || isHov || proposedAdd) {
          ctx.save();
          ctx.font = `${isSel || isHov ? "600 " : "500 "}${Math.max(10, Math.min(13, Math.round(11 * scale)))}px system-ui, -apple-system, sans-serif`;
          ctx.textAlign = "center";
          ctx.fillStyle = theme === "dark" ? (proposedAdd ? "#7dd3fc" : "#e2e8f0") : "#0f172a";
          ctx.fillText(node.name.slice(0, 26), x, y + radius + 13);
          ctx.restore();
        }
      }

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [view, positions, selected, hovered, theme, wireFrom, autoRotate]);

  const hitTest = (clientX: number, clientY: number): Projected | undefined => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    // Search front-to-back
    const list = projectedRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      const dx = x - p.x;
      const dy = y - p.y;
      if (dx * dx + dy * dy <= (p.radius + 7) * (p.radius + 7)) return p;
    }
    return undefined;
  };

  const hoveredNode = hovered ? nodeById.get(hovered) : undefined;

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: tool === "select" ? "grab" : "crosshair" }}
        onPointerDown={(e) => {
          dragRef.current = { mode: e.shiftKey || e.button === 2 ? "pan" : "orbit", x: e.clientX, y: e.clientY, moved: false };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (d) {
            const dx = e.clientX - d.x;
            const dy = e.clientY - d.y;
            if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
            d.x = e.clientX;
            d.y = e.clientY;
            if (d.mode === "orbit") {
              camRef.current.yaw += dx * 0.007;
              camRef.current.pitch = Math.max(-1.25, Math.min(1.25, camRef.current.pitch + dy * 0.007));
            } else {
              camRef.current.panX += dx;
              camRef.current.panY += dy;
            }
            return;
          }
          const hit = hitTest(e.clientX, e.clientY);
          setHovered(hit?.node.id);
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          dragRef.current = null;
          if (!d?.moved) {
            const hit = hitTest(e.clientX, e.clientY);
            if (hit) {
              if (tool === "select") onSelect(hit.node.id);
              else onNodeAction(hit.node.id);
            }
          }
        }}
        onDoubleClick={(e) => {
          const hit = hitTest(e.clientX, e.clientY);
          if (hit && tool === "select") onDrill(hit.node.id);
        }}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY > 0 ? 0.92 : 1.08;
          camRef.current.zoom = Math.max(0.35, Math.min(2.6, camRef.current.zoom * factor));
        }}
        onContextMenu={(e) => e.preventDefault()}
      />
      {hoveredNode && (
        <div
          style={{
            position: "absolute",
            left: 16,
            top: 16,
            padding: "8px 12px",
            borderRadius: 10,
            background: theme === "dark" ? "rgba(15, 23, 42, 0.88)" : "rgba(255, 255, 255, 0.92)",
            border: "1px solid rgba(56, 189, 248, 0.35)",
            fontSize: 12,
            pointerEvents: "none",
            backdropFilter: "blur(8px)",
          }}
        >
          <div style={{ fontWeight: 600 }}>
            {hoveredNode.name}{" "}
            <span style={{ opacity: 0.65, fontWeight: 400 }}>
              ({hoveredNode.kind} · {hoveredNode.layer})
            </span>
          </div>
          {hoveredNode.source?.file && <div style={{ opacity: 0.7, fontSize: 11 }}>{hoveredNode.source.file}</div>}
          {hoveredNode.metadata?.proposed === "added" && <div style={{ color: "#38bdf8", fontSize: 11 }}>Proposed ghost component</div>}
          {hoveredNode.metadata?.proposed === "removed" && <div style={{ color: "#f87171", fontSize: 11 }}>Marked for removal</div>}
        </div>
      )}
    </div>
  );
}
