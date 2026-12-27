import type { CallSite, Def, Entry, Lang } from "./model.js";

/**
 * Where a program starts when it is not a web request: a command somebody types, a job on a
 * schedule, a tool an agent calls, a button. Recognised by how common libraries register them.
 */

const literal = (s: string | undefined) => s?.match(/^\s*(?:(?:name|value)\s*=\s*)?["'`]([^"'`]+)["'`]/)?.[1];
/** "scan <path>" and "scan [path]" -> "scan" */
export const commandName = (s: string) => s.trim().split(/\s+/)[0];
const unprefixed = (name: string) => name.replace(/^(cmd|command|do|handle|run)_?(?=[A-Z_a-z])/, "").replace(/_(cmd|command)$/, "").replace(/^_/, "") || name;
const spoken = (name: string) => unprefixed(name).replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/_/g, "-").toLowerCase();

export function decoratorEntry(lang: Lang, dec: string, d: Def): Omit<Entry, "from"> | undefined {
  const [, callee = "", args] = /^([\w.]+)\s*(?:\(([\s\S]*)\))?$/.exec(dec.trim()) ?? [];
  const last = callee.split(".").pop()!;
  const own = { qual: d.qual };
  if (lang === "python") {
    if (d.type === "class") return undefined;
    if (last === "command" && callee.includes(".")) return { kind: "command", name: literal(args) ?? d.name.replace(/_/g, "-"), ...own };
    if (last === "tool" || last === "function_tool") return { kind: "tool", name: literal(args) ?? d.name, ...own };
    if (/^(shared_task|periodic_task|scheduled_job|on_schedule|flow|dag)$/.test(last) || (last === "task" && callee.includes("."))) return { kind: "job", name: d.name, ...own };
    return undefined;
  }
  if (d.type === "class") {
    // picocli and nest-commander put the command on the class; one method runs it.
    if (last !== "Command" || !args) return undefined;
    const name = /\bname\s*[:=]\s*["'`]([^"'`]+)/.exec(args)?.[1] ?? literal(args);
    return name ? { kind: "command", name: commandName(name), qual: `${d.qual}.run`, orQual: `${d.qual}.call` } : undefined;
  }
  if (last === "Cron" || last === "Scheduled") return { kind: "job", name: d.name, ...own };
  if (last === "Tool" && lang === "java") return { kind: "tool", name: /\bname\s*=\s*"([^"]+)"/.exec(args ?? "")?.[1] ?? d.name, ...own };
  return undefined;
}

/** Calls that register a named function: cron.schedule(expr, sync), parser.set_defaults(func=cmd_scan). */
export function callEntry(c: CallSite): Entry | undefined {
  const last = c.parts[c.parts.length - 1];
  const names = c.argNames ?? [];
  const from = c.from;
  const handler = names[names.length - 1];
  if (!handler) return undefined;
  if (last === "set_defaults") {
    const f = ["func", "handler", "callback", "fn"].map((k) => c.kwargs?.[k]).find((v) => v?.startsWith("id:"))?.slice(3);
    return f ? { kind: "command", name: spoken(f), ref: f, from } : undefined;
  }
  if (last === "add_job") return { kind: "job", name: names[0], ref: names[0], from };
  if ((last === "schedule" && /cron/i.test(c.parts[0])) || (c.isNew && last === "CronJob") || (last === "AddFunc" && /^[@\d*]/.test(c.firstArg ?? ""))) return { kind: "job", name: handler, ref: handler, from };
  if (c.parts.length === 2 && isToolCall(c.parts) && c.firstArg) return { kind: "tool", name: c.firstArg, ref: handler, from };
  return undefined;
}

export const isToolCall = (parts: string[]) => /^(registerTool|addTool)$/.test(parts[parts.length - 1]) || (parts[parts.length - 1] === "tool" && /server|mcp/i.test(parts[parts.length - 2] ?? ""));

/** Is this the value a program picks its command by: cmd, args.command, argv[2], os.Args[1]? */
export const picksCommand = (text: string) => /^[\w.()]*\b(cmd|command|sub_?command|verb)\)?$/i.test(text) || /^(process\.argv|argv|sys\.argv|os\.Args|args|positionals)\[\d\]$/.test(text);
/** Names for the same command: "-h" and "--help" are not what anyone would look for. */
export const isRealCommand = (s: string) => /^[a-z][\w:-]*$/i.test(s) && !/^(help|version)$/i.test(s);

/** Things a person does on purpose, unlike moving the pointer or a value changing under them. */
export const isAction = (attr: string) => /^on[A-Z]/.test(attr) && !/^on(Mouse|Pointer|Touch|Scroll|Wheel|Key|Focus|Blur|Change|Input|Resize|Load|Error|Drag|Animation|Transition|Hover|Copy|Toggle|Nodes?|Edges?|Render|Mount)/.test(attr);
