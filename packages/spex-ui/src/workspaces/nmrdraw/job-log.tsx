// JobLog: streams job events into a <pre> without React (a busy nmrPipe run
// can print thousands of lines; each one is a DOM append, not a render). The
// job's status line is written to every attached status element: the status
// bar and the Job log dock tab show the same text. The log keeps its lines
// and status, so elements attached later (the workspace was left and shown
// again) start with them.
//
// Counts (`FT  16 of 128  15N`) become one row for each stage, which counts
// on in place (job-stages.ts). The raw view shows the output as a terminal
// would. The dock's tab shows a sign for the job's state, and the dock's edge
// how far the job is.

import type { JobEvent } from "@spex/protocol";
import { type CSSProperties, type Ref, useState } from "react";

import { color, font, space } from "../../shell/tokens";
import { describeStage, JobStages, parseCount, type Stage } from "./job-stages";

/** Lines kept in the panel; older ones are dropped. */
export const JOB_LOG_LINES = 2000;

export function describeJobEvent(ev: JobEvent): string {
  switch (ev.kind) {
    case "started":
      return "started";
    case "log":
    case "progress":
      return ev.line;
    case "autoPhase":
      return `Auto-Phase xP0: ${ev.p0.toFixed(1)}`;
    case "istProgress":
      return `IST iteration ${ev.iteration}: threshold ${ev.threshold.toFixed(3)}%`;
    case "finished":
      return ev.exitCode === 0 ? "finished" : `finished with exit code ${ev.exitCode}`;
    case "failed":
      return `failed: ${ev.message}`;
    case "cancelled":
      return "cancelled";
  }
}

/** Status colours by job state (others keep the element's own colour). */
const STATE_COLOR: Record<string, string> = { running: color.accent, finished: color.success, failed: color.danger };

/** The tab's sign by job state; a running job's is drawn by {@link JOB_CSS}. */
const STATE_SIGN: Record<string, string> = { running: "", finished: "✓", failed: "!", cancelled: "×" };

interface LogLine {
  text: string;
  stream: "stdout" | "stderr" | "info";
}

/** A line of the short view: text, or a stage that counts on. */
type Row = LogLine | { stage: Stage };

const rowText = (row: Row): string => ("stage" in row ? describeStage(row.stage) : row.text);

function rowElement(row: Row): HTMLElement {
  const el = document.createElement("span");
  el.textContent = `${rowText(row)}\n`;
  if ("stage" in row) {
    el.dataset.stage = "";
    return el;
  }
  el.dataset.stream = row.stream;
  if (row.stream === "stderr") {
    el.style.color = color.stderr;
  } else if (row.stream === "info") {
    el.style.opacity = "0.7";
  }
  return el;
}

/** Appends to a list that keeps its newest {@link JOB_LOG_LINES}; true when the oldest went. */
function keep<T>(list: T[], item: T): boolean {
  list.push(item);
  if (list.length <= JOB_LOG_LINES) {
    return false;
  }
  list.shift();
  return true;
}

export interface JobLogElements {
  pre?: HTMLElement | null;
  /** What runs and how it ended: in the Job log tab, and in brief in the status bar. */
  status?: HTMLElement | null;
  brief?: HTMLElement | null;
  /** The sign on the tab. */
  badge?: HTMLElement | null;
  /** The progress bar; its first child is the part done. */
  bar?: HTMLElement | null;
}

export class JobLog {
  private els: JobLogElements = {};
  /** The output, without the counts that were written over. */
  private lines: LogLine[] = [];
  /** The short view: the same with a row for each stage. */
  private rows: Row[] = [];
  private stages = new JobStages();
  private stageElements = new Map<Stage, HTMLElement>();
  /** The count shown last, as long as nothing followed it. */
  private counting: string | null = null;
  private countingElement: HTMLElement | null = null;
  private showsRaw = false;
  /** Null until a job has run. */
  private status: { text: string; brief: string; state: string } | null = null;

  /** Attaches the elements and fills them; those left out are detached. */
  attach(els: JobLogElements): void {
    this.els = els;
    this.fill();
    this.showStatus();
  }

  /** The output kept, attached or not. */
  text(): string {
    return this.lines.map((l) => `${l.text}\n`).join("");
  }

  /** What the short view shows. */
  shortText(): string {
    return this.rows.map((r) => `${rowText(r)}\n`).join("");
  }

  get raw(): boolean {
    return this.showsRaw;
  }

  /** The output as printed, or one line for each stage. */
  setRaw(raw: boolean): void {
    this.showsRaw = raw;
    this.fill();
  }

