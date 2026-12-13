// JobLog: streams job events into a <pre> without React (a busy nmrPipe run
// can print thousands of lines; each one is a DOM append, not a render).

import type { JobEvent } from "@spex/protocol";

/** Lines kept in the panel; older ones are dropped. */
export const JOB_LOG_LINES = 2000;

export function describeJobEvent(ev: JobEvent): string {
  switch (ev.kind) {
    case "started":
      return "started";
    case "log":
      return ev.line;
    case "finished":
      return ev.exitCode === 0 ? "finished" : `finished with exit code ${ev.exitCode}`;
    case "failed":
      return `failed: ${ev.message}`;
    case "cancelled":
      return "cancelled";
  }
}

export class JobLog {
  private pre: HTMLElement | null = null;
  private status: HTMLElement | null = null;
  private lines = 0;

  /** Attaches the panel's elements (null detaches). */
  attach(pre: HTMLElement | null, status: HTMLElement | null): void {
    this.pre = pre;
    this.status = status;
  }

  start(title: string): void {
    if (this.pre) {
      this.pre.textContent = "";
    }
    this.lines = 0;
    this.setStatus(`${title}: running`, "running");
  }

  append(text: string, stream: "stdout" | "stderr" | "info" = "info"): void {
    const pre = this.pre;
    if (!pre) {
      return;
    }
    const line = document.createElement("span");
    line.dataset.stream = stream;
    line.textContent = `${text}\n`;
    if (stream === "stderr") {
      line.style.color = "#f0883e";
    } else if (stream === "info") {
      line.style.opacity = "0.7";
    }
    pre.appendChild(line);
    if (++this.lines > JOB_LOG_LINES) {
      pre.firstChild?.remove();
      this.lines--;
    }
    pre.scrollTop = pre.scrollHeight;
  }

  event(title: string, ev: JobEvent): void {
    if (ev.kind === "log") {
      this.append(ev.line, ev.stream);
      return;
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
    if (this.status) {
      this.status.textContent = text;
      this.status.dataset.state = state;
    }
  }
}
