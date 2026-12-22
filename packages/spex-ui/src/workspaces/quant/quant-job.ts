// Runs a Phase 3 job (`quantPlan`, then `runJob`) for the Series, Coupling
// and Stack workspaces, and the small path and table helpers they share.

import type { GdbTable, JobHandle, QuantPlan, QuantRequest, SpectrumDataProvider } from "@spex/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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

export interface QuantRunner {
  busy: boolean;
  /** Runs one or more jobs as one task; errors go to `onError`. */
  start(task: (run: (req: QuantRequest) => Promise<QuantPlan>) => Promise<void>): void;
  cancel(): void;
}

/** One running task per workspace. Leaving the workspace cancels its job. */
export function useQuantRunner(provider: SpectrumDataProvider, onError: (message: string) => void): QuantRunner {
  const [busy, setBusy] = useState(false);
  const job = useRef<JobHandle | null>(null);
  const cancelled = useRef(false);
  const running = useRef(false);

  const cancel = useCallback(() => {
    cancelled.current = true;
    void job.current?.cancel().catch(() => undefined);
  }, []);
  useEffect(() => cancel, [cancel]);

  const start = useCallback<QuantRunner["start"]>(
    (task) => {
      if (running.current) {
        return;
      }
      running.current = true;
      cancelled.current = false;
      setBusy(true);
      const run = async (req: QuantRequest) => {
        if (cancelled.current) {
          throw new Error("Cancelled");
        }
        return runQuant(provider, req, (handle) => {
          job.current = handle;
          if (cancelled.current) {
            void handle.cancel().catch(() => undefined);
          }
        });
      };
      void task(run)
        .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
        .finally(() => {
          job.current = null;
          running.current = false;
          setBusy(false);
        });
    },
    [provider, onError],
  );
  return useMemo(() => ({ busy, start, cancel }), [busy, start, cancel]);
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
