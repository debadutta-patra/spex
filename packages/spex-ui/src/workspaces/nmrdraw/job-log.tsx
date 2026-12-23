// JobLog: streams job events into a <pre> without React (a busy nmrPipe run
// can print thousands of lines; each one is a DOM append, not a render). The
// job's status line is written to every attached status element: the status
// bar and the Job log dock tab show the same text. The log keeps its lines
// and status, so elements attached later (the workspace was left and shown
// again) start with them.

import type { JobEvent } from "@spex/protocol";
import type { CSSProperties, Ref } from "react";

import { color, font, space } from "../../shell/tokens";

/** Lines kept in the panel; older ones are dropped. */
export const JOB_LOG_LINES = 2000;

export function describeJobEvent(ev: JobEvent): string {
  switch (ev.kind) {
    case "started":
      return "started";
    case "log":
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

interface LogLine {
  text: string;
  stream: "stdout" | "stderr" | "info";
}

function lineElement({ text, stream }: LogLine): HTMLElement {
  const line = document.createElement("span");
  line.dataset.stream = stream;
  line.textContent = `${text}\n`;
  if (stream === "stderr") {
    line.style.color = color.stderr;
  } else if (stream === "info") {
    line.style.opacity = "0.7";
  }
  return line;
}

export class JobLog {
  private pre: HTMLElement | null = null;
  private statuses: HTMLElement[] = [];
  private lines: LogLine[] = [];
  /** Null until a job has run. */
  private status: { text: string; state: string } | null = null;

  /** Attaches the log and the status elements and fills them (null detaches; empty statuses are skipped). */
  attach(pre: HTMLElement | null, ...statuses: (HTMLElement | null)[]): void {
    this.pre = pre;
    this.statuses = statuses.filter((s): s is HTMLElement => s !== null);
    if (pre) {
      pre.replaceChildren(...this.lines.map(lineElement));
      pre.scrollTop = pre.scrollHeight;
    }
    this.showStatus();
  }

  /** The lines kept, attached or not. */
  text(): string {
    return this.lines.map((l) => `${l.text}\n`).join("");
  }

  start(title: string): void {
    this.pre?.replaceChildren();
    this.lines = [];
    this.setStatus(`${title}: running`, "running");
  }

  append(text: string, stream: LogLine["stream"] = "info"): void {
    const line: LogLine = { text, stream };
    this.lines.push(line);
    const full = this.lines.length > JOB_LOG_LINES;
    if (full) {
      this.lines.shift();
    }
    const pre = this.pre;
    if (pre) {
      if (full) {
        pre.firstChild?.remove();
      }
      pre.appendChild(lineElement(line));
      pre.scrollTop = pre.scrollHeight;
    }
  }

  event(title: string, ev: JobEvent): void {
    if (ev.kind === "log") {
      this.append(ev.line, ev.stream);
      return;
    }
    if (ev.kind === "autoPhase") {
      return; // its log line is already shown; the panel and the row take the value (RunJobOptions.onEvent)
    }
    this.append(`[${describeJobEvent(ev)}]`);
    if (ev.kind !== "started") {
      const ok = ev.kind === "finished" && ev.exitCode === 0;
      this.setStatus(`${title}: ${describeJobEvent(ev)}`, ok ? "finished" : ev.kind === "finished" ? "failed" : ev.kind);
    }
  }

  error(title: string, message: string): void {
    this.append(message, "stderr");
    this.setStatus(`${title}: ${message}`, "failed");
  }

  private setStatus(text: string, state: string): void {
    this.status = { text, state };
    this.showStatus();
  }

  private showStatus(): void {
    if (!this.status) {
      return;
    }
    const { text, state } = this.status;
    for (const el of this.statuses) {
      el.textContent = text;
      el.dataset.state = state;
      el.style.color = STATE_COLOR[state] ?? "";
    }
  }
}

export interface JobLogPanelProps {
  logRef: Ref<HTMLPreElement>;
  statusRef: Ref<HTMLSpanElement>;
}

/** The Job log dock tab: the last job's status, then its output. Both are written by {@link JobLog}. */
export function JobLogPanel({ logRef, statusRef }: JobLogPanelProps) {
  return (
    <section aria-label="Job log panel" style={styles.panel}>
      <header style={styles.header}>
        <strong>Job</strong>
        <span ref={statusRef} data-testid="spex-job-log-status" style={styles.status}>
          No job has run yet
        </span>
      </header>
      <pre ref={logRef} data-testid="spex-job-log" aria-label="Job log" style={styles.log} />
    </section>
  );
}

const styles = {
  panel: { display: "flex", flexDirection: "column", gap: space.sm, flex: 1, minHeight: 0 },
  header: { display: "flex", alignItems: "center", gap: space.md, fontSize: font.size.lg },
  status: { color: color.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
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
