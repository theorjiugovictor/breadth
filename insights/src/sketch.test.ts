import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type FlowGraph } from "@breadth/schema";
import { applySketch, applyTargetPlan, checkConvergence, emptyTargetPlan, mergePlans, parseSketchReply, renderAgentBrief, sketchPrompt, validateTargetPlan, type TargetPlan } from "./index.js";

const g = (extra: Partial<FlowGraph> = {}): FlowGraph => ({
  version: SCHEMA_VERSION,
  nodes: [
    { id: "svc:orders", name: "orders", kind: "service", layer: "code" },
    { id: "fn:save", name: "save", kind: "function", layer: "code", parent: "svc:orders" },
    { id: "svc:pay", name: "payments", kind: "service", layer: "code" },
    { id: "fn:refund", name: "refund", kind: "function", layer: "code", parent: "svc:pay" },
    { id: "store:pg", name: "postgresql", kind: "datastore", layer: "runtime" },
    { id: "a#dup", name: "dup", kind: "function", layer: "code" },
    { id: "b#dup", name: "dup", kind: "function", layer: "code" },
    ...(extra.nodes ?? []),
  ],
  edges: extra.edges ?? [],
});
const score = (plan: TargetPlan, graph: FlowGraph) => checkConvergence(graph, plan).score;

describe("applySketch", () => {
  it("draws components, wires and rules by name, and infers what a wire means", () => {
    const r = applySketch(emptyTargetPlan(), g(), {
      title: "Refunds",
      intent: "Refund orders",
      add: [{ name: "refund-events", kind: "queue" }, { name: "check_fraud", kind: "function", inside: "svc:pay" }],
      wire: [{ from: "refund", to: "refund-events" }, { from: "refund", to: "postgresql" }, { from: "refund", to: "check_fraud" }],
      rules: [{ rule: { type: "must_be_guarded", target: "refund", by: "check_fraud" } }],
      questions: ["What if Stripe fails?"],
    }, "agent");
    expect(r.problems).toEqual([]);
    expect(r.plan.addEdges.map((e) => e.kind)).toEqual(["event", "data", "call"]);
    expect(r.plan.addNodes[1]).toMatchObject({ parent: "svc:pay", by: "agent", layer: "code" });
    expect(r.plan.invariants[0].name).toBe("must be guarded: target refund, by check_fraud");
    expect(validateTargetPlan(JSON.parse(JSON.stringify(r.plan)))).toEqual([]);
    // Sending the same thing again changes nothing.
    const again = applySketch(r.plan, g(), { add: [{ name: "refund-events", kind: "queue" }], wire: [{ from: "refund", to: "postgresql" }], questions: ["what if stripe fails?"] }, "agent");
    expect(again.applied).toEqual([]);
  });

  it("reports what it cannot resolve instead of guessing", () => {
    const r = applySketch(emptyTargetPlan(), g(), { wire: [{ from: "dup", to: "refund" }, { from: "nope", to: "refund" }], add: [{ name: "x", kind: "spaceship" }, { name: "orders", kind: "service" }], rules: [{ rule: { type: "nonsense", from: "refund" } }], drop: ["ghost"] }, "agent");
    expect(r.applied).toEqual([]);
    const all = r.problems.join("\n");
    for (const t of ["matches 2 nodes", '"nope" is not in the code', "kind must be one of", "already exists", "rule.type must be", '"ghost" is not on the sketch']) expect(all).toContain(t);
    for (const junk of [null, "x", [], { add: "x", wire: [null], rules: [1], remove: [{}] }]) expect(applySketch(emptyTargetPlan(), g(), junk, "agent").applied).toEqual([]);
  });

  it("keeps the person's words and takes connected items along when dropping one", () => {
    let p = applySketch(emptyTargetPlan(), g(), { intent: "mine", add: [{ name: "q", kind: "queue" }], wire: [{ from: "refund", to: "q" }], rules: [{ rule: { type: "must_traverse", from: "refund", through: "q" } }] }, "human").plan;
    expect(applySketch(p, g(), { intent: "theirs" }, "agent").plan.intent).toBe("mine");
    p = applySketch(p, g(), { drop: ["q"] }, "agent").plan;
    expect([p.addNodes, p.addEdges, p.invariants].map((x) => x.length)).toEqual([0, 0, 0]);
  });

  it("an agent's edit reopens an approved sketch, and drafts tell agents not to build", () => {
    const approved = { ...applySketch(emptyTargetPlan(), g(), { add: [{ name: "q", kind: "queue" }] }, "human").plan, status: "approved" as const };
    expect(renderAgentBrief(approved)).toContain("approved, ready to build");
    const r = applySketch(approved, g(), { remove: ["save"] }, "agent");
    expect(r.plan.status).toBe("draft");
    expect(renderAgentBrief(r.plan)).toContain("DRAFT. Do not build this yet");
  });
});

