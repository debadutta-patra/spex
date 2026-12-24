// ScriptJobs: the Spectrum workspace's jobs and their log, kept per store. A
// job goes on while another workspace is shown; the next Spectrum workspace
// finds its output, its status and a way to cancel it here.

import type { JobEvent, JobHandle, JobRequest, SpectrumDataProvider } from "@spex/protocol";

import { keptObject } from "../../state/drafts";
import type { SpexStore } from "../../state/store";
import { JobLog } from "./job-log";

interface Entry {
  scriptPath: string | null;
  /** Null until the backend has started the job. */
  handle: JobHandle | null;
  cancelled: boolean;
  /** The script was written while it ran: what ran is not what the file holds. */
  rewritten: boolean;
}

/**
 * What is known of a script file's last run in this session: "unknown" before
 * any, "notRun" when the file was written after it (or was written and never ran).
 */
export type ScriptRun = "unknown" | "notRun" | "running" | "finished" | "failed" | "cancelled";

function outcome(last: JobEvent | null): ScriptRun {
  if (last?.kind === "finished") {
    return last.exitCode === 0 ? "finished" : "failed";
  }
  return last?.kind === "cancelled" ? "cancelled" : "failed";
}

export class ScriptJobs {
  readonly log = new JobLog();
  /** Oldest first. A 1D trial may run beside a script. */
  private readonly entries: Entry[] = [];
  private readonly listeners = new Set<() => void>();
  /** How the last run of each script file ended. */
  private readonly runs = new Map<string, ScriptRun>();

  /** The jobs of `store`. */
  static of(store: SpexStore): ScriptJobs {
    return keptObject(store, "script-jobs", () => new ScriptJobs());
  }

  get active(): boolean {
    return this.entries.length > 0;
  }

  /** Whether the script file at `path` runs. */
  running(path: string): boolean {
    return this.entries.some((e) => e.scriptPath === path);
  }

  /** What is known of the last run of the script file at `path`. */
  lastRun(path: string): ScriptRun {
    return this.running(path) ? "running" : (this.runs.get(path) ?? "unknown");
  }

  /** The script file at `path` has a new text: its last run says nothing about it. */
  written(path: string): void {
    this.entries.filter((e) => e.scriptPath === path).forEach((e) => (e.rewritten = true));
    this.runs.set(path, "notRun");
    this.changed();
  }

  /** Calls `listener` when a job starts or ends, or a script was written; returns how to stop that. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Runs a job into the log; resolves with its last event, or null when it did not start. */
  async run(
    provider: SpectrumDataProvider,
    title: string,
    req: JobRequest,
    onEvent?: (ev: JobEvent) => void,
  ): Promise<JobEvent | null> {
    const entry: Entry = { scriptPath: "scriptPath" in req ? req.scriptPath : null, handle: null, cancelled: false, rewritten: false };
    this.entries.push(entry);
    this.changed();
    this.log.start(title);
    let last: JobEvent | null = null;
    try {
      entry.handle = await provider.runJob(req, (ev) => {
        this.log.event(title, ev);
        onEvent?.(ev);
      });
      if (entry.cancelled) {
        this.stop(entry.handle);
      }
      last = await entry.handle.done;
      return last;
    } catch (e) {
      this.log.error(title, e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      this.entries.splice(this.entries.indexOf(entry), 1);
      if (entry.scriptPath !== null) {
        this.runs.set(entry.scriptPath, entry.rewritten ? "notRun" : outcome(last));
      }
      this.changed();
    }
  }

  /** Cancels the job started last, or the one of the script file at `path`. */
  cancel(path?: string): void {
    const entry = path === undefined ? this.entries.at(-1) : this.entries.filter((e) => e.scriptPath === path).at(-1);
    if (entry) {
      entry.cancelled = true;
      if (entry.handle) {
        this.stop(entry.handle);
      }
    }
  }

  private changed(): void {
    this.listeners.forEach((l) => l());
  }

  private stop(handle: JobHandle): void {
    handle.cancel().catch((e: unknown) => this.log.append(`[cancel failed: ${e instanceof Error ? e.message : String(e)}]`, "stderr"));
  }
}
