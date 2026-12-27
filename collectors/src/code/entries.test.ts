import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { codeCollector } from "./index.js";

/** "kind name > function" for every starting point found, sorted. */
async function starts(files: Record<string, string>): Promise<string[]> {
  const dir = mkdtempSync(path.join(tmpdir(), "breadth-entry-"));
  try {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), text);
    }
    const g = await codeCollector.collect(dir, {});
    return g.nodes.flatMap((n) => ((n.metadata?.entries as { kind: string; name: string }[]) ?? []).map((e) => `${e.kind} ${e.name} > ${n.name}`)).sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("starting points", () => {
  it("TypeScript: switch, commander, yargs, cron, agent tools and buttons", async () => {
    expect(
      await starts({
        "main.ts": `
function cmdScan() {} function cmdServe() {} function usage() {} function sync() {} function find() {}
export function main(argv: string[]) {
  const cmd = argv[0];
  switch (cmd) {
    case "scan": return cmdScan();
    case "s":
    case "serve": cmdServe(); break;
    case "--help": usage();
  }
  switch (event.type) { case "added": usage(); break; case "gone": usage(); }
}
program.command("build <dir>").description("x").option("-w").action(async () => { sync(); });
program.command("clean").action(sync);
yargs.command("lint [dir]", "lints", (y) => y, (argv) => { sync(); });
cron.schedule("0 * * * *", sync);
new CronJob("0 0 * * *", cmdScan);
server.registerTool("search", { description: "d" }, async () => { find(); });
export const TOOLS = [{ name: "lookup", inputSchema: {}, async run() { find(); } }, { name: "not a tool", run() {} }];
`,
        "form.tsx": `
export function Form() {
  const save = () => fetch("/x"); const typed = () => {}; const drop = (id: number) => {};
  return <form onSubmit={save}><input onChange={typed} /><button onClick={() => drop(1)} /><button onClick={() => { drop(2); save(); }} /></form>;
}
`,
      }),
    ).toEqual([
      "action drop > drop", "action save > save", "command build > build", "command clean > sync", "command lint > lint", "command scan > cmdScan", "command serve > cmdServe",
      "job cmdScan > cmdScan", "job sync > sync", "tool lookup > lookup", "tool search > search",
    ]);
  });

  it("Python: click, argparse, celery, schedulers and MCP tools", async () => {
    expect(
      await starts({
        "app.py": `
@cli.command("import-data")
def load(): pass
@app.command()
def list_users(): pass
@click.group()
def cli(): pass
def cmd_scan(args): pass
p.set_defaults(func=cmd_scan)
def serve(): pass
def go(args):
    if args.command == "serve":
        serve()
@celery.task
def send_mail(): pass
@shared_task(bind=True)
def cleanup(): pass
def nightly(): pass
scheduler.add_job(nightly, "cron", hour=3)
@mcp.tool()
def get_weather(city): pass
@mcp.tool("named")
def other(): pass
@lru_cache
def cached(): pass
`,
      }),
    ).toEqual([
      "command import-data > load", "command list-users > list_users", "command scan > cmd_scan", "command serve > serve",
      "job cleanup > cleanup", "job nightly > nightly", "job send_mail > send_mail", "tool get_weather > get_weather", "tool named > other",
    ]);
  });

  it("Go: cobra with named and inline functions, os.Args and cron", async () => {
    expect(
      await starts({
        "main.go": `package main
var scanCmd = &cobra.Command{Use: "scan [path]", RunE: runScan}
var addCmd = &cobra.Command{Use: "add", Run: func(cmd *cobra.Command, args []string) { helper() }}
var rootCmd = &cobra.Command{Use: "app"}
func runScan(cmd *cobra.Command, args []string) error { return nil }
func helper() {}
func serve() {}
func main() {
  switch os.Args[1] {
  case "serve":
    serve()
  }
  c.AddFunc("@hourly", helper)
}
`,
      }),
    ).toEqual(["command add > add", "command scan > runScan", "command serve > serve", "job helper > helper"]);
  });

  it("Java: picocli and scheduled methods", async () => {
    expect(
      await starts({
        "App.java": `@Command(name = "report", description = "x")
class Report implements Callable<Integer> { public Integer call() { return 0; } }
class Jobs { @Scheduled(cron = "0 0 * * * *") void refresh() {} @Override public String toString() { return ""; } }
`,
      }),
    ).toEqual(["command report > call", "job refresh > refresh"]);
  });
});

describe("routes", () => {
  it("know their router's prefix and their inline handler", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "breadth-routes-"));
    try {
      writeFileSync(path.join(dir, "items.py"), 'router = APIRouter(prefix="/items", tags=["items"])\n@router.get("/")\ndef read_items(): pass\n@router.delete("/{id}")\ndef delete_item(id): pass\n');
      writeFileSync(path.join(dir, "app.ts"), 'function a() {} function b() {}\nexpress().get("/a", (req, res) => { a(); });\napp.post("/b", auth, async (req, res) => { b(); });\n');
      const g = await codeCollector.collect(dir, {});
      const name = (id: string) => g.nodes.find((n) => n.id === id)!.name;
      const calls = g.edges.filter((e) => e.kind === "call").map((e) => `${name(e.from.node)} > ${name(e.to.node)}`);
      expect(g.nodes.filter((n) => n.kind === "network_endpoint").map((n) => n.name).sort()).toEqual(["DELETE /items/{id}", "GET /a", "GET /items", "POST /b"]);
      expect(calls).toEqual(expect.arrayContaining(["GET /items > read_items", "GET /a > GET /a", "GET /a > a", "POST /b > b"]));
      expect(calls).not.toContain("app.ts > b");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
