import { describe, expect, it } from "vitest";
import path from "node:path";
import { runCollectors } from "@breadth/collectors";
import { SCHEMA_VERSION, type FlowGraph } from "@breadth/schema";
import { endpointTitle, findJourneys, systemMap } from "./index.js";

const shop = await runCollectors(path.resolve(__dirname, "../../examples/shop"), undefined, {});
const name = (g: FlowGraph, id: string) => g.nodes.find((n) => n.id === id)!.name;

describe("systemMap", () => {
  it("finds the services and what they share, wherever they sit in the folders", () => {
    const m = systemMap(shop);
    expect([...m.parts].map((id) => name(shop, id)).sort()).toEqual(["gateway", "notifier", "orders", "payments"]);
    expect([...m.resources].map((id) => name(shop, id)).sort()).toEqual(["api.sendgrid.com", "api.stripe.com", "order-cancelled", "order-created", "postgresql"]);
    expect(name(shop, m.partOf("code:fn:services/payments/app/fraud.py#risk_score")!)).toBe("payments");
    expect(m.partOf("nope")).toBeUndefined();
  });

  it("uses folders when there are no services, and nothing for a graph without code", () => {
    const dir = (id: string, parent?: string) => ({ id, name: id, kind: "module" as const, layer: "code" as const, parent });
    const fn = (id: string, parent: string, file = `${id}.py`) => ({ id, name: id, kind: "function" as const, layer: "code" as const, parent, source: { file } });
    const g: FlowGraph = { version: SCHEMA_VERSION, nodes: [dir("repo"), dir("app", "repo"), dir("web", "app"), dir("db", "app"), dir("t", "repo"), fn("a", "web"), fn("b", "db"), fn("c", "t", "tests/test_c.py"), { id: "x", name: "x", kind: "external_api", layer: "network" }], edges: [{ id: "e", from: { node: "c" }, to: { node: "x" }, kind: "call" }] };
    expect([...systemMap(g).parts].sort()).toEqual(["db", "web"]);
    // Only a test calls it.
    expect(systemMap(g).resources.size).toBe(0);
    expect(systemMap({ version: SCHEMA_VERSION, nodes: [], edges: [] }).parts.size).toBe(0);
  });
});

describe("services whose code was not read", () => {
  it("are still part of the system, with their gRPC methods", () => {
    const g: FlowGraph = {
      version: SCHEMA_VERSION,
      nodes: [
        { id: "a", name: "frontend", kind: "service", layer: "code" },
        { id: "b", name: "checkoutservice", kind: "service", layer: "code" },
        { id: "fa", name: "add", kind: "function", layer: "code", parent: "a" },
        { id: "fb", name: "go", kind: "function", layer: "code", parent: "b" },
        { id: "k8s:cart", name: "cartservice", kind: "service", layer: "infra" },
        { id: "k8s:redis", name: "redis-cart", kind: "service", layer: "infra" },
        { id: "k8s:alone", name: "alone", kind: "service", layer: "infra" },
        { id: "rpc", name: "gRPC CartService/AddItem", kind: "network_endpoint", layer: "network" },
        { id: "r", name: "POST /cart", kind: "network_endpoint", layer: "network", parent: "a" },
        { id: "h", name: "addToCartHandler", kind: "function", layer: "code", parent: "a" },
      ],
      edges: [["a", "k8s:cart", "network"], ["k8s:cart", "k8s:redis", "network"], ["fa", "rpc", "call"], ["r", "h", "call"], ["h", "fa", "call"]].map(([x, y, kind], i) => ({ id: `e${i}`, from: { node: x }, to: { node: y }, kind: kind as any })),
    };
    const m = systemMap(g);
    expect([...m.parts].sort()).toEqual(["a", "b", "k8s:cart", "k8s:redis"]);
    expect(m.partOf("rpc")).toBe("k8s:cart");
    const [j] = findJourneys(g);
    expect(j.title).toBe("Add to cart");
    expect(j.steps.map((s) => s.text)).toEqual(["A request arrives at frontend: POST /cart", "Frontend asks cartservice: add item"]);
  });
});