describe("plan completion", () => {
  const sketch = (e: object) => applySketch(emptyTargetPlan(), g(), e, "human").plan;

  it("counts data wires however the graph stores them", () => {
    const p = sketch({ wire: [{ from: "save", to: "postgresql" }] });
    expect(score(p, g())).toBe(0);
    expect(score(p, g({ edges: [{ id: "w", from: { node: "fn:save" }, to: { node: "store:pg" }, kind: "write" }] }))).toBe(100);
    expect(score(p, g({ edges: [{ id: "r", from: { node: "store:pg" }, to: { node: "fn:save" }, kind: "read" }] }))).toBe(100);
    // Plans saved before wires had a kind stored "call".
    const old = { ...p, addEdges: p.addEdges.map((e) => ({ ...e, kind: "call" as const })) };
    expect(score(old, g({ edges: [{ id: "w", from: { node: "fn:save" }, to: { node: "store:pg" }, kind: "write" }] }))).toBe(100);
  });

  it("counts a wire between services when functions inside them connect, in that direction", () => {
    const p = sketch({ wire: [{ from: "orders", to: "payments" }] });
    expect(score(p, g({ edges: [{ id: "c", from: { node: "fn:save" }, to: { node: "fn:refund" }, kind: "call" }] }))).toBe(100);
    expect(score(p, g({ edges: [{ id: "c", from: { node: "fn:refund" }, to: { node: "fn:save" }, kind: "call" }] }))).toBe(0);
  });

  it("recognises a component under its real name, but not a similar one", () => {
    const p = sketch({ add: [{ name: "redis-cache", kind: "datastore" }, { name: "verify_guard", kind: "function" }, { name: "orders-worker", kind: "service" }] });
    expect(score(p, g())).toBe(0);
    expect(score(p, g({ nodes: [{ id: "store:redis", name: "redis", kind: "datastore", layer: "runtime" }, { id: "vg", name: "verifyGuard", kind: "function", layer: "code" }] }))).toBe(66);
  });

  it("does not pass a rule on a component that is not built yet", () => {
    const p = sketch({ add: [{ name: "check_fraud", kind: "function" }], rules: [{ rule: { type: "must_not_call", from: "check_fraud", target: "save" } }] });
    const before = checkConvergence(g(), p);
    expect(before.unchecked).toHaveLength(1);
    expect(before.converged).toBe(false);
    const after = checkConvergence(g({ nodes: [{ id: "cf", name: "check_fraud", kind: "function", layer: "code" }] }), p);
    expect(after).toMatchObject({ converged: true, unchecked: [] });
  });

  it("shows proposed components at the level on screen", () => {
    const p = sketch({ add: [{ name: "q", kind: "queue" }] });
    expect(applyTargetPlan(g(), p, "svc:pay").nodes.find((n) => n.name === "q")?.parent).toBe("svc:pay");
    expect(applyTargetPlan(g(), p, "").nodes.find((n) => n.name === "q")?.parent).toBeUndefined();
    // Once built, the real queue is shown instead of the proposal.
    const done = g({ nodes: [{ id: "queue:q", name: "q", kind: "queue", layer: "messaging" }] });
    expect(applyTargetPlan(done, p).nodes.filter((n) => n.name === "q").map((n) => n.id)).toEqual(["queue:q"]);
  });
});

describe("mergePlans", () => {
  it("keeps both sides' additions, honours removals and never merges into an approval", () => {
    const base = applySketch(emptyTargetPlan(), g(), { add: [{ name: "a", kind: "queue" }, { name: "b", kind: "queue" }] }, "human").plan;
    const local = applySketch(applySketch(base, g(), { drop: ["a"] }, "human").plan, g(), { add: [{ name: "mine", kind: "queue" }], intent: "mine" }, "human").plan;
    const remote = applySketch(base, g(), { add: [{ name: "theirs", kind: "queue" }], questions: ["ok?"] }, "agent").plan;
    const m = mergePlans(base, { ...local, status: "approved" }, remote);
    expect(m.addNodes.map((n) => n.name).sort()).toEqual(["b", "mine", "theirs"]);
    expect(m).toMatchObject({ intent: "mine", status: "draft" });
    expect(m.questions).toHaveLength(1);
  });
});

describe("drafting with a model", () => {
  it("shows the model real ids and reads its reply", () => {
    const p = sketchPrompt(g(), emptyTargetPlan(), "add refunds");
    expect(p).toContain("service payments [svc:pay]");
    expect(p).toContain("add refunds");
    expect(parseSketchReply('Here:\n```json\n{"add": []}\n```')).toEqual({ add: [] });
    expect(parseSketchReply("no")).toBeUndefined();
  });
  it("rejects malformed plans", () => {
    expect(validateTargetPlan({ schema: "x" })).toHaveLength(1);
    expect(validateTargetPlan({ ...emptyTargetPlan(), addNodes: [{ id: 1 }] })).toEqual(["addNodes is missing or malformed"]);
    expect(validateTargetPlan({ ...emptyTargetPlan(), status: "built" })).toHaveLength(1);
  });
});
