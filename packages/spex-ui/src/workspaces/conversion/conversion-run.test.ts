import type { JobEvent, SpectrumDataProvider } from "@spex/protocol";
import { describe, expect, it, vi } from "vitest";

import { createSpexStore } from "../../state/store";
import { ConversionRun } from "./conversion-run";
import { bruker2dSpec } from "./fixtures.test-util";

/** Conversions whose job starts and ends by hand. */
function manual() {
  let begin!: () => void;
  const mayStart = new Promise<void>((resolve) => (begin = resolve));
  let emit!: (ev: JobEvent) => void;
  const cancel = vi.fn(async () => emit({ kind: "cancelled" }));
  const provider = {
    emitFidCom: vi.fn(async () => "fid.com\n"),
    writeComScript: vi.fn(async (_path: string, text: string) => {
      await mayStart;
      return { text, psStages: [] };
    }),
    runJob: vi.fn(async (_req: unknown, onEvent: (ev: JobEvent) => void) => {
      const done = new Promise<JobEvent>((resolve) => {
        emit = (ev) => {
          onEvent(ev);
          if (ev.kind !== "log") {
            resolve(ev);
          }
        };
      });
      return { job: {}, cancel, done };
    }),
  } as unknown as SpectrumDataProvider;
  return { provider, begin: () => begin(), emit: (ev: JobEvent) => emit(ev), cancel };
}
const options = () => ({ dir: "d", scriptName: "fid.com", spec: bruker2dSpec() });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ConversionRun", () => {
  it("knows the scripts it wrote, and tells the Spectrum view of them", async () => {
    const written = vi.fn();
    const run = new ConversionRun({ written });
    const m = manual();
    const ended = run.start(m.provider, options());
    m.begin();
    await settled();
    m.emit({ kind: "finished", exitCode: 1 });
    await ended;
    expect(written.mock.calls).toEqual([["d/fid.com"]]);
    expect(run.isOwn("d/fid.com", "fid.com\n")).toBe(true);
    expect(run.isOwn("d/fid.com", "edited\n")).toBe(false);
    expect(run.isOwn("d/other.com", "fid.com\n")).toBe(false);
  });

  it("is one per store, and ends with its log and result with nothing listening", async () => {
    const store = createSpexStore();
    const run = ConversionRun.of(store);
    expect(ConversionRun.of(store)).toBe(run);
    const m = manual();
    const ended = run.start(m.provider, options());
    expect(run.get().status).toEqual({ kind: "running" });
    // One at a time, and a scan that ends late does not hide the run.
    await run.start(m.provider, options());
    run.clear();
    expect(run.get().status).toEqual({ kind: "running" });
    m.begin();
    await settled();
    m.emit({ kind: "log", stream: "stdout", line: "one" });
    m.emit({ kind: "log", stream: "stderr", line: "two" });
    m.emit({ kind: "finished", exitCode: 0 });
    await ended;
    expect(m.provider.runJob).toHaveBeenCalledOnce();
    expect(run.log.text()).toBe("one\n! two\n[exit 0]\n");
    expect(run.get()).toEqual({ status: { kind: "finished", outputPath: "d/test.fid" }, ended: 1, requested: null });
    run.clear();
    expect(run.get()).toEqual({ status: { kind: "idle" }, ended: 1, requested: null });
  });

  it("cancels a running job, and one that has yet to start", async () => {
    for (const early of [false, true]) {
      const run = new ConversionRun({ written: () => undefined });
      const m = manual();
      const ended = run.start(m.provider, options());
      if (early) {
        run.cancel();
      }
      m.begin();
      await settled();
      if (!early) {
        run.cancel();
      }
      await ended;
      expect(m.cancel).toHaveBeenCalledOnce();
      expect(run.get().status).toEqual({ kind: "cancelled" });
      expect(run.log.text()).toBe("[cancelled]\n");
    }
  });

  it("scans the initial directory once", () => {
    const run = new ConversionRun({ written: () => undefined });
    expect(["a", "a", "b", "b"].map((d) => run.takeInitialDir(d))).toEqual([true, false, true, false]);
  });

  it("hands on the folder asked for once, the last of several, and the same one again", () => {
    const run = new ConversionRun({ written: () => undefined });
    expect(run.takeRequestedDir()).toBeNull();
    run.requestDir("a");
    run.requestDir("b");
    expect([run.takeRequestedDir(), run.takeRequestedDir()]).toEqual(["b", null]);
    run.requestDir("b");
    expect(run.get().requested).toBe("b");
    expect(run.takeRequestedDir()).toBe("b");
  });
});
