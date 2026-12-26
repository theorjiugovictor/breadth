import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codeCollector } from "./index.js";

describe("workspace packages", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "breadth-pkg-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const put = (f: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), text);
  };

  it("links imports of a package in the same repository to its source", async () => {
    put("package.json", '{"private":true,"workspaces":["*"]}');
    put("web/package.json", '{"name":"web"}');
    put("web/src/app.ts", 'import { price } from "@shop/core";\nimport { tax } from "@shop/core/tax";\nimport { old } from "legacy";\nimport { x } from "left-pad";\nexport function show() { price(); tax(); old(); x(); }\n');
    // An entry that names built output, a subpath through conditions, a null export and no exports at all.
    put("core/package.json", '{"name":"@shop/core","exports":{".":{"types":"./dist/index.d.ts","import":"./dist/index.js"},"./tax":{"import":"./dist/tax.js"},"./private":null}}');
    put("core/src/index.ts", 'export { price } from "./price.js";\n');
    put("core/src/price.ts", "export function price() { return 1 }\n");
    put("core/src/tax.ts", "export function tax() { return 1 }\n");
    put("legacy/package.json", '{"name":"legacy","main":"main.js"}');
    put("legacy/main.js", "export function old() { return 1 }\n");
    put("broken/package.json", "{not json");
    const g = await codeCollector.collect(dir, {});
    const calls = g.edges.filter((e) => e.kind === "call" && e.from.node.endsWith("#show")).map((e) => e.to.node).sort();
    expect(calls).toEqual(["code:fn:core/src/price.ts#price", "code:fn:core/src/tax.ts#tax", "code:fn:legacy/main.js#old", "code:pkg:left-pad"]);
  });
});

describe("Go routes", () => {
  it("lead to methods of a local value and know their HTTP method", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "breadth-go-"));
    try {
      writeFileSync(path.join(dir, "main.go"), 'package main\nfunc main() {\n  svc := new(server)\n  r.HandleFunc(baseUrl+"/cart", svc.viewCart).Methods(http.MethodHead, http.MethodGet)\n  r.HandleFunc(baseUrl+"/cart", svc.addToCart).Methods("POST")\n  r.HandleFunc("/ping", ping)\n}\nfunc ping() {}\n');
      writeFileSync(path.join(dir, "handlers.go"), "package main\nfunc (s *server) viewCart() {}\nfunc (s *server) addToCart() {}\n");
      const g = await codeCollector.collect(dir, {});
      const name = (id: string) => g.nodes.find((n) => n.id === id)!.name;
      const routes = g.edges.filter((e) => e.from.node.startsWith("route:")).map((e) => `${name(e.from.node)} > ${name(e.to.node)}`);
      expect(routes.sort()).toEqual(["* /ping > ping", "GET /cart > viewCart", "POST /cart > addToCart"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("calls guessed by method name", () => {
  it("stay inside a service unless the file imports from the other one", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "breadth-guess-"));
    const put = (f: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), text);
    };
    try {
      for (const s of ["a", "b", "lib"]) put(`${s}/package.json`, `{"name":"${s}"}`);
      put("b/quote.ts", "export class Quote { describe() { return 1 } }\n");
      put("lib/index.ts", "export class Rate { convert() { return 1 } }\nexport const make = () => new Rate();\n");
      put("a/main.ts", 'import { make } from "lib";\nexport function run(x: any, y: any) { make(); x.describe(); y.convert(); }\n');
      const g = await codeCollector.collect(dir, {});
      const calls = g.edges.filter((e) => e.kind === "call" && e.from.node.endsWith("#run")).map((e) => e.to.node.split("#")[1]);
      expect(calls).toContain("Rate.convert");
      expect(calls).not.toContain("Quote.describe");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
