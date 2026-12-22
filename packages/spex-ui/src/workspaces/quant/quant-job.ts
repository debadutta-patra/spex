// Runs a Phase 3 job (`quantPlan`, then `runJob`) for the Series, Coupling
// and Stack workspaces, and the small path and table helpers they share.

import type { GdbTable, JobHandle, QuantPlan, QuantRequest, SpectrumDataProvider } from "@spex/protocol";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { keptObject } from "../../state/drafts";
import { useOptionalSpexStoreApi } from "../../state/react";

/** Lines of output kept for a failure message. */
const LOG_TAIL = 6;

/** Runs `req` to its end; throws with the tool's last output when it fails. */
export async function runQuant(
  provider: SpectrumDataProvider,
  req: QuantRequest,
  onStart?: (job: JobHandle) => void,
): Promise<QuantPlan> {
  const plan = await provider.quantPlan(req);
  const tail: string[] = [];
  const job = await provider.runJob({ text: plan.text, cwd: plan.cwd }, (ev) => {
    if (ev.kind === "log" && ev.line.trim()) {
      tail.push(ev.line.trim());
      tail.splice(0, tail.length - LOG_TAIL);
    }
  });
  onStart?.(job);
  const last = await job.done;
  if (last.kind === "cancelled") {
    throw new Error("Cancelled");
  }
  if (last.kind === "failed") {
    throw new Error(last.message);
  }
  if (last.kind !== "finished" || last.exitCode !== 0) {
    throw new Error(`NMRPipe failed: ${tail.join(" | ") || "no output"}`);
  }
  return plan;
}

/** Runs one planned job of a task. */
export type RunQuant = (req: QuantRequest) => Promise<QuantPlan>;

export interface QuantState {
  busy: boolean;
  /** The step that runs, or why the last task failed; null after a success. */
  note: string | null;
}

/**
 * A workspace's NMRPipe task: one or more jobs, one task at a time. It is
 * kept per store and goes on while another workspace is shown, so a task
 * puts its results into kept state (`useKeptState`).
 */
export class QuantTask {
  private state: QuantState = { busy: false, note: null };
  private readonly listeners = new Set<() => void>();
  private job: JobHandle | null = null;
  private cancelled = false;

  readonly get = (): QuantState => this.state;

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** Does nothing while a task runs. `note` shows the step that runs. */
  start(provider: SpectrumDataProvider, task: (run: RunQuant, note: (text: string) => void) => Promise<void>): void {
    if (this.state.busy) {
      return;
    }
    this.cancelled = false;
    this.update({ busy: true, note: "Starting…" });
    const run: RunQuant = async (req) => {
      this.stopIfCancelled();
      const plan = await runQuant(provider, req, (handle) => {
        this.job = handle;
        if (this.cancelled) {
          void handle.cancel().catch(() => undefined);
        }
      });
      this.job = null;
      return plan;
    };
    void task(run, (note) => this.update({ busy: true, note }))
      .then(
        () => null,
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      )
      .then((note) => {
        this.job = null;
        this.update({ busy: false, note });
      });
  }

  readonly cancel = (): void => {
    this.cancelled = true;
    void this.job?.cancel().catch(() => undefined);
  };

  /** Hides why the last task failed. */
  readonly dismiss = (): void => {
    if (!this.state.busy) {
      this.update({ busy: false, note: null });
    }
  };

  private stopIfCancelled(): void {
    if (this.cancelled) {
      throw new Error("Cancelled");
    }
  }

  private update(state: QuantState): void {
    this.state = state;
    this.listeners.forEach((fn) => fn());
  }
}

export interface QuantRunner extends QuantState {
  start(task: (run: RunQuant, note: (text: string) => void) => Promise<void>): void;
  cancel(): void;
  dismiss(): void;
}

/**
 * The {@link QuantTask} of the workspace `name`. Leaving the workspace keeps
 * it running; without a store nothing could show it again, so it is cancelled.
 */
export function useQuantRunner(provider: SpectrumDataProvider, name: string): QuantRunner {
  const store = useOptionalSpexStoreApi();
  const [task] = useState(() => keptObject(store, `quant:${name}`, () => new QuantTask()));
  const state = useSyncExternalStore(task.subscribe, task.get, task.get);
  useEffect(() => (store ? undefined : task.cancel), [store, task]);
  return useMemo(
    () => ({
      ...state,
      start: (run) => task.start(provider, run),
      cancel: task.cancel,
      dismiss: task.dismiss,
    }),
    [state, task, provider],
  );
}

/** `name` in the folder of `path`. */
export function besideFile(path: string, name: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? name : `${path.slice(0, i + 1)}${name}`;
}

/** The numbers in `text`; null when anything else is in it. `#` starts a comment. */
export function parseNumbers(text: string): number[] | null {
  const words = text
    .replace(/#.*$/gm, " ")
    .split(/[\s,;]+/)
    .filter(Boolean);
  const nums = words.map(Number);
  return nums.every(Number.isFinite) ? nums : null;
}

/** How many series intensity columns (`Z_A0`, …) a table has. */
export function seriesColumnCount(table: GdbTable): number {
  for (const prefix of ["Z_A", "Y_A", "A_A"]) {
    const n = table.vars.filter((v) => v.startsWith(prefix) && /^\d+$/.test(v.slice(prefix.length))).length;
    if (n > 0) {
      return n;
    }
  }
  return 0;
}

/** A numeric cell, or `fallback`. */
export function cellNumber(table: GdbTable, row: number, name: string, fallback = 0): number {
  const col = table.vars.indexOf(name);
  const v = col < 0 ? null : table.rows[row]?.[col];
  const n = v === null || v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}