describe("findJourneys", () => {
  const journeys = findJourneys(shop);

  it("starts at what the outside calls, not at endpoints that the system calls itself", () => {
    expect(journeys.map((j) => [j.title, j.entry])).toEqual([["Checkout", "POST /checkout"], ["View order", "GET /orders/:id"]]);
  });

  it("tells a checkout from the request to the email", () => {
    expect(journeys[0].steps.map((s) => s.text)).toEqual([
      "A request arrives at gateway: POST /checkout",
      "Gateway runs a check: validate cart",
      "Gateway asks orders: create order",
      "Orders reads from postgresql",
      "Orders runs a check: validate items",
      "Orders asks payments: create charge",
      "Payments runs a check: risk score",
      "Payments calls api.stripe.com",
      "Orders saves to postgresql",
      "Orders announces order-created",
      "Notifier picks up order-created",
      "Notifier calls api.sendgrid.com",
    ]);
    expect(journeys[0].steps.slice(-2).every((s) => s.later)).toBe(true);
    const ids = new Set(shop.edges.map((e) => e.id));
    expect(journeys[0].steps.every((s) => s.edges.every((id) => ids.has(id)))).toBe(true);
  });

  it("ends on recursion and message loops", () => {
    const n = (id: string, kind: any, parent?: string) => ({ id, name: id, kind, layer: "code" as const, parent });
    const e = (from: string, to: string, kind: any = "call") => ({ id: `${from}>${to}`, from: { node: from }, to: { node: to }, kind });
    const g: FlowGraph = {
      version: SCHEMA_VERSION,
      nodes: [n("s1", "service"), n("s2", "service"), n("POST /go", "network_endpoint", "s1"), n("f", "function", "s1"), n("h", "function", "s1"), n("k", "function", "s2"), n("q", "queue")],
      edges: [e("POST /go", "f"), e("f", "h"), e("h", "f"), e("f", "q", "event"), e("q", "k", "event"), e("k", "q", "event")],
    };
    const [j] = findJourneys(g);
    expect(j.steps.map((s) => s.text)).toEqual(["A request arrives at s1: POST /go", "S1 announces q", "S2 picks up q", "S2 announces q"]);
  });

  it("starts at commands, jobs and agent tools, and at buttons that lead somewhere", () => {
    const fn = (id: string, parent: string, entries?: { kind: string; name: string }[]) => ({ id, name: id, kind: "function" as const, layer: "code" as const, parent, metadata: entries && { entries } });
    const n = (id: string, kind: any) => ({ id, name: id, kind, layer: "code" as const });
    const g: FlowGraph = {
      version: SCHEMA_VERSION,
      nodes: [
        n("cli", "service"), n("core", "service"), n("db", "datastore"),
        fn("cmdScan", "cli", [{ kind: "command", name: "scan" }]), fn("find", "cli", [{ kind: "tool", name: "find_nodes" }]), fn("tidy", "core", [{ kind: "job", name: "tidyUp" }]),
        fn("close", "cli", [{ kind: "action", name: "close" }]), fn("local", "cli"), fn("save", "cli", [{ kind: "action", name: "saveOrder" }]), fn("runAll", "core"), fn("isEmpty", "core"), fn("validateAll", "core"), fn("validatorFor", "core"),
      ],
      edges: [["cmdScan", "isEmpty"], ["cmdScan", "runAll"], ["runAll", "validateAll"], ["validateAll", "validatorFor"], ["find", "runAll"], ["tidy", "db"], ["close", "local"], ["save", "runAll"]].map(([a, b], i) => ({ id: `e${i}`, from: { node: a }, to: { node: b }, kind: b === "db" ? ("write" as const) : ("call" as const) })),
    };
    const js = findJourneys(g);
    expect(js.map((j) => [j.kind, j.title]).sort()).toEqual([["action", "Save order"], ["command", "Scan"], ["job", "Tidy up"], ["tool", "Find nodes"]]);
    // A check inside a check and a small question are not steps.
    expect(js.find((j) => j.kind === "command")!.steps.map((s) => s.text)).toEqual(['Someone runs "scan" in cli', "Cli uses core: run all", "Core runs a check: validate all"]);
    expect(js.find((j) => j.kind === "job")!.steps[0].text).toBe("Core runs on a schedule: tidy up");
  });

  it("names endpoints in plain words", () => {
    for (const [endpoint, title] of [["POST /api/v1/orders", "Create order"], ["GET /orders", "List orders"], ["GET /orders/{id}", "View order"], ["DELETE /users/:id", "Delete user"], ["PATCH /users/:id", "Update user"], ["POST /orders/:id/cancel", "Cancel order"], ["GET /cart", "View cart"], ["GET /", "Open the home page"], ["* /cart/checkout", "Checkout"], ["POST /categories", "Create category"]]) {
      expect(endpointTitle(endpoint)).toBe(title);
    }
  });
});
