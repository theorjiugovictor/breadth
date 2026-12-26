import * as path from "./posix.js";

/** A package.json in the scanned folder: imports of its name lead into this code, not to a library. */
export interface LocalPackage {
  name: string;
  dir: string;
  /** Subpath ("." or "./x") -> files it may point at, best first. */
  entries: Record<string, string[]>;
}

/** Every file named in an `exports` value, sources before built output. */
function targets(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(targets);
  if (v && typeof v === "object") return Object.values(v).flatMap(targets);
  return [];
}

export function parsePackageJson(file: string, text: string): LocalPackage | undefined {
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!p || typeof p.name !== "string" || !p.name) return undefined;
  const entries: Record<string, string[]> = {};
  const exp = p.exports;
  if (exp && typeof exp === "object" && !Array.isArray(exp) && Object.keys(exp).some((k) => k.startsWith("."))) {
    for (const [k, v] of Object.entries(exp)) entries[k] = targets(v);
  } else if (exp) entries["."] = targets(exp);
  entries["."] = [...(entries["."] ?? []), ...[p.source, p.module, p.main].filter((x): x is string => typeof x === "string")];
  return { name: p.name, dir: path.dirname(file), entries };
}

/** Candidate source paths for an import of a local package, or undefined when no package has that name. */
export function localPackagePaths(packages: LocalPackage[], spec: string): string[] | undefined {
  const pkg = packages.filter((p) => spec === p.name || spec.startsWith(`${p.name}/`)).sort((a, b) => b.name.length - a.name.length)[0];
  if (!pkg) return undefined;
  const sub = spec === pkg.name ? "." : `.${spec.slice(pkg.name.length)}`;
  const named = pkg.entries[sub] ?? [];
  const own = sub === "." ? ["src/index", "index", "src/main", "lib/index"] : [sub, `src/${sub}`];
  // Entries often name built files that are not in the repository: look for the source they come from.
  const sources = named.map((f) => f.replace(/^(\.\/)?(dist|build|out|lib|esm|cjs)\/((esm|cjs)\/)?/, "src/").replace(/(\.d)?\.[cm]?[jt]sx?$/, ""));
  return [...named, ...sources, ...own].map((f) => path.join(pkg.dir, f));
}
