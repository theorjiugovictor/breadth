import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TARGET_PLAN_FILE, type TargetPlan } from "@breadth/insights";
import { LiveSession } from "./live.js";
import { runMcp } from "./mcp.js";
import { serve } from "./serve.js";

const PY = "def refund(x):\n    return pay(x)\n\ndef pay(x):\n    return x\n";
const dirs: string[] = [];
const project = () => {
  const d = mkdtempSync(path.join(tmpdir(), "breadth-sketch-"));
  dirs.push(d);
  writeFileSync(path.join(d, "app.py"), PY);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function call(root: string, port: string, name: string, args: object): Promise<string> {
  const input = new PassThrough();
  const lines: any[] = [];
  const done = runMcp({ root, port, version: "t", input, output: { write: (c: string) => lines.push(JSON.parse(c)) } });
  input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) + "\n");
  input.end();
  await done;
  return lines[0].result.content[0].text;
}

describe("shared sketch", () => {
  it("is drawn by an agent into the project when breadth is not running", async () => {
    const dir = project();
    expect(await call(dir, "1", "breadth_target_plan", {})).toContain("There is no sketch yet");
    const out = await call(dir, "1", "breadth_sketch", { title: "Guard refunds", add: [{ name: "check_fraud", kind: "function" }], wire: [{ from: "refund", to: "check_fraud" }, { from: "nope", to: "pay" }] });
    expect(out).toContain('added function "check_fraud"');
    expect(out).toContain('"nope" is not in the code or on the sketch');
    expect(JSON.parse(readFileSync(path.join(dir, TARGET_PLAN_FILE), "utf8"))).toMatchObject({ title: "Guard refunds", status: "draft", rev: 1 });
    expect(await call(dir, "1", "breadth_target_plan", {})).toContain("DRAFT. Do not build this yet");
  });

  it("is shared live, refuses stale saves and drafts with the configured model", async () => {
    const dir = project();
    const live = new LiveSession({ target: dir, collectorOptions: {} });
    await live.start();
    const published = vi.spyOn(live, "publish");
    const llm = { name: "test:model", remote: false, complete: async () => '{"add":[{"name":"refund-events","kind":"queue"}],"wire":[{"from":"refund","to":"refund-events"}],"questions":["Partial refunds?"]}' };
    const port = 45000 + Math.floor(Math.random() * 9000);
    const url = (await serve({ live, port, host: "127.0.0.1", open: false, llm, uiDir: dir })).replace(/\/$/, "");
    const p = new URL(url).port;
    const post = (route: string, body: object, headers: object = { "x-breadth": "1" }) => fetch(url + route, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    try {
      expect(await call(dir, p, "breadth_sketch", { add: [{ name: "check_fraud", kind: "function" }] })).toContain("sees it in Architect mode now");
      expect(published).toHaveBeenCalledWith("plan", { plan: expect.objectContaining({ rev: 1 }) });
      const { plan } = (await (await fetch(url + "/api/plan")).json()) as { plan: TargetPlan };

      const approved = await post("/api/plan", { ...plan, status: "approved" });
      expect(((await approved.json()) as any).plan).toMatchObject({ status: "approved", rev: 2 });
      const stale = await post("/api/plan", { ...plan, title: "old copy" });
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as any).plan.rev).toBe(2);
      expect(await call(dir, p, "breadth_target_plan", {})).toContain("approved, ready to build");

      const drafted = (await (await post("/api/plan/draft", { request: "send an event on refund" })).json()) as any;
      expect(drafted.applied).toHaveLength(3);
      expect(drafted.plan).toMatchObject({ status: "draft", rev: 3 });
      expect(drafted.plan.addNodes.map((n: any) => n.name)).toEqual(["check_fraud", "refund-events"]);

      expect((await post("/api/plan", { ...plan, rev: 3, addNodes: "x" })).status).toBe(400);
      expect((await post("/api/plan", plan, {})).status).toBe(403);
      expect((await post("/api/plan/draft", { request: "x" }, {})).status).toBe(403);

      // An agent working on another project does not draw on this one's sketch.
      const other = project();
      expect(await call(other, p, "breadth_sketch", { add: [{ name: "elsewhere", kind: "queue" }] })).toContain("when `breadth watch` starts");
      expect(existsSync(path.join(other, TARGET_PLAN_FILE))).toBe(true);

      await fetch(url + "/api/plan", { method: "DELETE", headers: { "x-breadth": "1" } });
      expect(existsSync(path.join(dir, TARGET_PLAN_FILE))).toBe(false);
      expect(published).toHaveBeenLastCalledWith("plan", { plan: null });
    } finally {
      live.stop?.();
    }
  }, 30_000);
});
