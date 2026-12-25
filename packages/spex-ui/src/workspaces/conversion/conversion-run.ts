// ConversionRun: the Convert view's "Write and run", its log and its result,
// kept per store. A conversion goes on while another view is shown; the next
// Convert view finds it here, running or ended.

import type { JobEvent, JobHandle, SpectrumDataProvider } from "@spex/protocol";

import { keptObject } from "../../state/drafts";
import type { SpexStore } from "../../state/store";
import { JobLog } from "../nmrdraw/job-log";
import { parseCount } from "../nmrdraw/job-stages";
import { ScriptJobs } from "../nmrdraw/script-jobs";
import { type ConversionRunOptions, conversionRunPaths, writeAndRun } from "./run";

export type RunStatus =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "finished"; outputPath: string; maskPath?: string }
  | { kind: "failed"; message: string }
  | { kind: "cancelled" };

export interface ConversionRunState {
  status: RunStatus;
  /** How many runs have ended; the script on disk may have changed with each. */
  ended: number;
  /** A folder the page was asked to read (dropped on the window) and has not looked at yet. */
  requested: string | null;
}

export class ConversionRun {
  readonly log = new JobLog();
  private state: ConversionRunState = { status: { kind: "idle" }, ended: 0, requested: null };
  private readonly listeners = new Set<() => void>();
  /** Null until the job runs: the script is written and NUS data expanded first. */
  private handle: JobHandle | null = null;
  private cancelled = false;
  private initialDir: string | null = null;
  /** The text this page last wrote to each script file: replacing that needs no question. */
  private readonly written = new Map<string, string>();

  /** `jobs`: the Spectrum view's scripts, which show how each one's last run ended. */
  constructor(private readonly jobs: Pick<ScriptJobs, "written">) {}

  /** The conversion of `store`. */
  static of(store: SpexStore): ConversionRun {
    return keptObject(store, "conversion-run", () => new ConversionRun(ScriptJobs.of(store)));
  }

  readonly get = (): ConversionRunState => this.state;

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** Does nothing while a conversion runs. Never throws. */
  async start(provider: SpectrumDataProvider, options: Omit<ConversionRunOptions, "onEvent" | "onStarted">): Promise<void> {
    if (this.running) {
      return;
    }
    this.cancelled = false;
    this.log.start(options.scriptName);
    this.update({ ...this.state, status: { kind: "running" } });
    const result = await writeAndRun(provider, {
      ...options,
      onStarted: (handle) => {
        this.handle = handle;
        if (this.cancelled) {
          this.stop(handle);
        }
      },
      onEvent: (ev) => this.logEvent(ev),
    });
    this.handle = null;
    if (typeof result.scriptText === "string" && result.written) {
      this.scriptWritten(conversionRunPaths(options.dir, options.scriptName, options.spec).scriptPath, result.scriptText);
    }
    const status: RunStatus =
      result.kind === "finished"
        ? { kind: "finished", outputPath: result.outputPath, ...(result.maskPath ? { maskPath: result.maskPath } : {}) }
        : result.kind === "failed"
          ? { kind: "failed", message: result.message }
          : { kind: "cancelled" };
    this.update({ ...this.state, status, ended: this.state.ended + 1 });
  }

  /** Stops the job, or keeps it from running on once it starts. */
  readonly cancel = (): void => {
    this.cancelled = true;
    if (this.handle) {
      this.stop(this.handle);
    }
  };

  /** Other data was scanned: the last result is not about it. */
  clear(): void {
    if (!this.running) {
      this.update({ ...this.state, status: { kind: "idle" } });
    }
  }

  /** The script file at `path` now holds `text`. */
  scriptWritten(path: string, text: string): void {
    this.written.set(path, text);
    this.jobs.written(path);
  }

  /** Whether `text`, found in the file at `path`, is what this page wrote there. */
  isOwn(path: string, text: string): boolean {
    return this.written.get(path) === text;
  }

  /** Whether `dir`, the host's initial directory, has yet to be scanned; true once per directory. */
  takeInitialDir(dir: string): boolean {
    const first = this.initialDir !== dir;
    this.initialDir = dir;
    return first;
  }

  /** Asks the Convert view, shown now or next, to read `dir`. */
  requestDir(dir: string): void {
    this.update({ ...this.state, requested: dir });
  }

  /** The folder asked for, once. */
  takeRequestedDir(): string | null {
    const { requested } = this.state;
    if (requested !== null) {
      this.update({ ...this.state, requested: null });
    }
    return requested;
  }

  private get running(): boolean {
    return this.state.status.kind === "running";
  }

  private stop(handle: JobHandle): void {
    handle.cancel().catch((e: unknown) => this.line(`[cancel failed] ${e instanceof Error ? e.message : String(e)}`));
  }

  private logEvent(ev: JobEvent): void {
    if (ev.kind === "progress") {
      this.log.progress(ev.line);
    } else if (ev.kind === "log") {
      this.line(ev.stream === "stderr" && !parseCount(ev.line) ? `! ${ev.line}` : ev.line);
    } else if (ev.kind === "finished") {
      this.line(`[exit ${ev.exitCode}]`);
    } else if (ev.kind === "failed") {
      this.line(`[failed] ${ev.message}`);
    } else if (ev.kind === "cancelled") {
      this.line("[cancelled]");
    }
  }

  private line(text: string): void {
    this.log.append(text, "stdout");
  }

  private update(state: ConversionRunState): void {
    this.state = state;
    this.listeners.forEach((fn) => fn());
  }
}
