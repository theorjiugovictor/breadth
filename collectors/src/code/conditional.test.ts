import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codeCollector } from "./index.js";

/** For each language: test = in the if's test, body = in its body, right = right side of `and`. */
const SOURCES: Record<string, string> = {
  "a.py": "def test1(x):\n    return x\ndef body(x):\n    return x\ndef right(x):\n    return x\ndef tern(x):\n    return x\ndef main(x):\n    if test1(x) > 1:\n        body(x)\n    y = x and right(x)\n    return 1 if tern(x) else 2\n",
  "a.ts": "function test1(x: any) { return x }\nfunction body(x: any) { return x }\nfunction right(x: any) { return x }\nfunction tern(x: any) { return x }\nexport function main(x: any) {\n  if (!test1(x)) { body(x) }\n  const y = x && right(x);\n  return tern(x) ? 1 : 2;\n}\n",
  "a.go": "package a\nfunc test1(x int) bool { return x > 1 }\nfunc body(x int) bool { return x > 1 }\nfunc right(x int) bool { return x > 1 }\nfunc tern(x int) bool { return x > 1 }\nfunc main() {\n  if !test1(1) {\n    body(1)\n  }\n  y := true && right(1)\n  _ = y\n  if ok := tern(1); ok {\n    return\n  }\n}\n",
  "A.java": "class A {\n  boolean test1(int x) { return x > 1; }\n  boolean body(int x) { return x > 1; }\n  boolean right(int x) { return x > 1; }\n  boolean tern(int x) { return x > 1; }\n  int main(int x) {\n    if (!test1(x)) { body(x); }\n    boolean y = x > 1 && right(x);\n    return tern(x) ? 1 : 2;\n  }\n}\n",
};

describe("conditional calls", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it.each(Object.entries(SOURCES))("%s: the test of an if always runs, its body and the right side of && do not", async (file, text) => {
    const dir = mkdtempSync(path.join(tmpdir(), "breadth-cond-"));
    dirs.push(dir);
    writeFileSync(path.join(dir, file), text);
    const g = await codeCollector.collect(dir, {});
    const name = (id: string) => g.nodes.find((n) => n.id === id)?.name;
    const conditional = (to: string) => {
      const e = g.edges.find((x) => x.kind === "call" && name(x.from.node) === "main" && name(x.to.node) === to);
      expect(e, `main calls ${to}`).toBeTruthy();
      return !!e!.conditional;
    };
    expect({ test: conditional("test1"), body: conditional("body"), right: conditional("right"), tern: conditional("tern") }).toEqual({ test: false, body: true, right: true, tern: false });
  });
});