  start(title: string): void {
    this.lines = [];
    this.rows = [];
    this.stages = new JobStages();
    this.counting = null;
    this.fill();
    this.setStatus(title, "running", "running");
  }

  append(text: string, stream: LogLine["stream"] = "info"): void {
    this.counting = null;
    this.countingElement?.remove();
    this.countingElement = null;
    const line: LogLine = { text, stream };
    const rawFull = keep(this.lines, line);
    if (this.showsRaw) {
      this.show(line, rawFull);
    }
    if (!this.countStage(text)) {
      this.addRow(line);
    }
  }

  /** A count that will be written over: a stage counts on; other text shows until the next line. */
  progress(text: string): void {
    const counted = this.countStage(text);
    this.counting = text;
    if (this.showsRaw || !counted) {
      this.showCounting();
    }
  }

  private countStage(text: string): boolean {
    const count = parseCount(text);
    if (!count) {
      return false;
    }
    const { stage, isNew } = this.stages.count(count, performance.now());
    if (isNew) {
      this.addRow({ stage });
    } else {
      const el = this.stageElements.get(stage);
      if (el) {
        el.textContent = `${describeStage(stage)}\n`;
      }
    }
    this.showProgress();
    return true;
  }

  private addRow(row: Row): void {
    const full = keep(this.rows, row);
    if (!this.showsRaw) {
      this.show(row, full);
    }
  }

  /** Adds a row to the view on screen. */
  private show(row: Row, full: boolean): void {
    const { pre } = this.els;
    if (!pre) {
      return;
    }
    if (full) {
      pre.firstChild?.remove();
    }
    pre.insertBefore(this.element(row), this.countingElement);
    pre.scrollTop = pre.scrollHeight;
  }

  private element(row: Row): HTMLElement {
    const el = rowElement(row);
    if ("stage" in row) {
      this.stageElements.set(row.stage, el);
    }
    return el;
  }

  private showCounting(): void {
    const { pre } = this.els;
    if (!pre || this.counting === null) {
      return;
    }
    if (!this.countingElement) {
      this.countingElement = document.createElement("span");
      pre.appendChild(this.countingElement);
    }
    this.countingElement.textContent = `${this.counting}\n`;
    pre.scrollTop = pre.scrollHeight;
  }

  private fill(): void {
    this.stageElements.clear();
    this.countingElement = null;
    const { pre } = this.els;
    if (!pre) {
      return;
    }
    pre.replaceChildren(...(this.showsRaw ? this.lines : this.rows).map((r) => this.element(r)));
    if (this.counting !== null && (this.showsRaw || !parseCount(this.counting))) {
      this.showCounting();
    }
    pre.scrollTop = pre.scrollHeight;
  }

  event(title: string, ev: JobEvent): void {
    if (ev.kind === "log") {
      this.append(ev.line, ev.stream);
      return;
    }
    if (ev.kind === "progress") {
      this.progress(ev.line);
      return;
    }
    if (ev.kind === "autoPhase") {
      return; // its log line is already shown; the panel and the row take the value (RunJobOptions.onEvent)
    }
    this.append(`[${describeJobEvent(ev)}]`);
    if (ev.kind !== "started") {
      const ok = ev.kind === "finished" && ev.exitCode === 0;
      this.setStatus(title, describeJobEvent(ev), ok ? "finished" : ev.kind === "finished" ? "failed" : ev.kind);
    }
  }

  error(title: string, message: string): void {
    this.append(message, "stderr");
    this.setStatus(title, message, "failed");
  }

  private setStatus(title: string, outcome: string, state: string): void {
    // A script's job is named after its path: the file name is enough for the status bar.
    this.status = { text: `${title}: ${outcome}`, brief: `${title.slice(title.lastIndexOf("/") + 1)}: ${outcome}`, state };
    this.showStatus();
  }

  private showStatus(): void {
    if (!this.status) {
      return;
    }
    const { text, brief, state } = this.status;
    for (const [el, shown] of [
      [this.els.status, text],
      [this.els.brief, brief],
    ] as const) {
      if (el) {
        el.textContent = shown;
        el.title = text;
        el.dataset.state = state;
        el.style.color = STATE_COLOR[state] ?? "";
      }
    }
    const { badge } = this.els;
    if (badge) {
      badge.hidden = false;
      badge.dataset.state = state;
      badge.textContent = STATE_SIGN[state] ?? "";
      badge.style.color = STATE_COLOR[state] ?? "";
      badge.setAttribute("aria-label", state);
      badge.title = text;
    }
    this.showProgress();
  }

