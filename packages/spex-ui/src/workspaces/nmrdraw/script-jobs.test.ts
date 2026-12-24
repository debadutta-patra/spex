import type { JobEvent, SpectrumDataProvider } from "@spex/protocol";
import { describe, expect, it, vi } from "vitest";

import { createSpexStore } from "../../state/store";
import { JOB_LOG_LINES } from "./job-log";
import { ScriptJobs } from "./script-jobs";

/** Jobs that print and end by hand. */
function manual() {
  const started: { emit(ev: JobEvent): void; cancel: ReturnType<typeof vi.fn> }[] = [];
  const runJob = vi.fn(async (_req: unknown, onEvent: (ev: JobEvent) => void) => {
    let end!: (ev: JobEvent) => void;
    const done = new Promise<JobEvent>((resolve) => (end = resolve));
    const emit = (ev: JobEvent) => {
      onEvent(ev);
      if (ev.kind !== "log" && ev.kind !== "started") {
        end(ev);
      }
    };
    const cancel = vi.fn(async () => emit({ kind: "cancelled" }));
    started.push({ emit, cancel });
    emit({ kind: "started" });
    return { job: {}, cancel, done };
  });
  return { p: { runJob } as unknown as SpectrumDataProvider, started };
}
const line = (text: string): JobEvent => ({ kind: "log", stream: "stdout", line: text });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ScriptJobs", () => {
  it("is one per store, and keeps the output with nothing attached", async () => {
    const store = createSpexStore();
    const jobs = ScriptJobs.of(store);
    expect(ScriptJobs.of(store)).toBe(jobs);
    expect(ScriptJobs.of(createSpexStore())).not.toBe(jobs);

    const { p, started } = manual();
    const last = jobs.run(p, "a.com", { scriptPath: "d/a.com" });
    expect(jobs.active && jobs.running("d/a.com")).toBe(true);
    expect(jobs.running("d/b.com")).toBe(false);
    await settled();
    started[0]!.emit(line("one"));
    started[0]!.emit({ kind: "finished", exitCode: 0 });
    expect(await last).toEqual({ kind: "finished", exitCode: 0 });
    expect(jobs.active).toBe(false);
    expect(jobs.log.text()).toBe("[started]\none\n[finished]\n");
  });

  it("cancels the job started last, then the one before", async () => {
    const jobs = new ScriptJobs();
    const { p, started } = manual();
    const script = jobs.run(p, "a.com", { scriptPath: "a.com" });
    const trial = jobs.run(p, "Trial", { text: "x", cwd: "." });
    await settled();
    jobs.cancel();
    expect(await trial).toEqual({ kind: "cancelled" });
    expect(started[0]!.cancel).not.toHaveBeenCalled();
    expect(jobs.running("a.com")).toBe(true);
    jobs.cancel();
    expect(await script).toEqual({ kind: "cancelled" });
    jobs.cancel();
    expect(started.map((s) => s.cancel.mock.calls.length)).toEqual([1, 1]);
  });

  it("cancels a job the backend is still starting", async () => {
    const jobs = new ScriptJobs();
    const { p, started } = manual();
    const last = jobs.run(p, "a.com", { scriptPath: "a.com" });
    jobs.cancel();
    expect(await last).toEqual({ kind: "cancelled" });
    expect(started[0]!.cancel).toHaveBeenCalledOnce();
  });

  it("cancels the job of one script and tells when jobs start and end", async () => {
    const jobs = new ScriptJobs();
    const { p, started } = manual();
    const seen: boolean[] = [];
    const stop = jobs.subscribe(() => seen.push(jobs.running("a.com")));
    const a = jobs.run(p, "a.com", { scriptPath: "a.com" });
    void jobs.run(p, "b.com", { scriptPath: "b.com" });
    await vi.waitFor(() => expect(started).toHaveLength(2));
    jobs.cancel("a.com");
    expect(await a).toEqual({ kind: "cancelled" });
    expect(started.map((s) => s.cancel.mock.calls.length)).toEqual([1, 0]);
    expect([seen[0], jobs.running("a.com"), jobs.running("b.com")]).toEqual([true, false, true]);
    expect(seen.at(-1)).toBe(false);
    stop();
  });

  it("knows how the last run of a script file ended, until the file is written again", async () => {
    const jobs = new ScriptJobs();
    const { p, started } = manual();
    const run = async (end: JobEvent, meanwhile = () => {}) => {
      const last = jobs.run(p, "a.com", { scriptPath: "a.com" });
      expect(jobs.lastRun("a.com")).toBe("running");
      await settled();
      meanwhile();
      started.at(-1)!.emit(end);
      await last;
      return jobs.lastRun("a.com");
    };
    expect(jobs.lastRun("a.com")).toBe("unknown");
    expect(await run({ kind: "finished", exitCode: 0 })).toBe("finished");
    jobs.written("a.com");
    expect(jobs.lastRun("a.com")).toBe("notRun");
    expect(await run({ kind: "finished", exitCode: 1 })).toBe("failed");
    expect(await run({ kind: "cancelled" })).toBe("cancelled");
    // Written while it ran: what ran is not what the file holds.
    expect(await run({ kind: "finished", exitCode: 0 }, () => jobs.written("a.com"))).toBe("notRun");
    expect(jobs.lastRun("b.com")).toBe("unknown");
  });

  it("shows a stage as one line that counts on, and keeps the printed lines", async () => {
    const jobs = new ScriptJobs();
    const { p, started } = manual();
    const last = jobs.run(p, "a.com", { scriptPath: "a.com" });
    await settled();
    const { emit } = started[0]!;
    emit({ kind: "progress", line: "FT  1 of 32  1H " });
    emit({ kind: "progress", line: "FT  16 of 32  1H " });
    emit({ kind: "progress", line: "PS  1 of 32  1H " });
    expect(jobs.log.shortText()).toBe("[started]\nFT (1H): 16/32\nPS (1H): 1/32\n");
    emit({ kind: "log", stream: "stderr", line: "FT  32 of 32  1H " });
    emit(line("a warning"));
    emit({ kind: "finished", exitCode: 0 });
    await last;
    expect(jobs.log.shortText()).toBe("[started]\nFT (1H): 32/32\nPS (1H): 1/32\na warning\n[finished]\n");
    expect(jobs.log.text()).toBe("[started]\nFT  32 of 32  1H \na warning\n[finished]\n");
  });

  it("logs why a job did not start, and drops the oldest lines", async () => {
    const jobs = new ScriptJobs();
    const p = { runJob: vi.fn(async () => Promise.reject(new Error("no NMRPipe"))) } as unknown as SpectrumDataProvider;
    expect(await jobs.run(p, "a.com", { scriptPath: "a.com" })).toBeNull();
    expect(jobs.active).toBe(false);
    expect(jobs.lastRun("a.com")).toBe("failed");
    expect(jobs.log.text()).toBe("no NMRPipe\n");
    for (let i = 0; i < JOB_LOG_LINES; i++) {
      jobs.log.append(String(i));
    }
    const kept = jobs.log.text().trimEnd().split("\n");
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([JOB_LOG_LINES, "0", String(JOB_LOG_LINES - 1)]);
  });
});
