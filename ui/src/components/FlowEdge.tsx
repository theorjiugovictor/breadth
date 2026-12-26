import { memo } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from "@xyflow/react";
import { EDGE_STYLE, edgeColor, relationColor } from "../graph/visual";
import type { ViewEdge } from "../graph/view";

export interface EdgeData extends Record<string, unknown> {
  e: ViewEdge;
  traversed: boolean;
  /** Labels show for the line or card under the pointer, the selection and what is playing. */
  showLabel: boolean;
  /** Diff mode: the change added or removed this connection. */
  diff?: "added" | "removed";
  /** Points to pass on the way, around the cards in between. */
  route?: { x: number; y: number }[];
}

function labelText(e: ViewEdge): string | undefined {
  const parts: string[] = [];
  if (e.relation) return e.relation.replace(/_/g, " ") + (e.count > 1 ? ` ×${e.count}` : "");
  if (e.loop) parts.push("↻");
  // Plain code calls only show how often; protocol edges (http, sql, kafka...) show what.
  const meaningful = e.protocols.length > 0 || e.kind !== "call";
  if (meaningful && e.label) parts.push(e.label);
  else if (meaningful && e.protocols.length) parts.push(e.protocols.join(", "));
  // Several things on one line: name them when no label says it better.
  if (!parts.length || (!e.label && (e.kinds?.length ?? 0) > 1)) parts.push((e.kinds ?? [e.kind]).slice(0, 3).map((k) => EDGE_STYLE[k].label.toLowerCase()).join(", "));
  if (e.count > 1) parts.push(`×${e.count}`);
  const text = parts.join(" ");
  return text.length > 58 ? `${text.slice(0, 56)}…` : text;
}

export const FlowEdge = memo(function FlowEdge(props: EdgeProps) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, markerStart } = props;
  const d = data as EdgeData;
  const e = d.e;
  const style = EDGE_STYLE[e.kind];
  let path: string;
  let lx: number;
  let ly: number;
  if (e.source === e.target) {
    // Recursion: a loop arcing over the card from its output back to its input.
    const lift = 70;
    path = `M ${sourceX} ${sourceY} C ${sourceX + 70} ${sourceY - lift - 30}, ${targetX - 70} ${targetY - lift - 30}, ${targetX} ${targetY}`;
    lx = (sourceX + targetX) / 2;
    ly = Math.min(sourceY, targetY) - lift - 8;
  } else if (targetX < sourceX + 30) {
    // Back edge (target is left of the source): swing below both ends instead of cutting across.
    const low = Math.max(sourceY, targetY) + 60 + Math.min(120, Math.abs(sourceY - targetY) * 0.25);
    const mx = (sourceX + targetX) / 2;
    path = `M ${sourceX} ${sourceY} C ${sourceX + 90} ${sourceY}, ${sourceX + 90} ${low}, ${mx} ${low} S ${targetX - 90} ${targetY}, ${targetX} ${targetY}`;
    lx = mx;
    ly = low;
  } else if (d.route?.length) {
    const pts = [{ x: sourceX, y: sourceY }, ...d.route, { x: targetX, y: targetY }];
    path = `M ${sourceX} ${sourceY}`;
    for (let i = 1; i < pts.length; i++) {
      const half = (pts[i].x - pts[i - 1].x) / 2;
      path += ` C ${pts[i - 1].x + half} ${pts[i - 1].y}, ${pts[i].x - half} ${pts[i].y}, ${pts[i].x} ${pts[i].y}`;
    }
    const mid = Math.floor(pts.length / 2);
    lx = (pts[mid - 1].x + pts[mid].x) / 2;
    ly = (pts[mid - 1].y + pts[mid].y) / 2;
  } else {
    [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.35 });
  }
  const text = d.showLabel ? labelText(e) : undefined;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        markerStart={markerStart}
        style={{
          stroke: d.diff === "added" ? "var(--ok)" : d.diff === "removed" ? "var(--err)" : e.relation ? relationColor(e.relation) : edgeColor(e.kind),
          strokeWidth: (e.relation ? 2.2 : style.width) + Math.min(2, Math.log10(Math.max(1, e.count))) + (d.diff ? 1 : 0),
          strokeDasharray: d.diff === "removed" ? "6 5" : e.relation ? undefined : style.dash,
          opacity: d.diff === "removed" ? 0.8 : e.conditional ? 0.75 : 1,
        }}
        interactionWidth={14}
      />
      {text && (
        <EdgeLabelRenderer>
          <div
            className={`edge-label nodrag nopan${d.traversed ? " traversed" : ""}`}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            title={`${(e.kinds ?? [e.kind]).map((k) => EDGE_STYLE[k].label).join(", ")}${e.protocols.length ? ` (${e.protocols.join(", ")})` : ""}: ${e.count} ${e.count === 1 ? "occurrence" : "occurrences"}${e.folded > 1 ? `, ${e.folded} edges folded` : ""}${e.conditional ? ", conditional" : ""}${e.loop ? ", in a loop" : ""}`}
          >
            {text}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