  private showProgress(): void {
    const { bar } = this.els;
    if (!bar) {
      return;
    }
    const running = this.status?.state === "running";
    const fraction = running ? this.stages.fraction() : null;
    bar.hidden = !running;
    const done = bar.firstElementChild as HTMLElement | null;
    if (fraction === null) {
      // It runs, but nothing says how far it is.
      bar.removeAttribute("aria-valuenow");
      bar.dataset.unknown = "";
      done?.style.removeProperty("width");
    } else {
      const percent = Math.round(fraction * 100);
      bar.setAttribute("aria-valuenow", String(percent));
      delete bar.dataset.unknown;
      done?.style.setProperty("width", `${percent}%`);
    }
  }
}

/** The sign of the last job on the Job log tab. Written by {@link JobLog}. */
export function JobBadge({ badgeRef }: { badgeRef: Ref<HTMLSpanElement> }) {
  return <span ref={badgeRef} role="img" hidden className="spex-job-badge" data-testid="spex-job-badge" />;
}

/** How far the running job is: a thin line on the dock's edge. Written by {@link JobLog}. */
export function JobProgress({ barRef }: { barRef: Ref<HTMLDivElement> }) {
  return (
    <div ref={barRef} role="progressbar" aria-label="Job progress" aria-valuemin={0} aria-valuemax={100} hidden className="spex-job-bar" data-testid="spex-job-progress">
      <div />
    </div>
  );
}

const JOB_CSS = `
[data-spex-shell] .spex-job-badge { display: inline-block; min-width: 10px; margin-left: 6px; font-weight: 700; text-align: center; }
[data-spex-shell] .spex-job-badge[hidden], [data-spex-shell] .spex-job-bar[hidden] { display: none; }
[data-spex-shell] .spex-job-badge[data-state="running"] { width: 10px; height: 10px; box-sizing: border-box; border: 2px solid ${color.accent}; border-top-color: transparent; border-radius: 50%; vertical-align: -1px; }
[data-spex-shell] .spex-job-bar { position: absolute; left: 0; right: 0; top: -1px; height: 2px; overflow: hidden; pointer-events: none; }
[data-spex-shell] .spex-job-bar > div { width: 0; height: 100%; background: ${color.accent}; }
[data-spex-shell] .spex-job-bar[data-unknown] > div { width: 100%; opacity: 0.4; }
@media (prefers-reduced-motion: no-preference) {
  [data-spex-shell] .spex-job-badge[data-state="running"] { animation: spex-job-turn 1s linear infinite; }
  [data-spex-shell] .spex-job-bar[data-unknown] > div { width: 25%; opacity: 1; animation: spex-job-slide 1.4s ease-in-out infinite; }
}
@keyframes spex-job-turn { to { transform: rotate(360deg); } }
@keyframes spex-job-slide { from { transform: translateX(-100%); } to { transform: translateX(400%); } }
`;

export interface JobLogPanelProps {
  log: JobLog;
  logRef: Ref<HTMLPreElement>;
  statusRef: Ref<HTMLSpanElement>;
}

/** The Job log dock tab: the last job's status, then its output. Both are written by {@link JobLog}. */
export function JobLogPanel({ log, logRef, statusRef }: JobLogPanelProps) {
  const [raw, setRaw] = useState(log.raw);
  return (
    <section aria-label="Job log panel" style={styles.panel}>
      <style>{JOB_CSS}</style>
      <header style={styles.header}>
        <strong>Job</strong>
        <span ref={statusRef} data-testid="spex-job-log-status" style={styles.status}>
          No job has run yet
        </span>
        <button
          type="button"
          aria-pressed={raw}
          title="Raw output: what the programs printed, in place of one line for each stage"
          style={{ ...styles.raw, ...(raw ? styles.pressed : {}) }}
          onClick={() => {
            log.setRaw(!raw);
            setRaw(!raw);
          }}
        >
          Raw output
        </button>
      </header>
      <pre ref={logRef} data-testid="spex-job-log" aria-label="Job log" style={styles.log} />
    </section>
  );
}

const styles = {
  panel: { display: "flex", flexDirection: "column", gap: space.sm, flex: 1, minHeight: 0 },
  header: { display: "flex", alignItems: "center", gap: space.md, fontSize: font.size.lg },
  status: { color: color.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  raw: { marginLeft: "auto", flexShrink: 0, fontSize: font.size.sm },
  pressed: { outline: `1px solid ${color.accent}` },
  log: {
    flex: 1,
    margin: 0,
    minHeight: "4rem",
    overflow: "auto",
    background: color.inset,
    border: `1px solid ${color.border}`,
    borderRadius: 4,
    padding: space.sm,
    fontSize: font.size.sm,
  },
} satisfies Record<string, CSSProperties>;
