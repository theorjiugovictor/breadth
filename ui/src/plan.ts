import { useCallback, useEffect, useRef, useState } from "react";
import { emptyTargetPlan, isPlanEmpty, mergePlans, type TargetPlan } from "@breadth/insights";
import { IS_PAGES } from "./data";

const HEADERS = { "content-type": "application/json", "x-breadth": "1" };
export type SaveState = "local" | "saving" | "saved";

/**
 * The sketch shared with the coding agent. Edits show at once and are saved shortly after;
 * edits from the agent arrive over the live session. When both changed it, they are merged.
 */
export function useSketch(pushed: { value: TargetPlan | null } | undefined) {
  const [plan, setState] = useState<TargetPlan>(() => emptyTargetPlan());
  const [saveState, setSaveState] = useState<SaveState>("local");
  const local = useRef(plan);
  /** What the server had when `local` was last in step with it. */
  const base = useRef<TargetPlan>(plan);
  const dirty = useRef(false);
  const timer = useRef<number>();
  /**
   * A save is on its way. The live session announces it to everyone, this tab included, often
   * before the save itself returns; that echo must not be taken for somebody else's edit.
   */
  const saving = useRef(false);
  const held = useRef<{ value: TargetPlan | null }>();
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));

  const show = useCallback((p: TargetPlan) => {
    local.current = p;
    setState(p);
  }, []);

  const receive = useCallback(
    (remote: TargetPlan | null) => {
      if (!remote) {
        window.clearTimeout(timer.current);
        dirty.current = false;
        base.current = emptyTargetPlan();
        show(base.current);
        return;
      }
      if ((remote.rev ?? 0) <= (base.current.rev ?? 0)) return;
      show(dirty.current ? { ...mergePlans(base.current, local.current, remote), rev: remote.rev } : remote);
      base.current = remote;
    },
    [show],
  );

  /** Save now. Resolves to whether the server has the sketch. */
  const flush = useCallback((): Promise<boolean> => {
    window.clearTimeout(timer.current);
    const run = async () => {
      if (IS_PAGES) return false;
      for (let attempt = 0; attempt < 5 && dirty.current; attempt++) {
        const sent = local.current;
        setSaveState("saving");
        saving.current = true;
        try {
          const res = await fetch("/api/plan", { method: "POST", headers: HEADERS, body: JSON.stringify({ ...sent, rev: base.current.rev }) });
          const data = (await res.json()) as { plan?: TargetPlan };
          if (res.status === 409 && data.plan) {
            receive(data.plan);
            continue;
          }
          if (!res.ok || !data.plan) break;
          // Drawn on while saving: keep those edits and save again.
          if (local.current === sent) {
            dirty.current = false;
            show(data.plan);
          }
          if ((data.plan.rev ?? 0) >= (base.current.rev ?? 0)) base.current = data.plan;
        } catch {
          break; // static page, or the server stopped: the sketch stays in this tab
        } finally {
          saving.current = false;
          const push = held.current;
          held.current = undefined;
          if (push) receive(push.value);
        }
      }
      setSaveState(dirty.current ? "local" : "saved");
      return !dirty.current;
    };
    chain.current = chain.current.then(run, run);
    return chain.current;
  }, [receive, show]);

  /** Change the sketch. Any edit reopens an approved plan, since that is no longer what was approved. */
  const edit = useCallback(
    (f: (p: TargetPlan) => TargetPlan, status: "draft" | "approved" = "draft") => {
      show({ ...f(local.current), status });
      dirty.current = true;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, 500);
    },
    [flush, show],
  );

  const clear = useCallback(() => {
    receive(null);
    setSaveState("local");
    if (!IS_PAGES) chain.current = chain.current.then(() => fetch("/api/plan", { method: "DELETE", headers: HEADERS }).then((r) => r.ok, () => false));
  }, [receive]);

  useEffect(() => {
    if (IS_PAGES) return;
    fetch("/api/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { plan?: TargetPlan | null } | null) => d?.plan && receive(d.plan))
      .catch(() => {});
    return () => window.clearTimeout(timer.current);
  }, [receive]);

  useEffect(() => {
    if (pushed && saving.current) held.current = pushed;
    else if (pushed) receive(pushed.value);
  }, [pushed, receive]);

  return { plan, edit, flush, clear, receive, saveState, empty: isPlanEmpty(plan) };
}
