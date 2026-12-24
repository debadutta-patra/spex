// What the nmrDraw drawers (phasing, trial Proc, macro editor) share with the
// workspace shell: the provider and store, the imperative plane controller,
// job running with a streamed log, and a bridge to the open macro editor.

import type { Dsp } from "@spex/dsp-wasm";
import type { JobEvent, JobRequest, ProcParams, SpectrumDataProvider } from "@spex/protocol";

import type { DockTab } from "../../state/layout";
import type { PhaseAxis } from "../../state/nmrdraw";
import type { SpexStore } from "../../state/store";
import type { JobLog } from "./job-log";
import type { PlaneController } from "./plane-controller";
import type { ScriptJobs } from "./script-jobs";

/** The macro editor as other drawers see it. */
export interface EditorBridge {
  /** The script the editor shows, or null before one is loaded. */
  path(): string | null;
  text(): string;
  /** The text as last loaded or saved (the file's content). */
  savedText(): string;
  /** Replaces the text; `saved` marks it as equal to the file. */
  setText(text: string, saved: boolean): void;
  dirty(): boolean;
}

/** The processing panel as other drawers see it (the phasing row's Auto). */
export interface ProcFormBridge {
  /** The form's parameters for the open data, or null when it shows none. */
  params(): ProcParams | null;
  /** The script the form writes, or null. */
  script(): string | null;
  /** Whether the form has changes its script does not hold (one edited by hand does not count by itself). */
  touched(): boolean;
  /** Execute Script: writes a changed form first. False while the panel is busy. */
  execute(): boolean;
  /** The script editor or the phasing row wrote the script at `path`: a form without changes follows it. */
  scriptWritten(path: string, text: string): void;
  /** Another NMRPipe is used from now on: asks again which NUS methods it has. */
  nmrPipeChanged(): void;
}

export interface NmrDrawTools {
  provider: SpectrumDataProvider;
  store: SpexStore;
  controller(): PlaneController | null;
  /** Shows a slice along `axis` (fetching one through the view centre when none is shown). */
  ensureSlice(axis: PhaseAxis): Promise<void>;
  /** The WASM DSP module (loaded once), or null when it cannot load. */
  loadDsp(): Promise<Dsp | null>;
  /**
   * Runs a job, streaming it into the log; resolves with its last event, or
   * null when it did not start (a script that still runs is not started
   * twice). It goes on when the workspace is left. When it fails, the dock opens on the Job log unless
   * `options.showLog` is false (the 1D trial shows its error in its own tab).
   */
  runJob(title: string, req: JobRequest, options?: RunJobOptions): Promise<JobEvent | null>;
  /** Shows a dock tab, mounting its panel and expanding the dock. */
  openDockTab(tab: DockTab): void;
  /** A script file was written outside the processing panel. */
  scriptWritten(path: string, text: string): void;
  log: JobLog;
  jobs: ScriptJobs;
  /** The open macro editor, if any. */
  editor: Slot<EditorBridge>;
  /** The processing panel, while it is mounted. */
  procForm: Slot<ProcFormBridge>;
  /** The phasing row's handler for pivot drags on the plot. */
  pivotListener: Slot<(ppm: number, settled: boolean) => void>;
  /** Shows a short message in the status bar. */
  flash(text: string): void;
}

export interface RunJobOptions {
  /** Switch the dock to the Job log tab (default true). */
  showLog?: boolean;
  /** Sees every event of the job, after the log does (e.g. its `autoPhase` result). */
  onEvent?: (ev: JobEvent) => void;
}

/** A mutable holder that drawers fill while mounted. */
export class Slot<T> {
  private value: T | null = null;

  get(): T | null {
    return this.value;
  }

  set(value: T | null): void {
    this.value = value;
  }
}

/**
 * Runs async tasks one at a time; while one runs, only the latest request
 * waits (older queued ones are dropped, e.g. slice fetches during a drag).
 */
export class LatestQueue {
  private running: Promise<void> | null = null;
  private next: (() => Promise<void>) | null = null;

  run(task: () => Promise<void>): Promise<void> {
    if (this.running) {
      this.next = task;
      return this.running;
    }
    this.running = this.pump(task);
    return this.running;
  }

  private async pump(task: () => Promise<void>): Promise<void> {
    try {
      await task();
    } finally {
      const queued = this.next;
      this.next = null;
      this.running = queued ? this.pump(queued) : null;
    }
  }
}

/** The original dimension a slice axis of the current plane corresponds to (0 = direct). */
export function phaseDim(store: SpexStore, axis: PhaseAxis): number {
  const plane = store.getState().plane;
  return axis === 0 ? plane.xAxis : plane.yAxis;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
