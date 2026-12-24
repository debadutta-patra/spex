import type { ComScript, ConversionSpec, JobEvent, JobHandle, JobRequest, SpectrumDataProvider } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { bruker2dSpec } from "./fixtures.test-util";
import { conversionRunPaths, dataFolder, needsNusExpansion, readScriptOnDisk, writeAndRun } from "./run";

/** A provider that records conversion calls and replays `events` for every job. */
function fakeProvider(events: JobEvent[], opts: { writeFails?: boolean } = {}) {
  const calls: string[] = [];
  const files = new Map<string, string>();
  const provider = {
    async emitFidCom(spec: ConversionSpec) {
      calls.push(`emit ${spec.output}`);
      return `fid.com for ${spec.output}\n`;
    },
    async expandNus(dir: string, spec: ConversionSpec) {
      calls.push(`expand ${dir} ${spec.input}`);
      return "ser_full";
    },
    async writeNusMask(dir: string, spec: ConversionSpec) {
      calls.push(`mask ${dir} ${spec.output}`);
      return "./mask.fid";
    },
    async writeComScript(path: string, text: string): Promise<ComScript> {
      calls.push(`write ${path}`);
      if (opts.writeFails) {
        throw new Error("403: path outside the workspace roots");
      }
      files.set(path, text);
      return { text, psStages: [] };
    },
    async readComScript(path: string): Promise<ComScript> {
      const text = files.get(path);
      if (text === undefined) {
        throw new Error("404");
      }
      return { text, psStages: [] };
    },
    async runJob(req: JobRequest, onEvent: (ev: JobEvent) => void): Promise<JobHandle> {
      calls.push(`run ${"scriptPath" in req ? req.scriptPath : "text"}`);
      for (const ev of events) {
        onEvent(ev);
      }
      const job = {
        id: "j1",
        state: "running" as const,
        scriptPath: null,
        cwd: "",
        outputs: [],
        startedMs: 0,
        finishedMs: null,
        exitCode: null,
        message: null,
      };
      return { job, cancel: async () => job, done: Promise.resolve(events.at(-1)!) };
    },
  } as unknown as SpectrumDataProvider;
  return { provider, calls, files };
}

describe("conversionRunPaths", () => {
  it("puts the script and output next to the data", () => {
    expect(conversionRunPaths("bruker_2d", "fid.com", bruker2dSpec())).toEqual({
      scriptPath: "bruker_2d/fid.com",
      outputPath: "bruker_2d/test.fid",
    });
  });
});

describe("dataFolder", () => {
  it("is the folder of a JEOL file that was named itself", () => {
    const delta: ConversionSpec = { ...bruker2dSpec(), vendor: "delta", input: "./hsqc.jdf", options: { vendor: "delta", digitalFilter: true } };
    expect(dataFolder("data/hsqc.jdf", delta)).toBe("data");
    expect(dataFolder("data", delta)).toBe("data");
    expect(dataFolder("bruker/ser", bruker2dSpec())).toBe("bruker/ser");
  });
});

describe("writeAndRun", () => {
  it("emits, writes, runs and reports the output", async () => {
    const seen: string[] = [];
    const { provider, calls, files } = fakeProvider([
      { kind: "started" },
      { kind: "log", stream: "stdout", line: "bruk2pipe ..." },
      { kind: "finished", exitCode: 0 },
    ]);
    let handle: JobHandle | null = null;
    const result = await writeAndRun(provider, {
      dir: "bruker_2d",
      scriptName: "fid.com",
      spec: bruker2dSpec(),
      onEvent: (ev) => seen.push(ev.kind),
      onStarted: (h) => (handle = h),
    });
    expect(result).toEqual({ kind: "finished", outputPath: "bruker_2d/test.fid", scriptText: "fid.com for ./test.fid\n", written: true });
    expect(calls).toEqual(["emit ./test.fid", "write bruker_2d/fid.com", "run bruker_2d/fid.com"]);
    expect(seen).toEqual(["started", "log", "finished"]);
    expect(handle).not.toBeNull();
    expect(await readScriptOnDisk(provider, "bruker_2d/fid.com")).toBe(files.get("bruker_2d/fid.com"));
  });

  it("expands NUS data into ser_full before running", async () => {
    const { provider, calls } = fakeProvider([{ kind: "started" }, { kind: "finished", exitCode: 0 }]);
    const spec = { ...bruker2dSpec(), input: "./ser_full", nus: { rows: [[0], [3]] } };
    expect(needsNusExpansion(spec)).toBe(true);
    expect(needsNusExpansion({ ...spec, input: "./ser" })).toBe(false);
    expect(needsNusExpansion(bruker2dSpec())).toBe(false);
    const result = await writeAndRun(provider, { dir: "nus", scriptName: "fid.com", spec });
    expect(calls).toEqual([
      "emit ./test.fid",
      "write nus/fid.com",
      "expand nus ./ser_full",
      "run nus/fid.com",
      "mask nus ./test.fid",
    ]);
    expect(result).toMatchObject({ kind: "finished", outputPath: "nus/test.fid", maskPath: "nus/mask.fid" });
    // No mask when the conversion fails.
    const failed = fakeProvider([{ kind: "started" }, { kind: "finished", exitCode: 1 }]);
    await writeAndRun(failed.provider, { dir: "nus", scriptName: "fid.com", spec });
    expect(failed.calls.some((c) => c.startsWith("mask"))).toBe(false);
  });

  it("reports non-zero exits, failures and cancellation", async () => {
    const run = (events: JobEvent[]) =>
      writeAndRun(fakeProvider(events).provider, { dir: "d", scriptName: "fid.com", spec: bruker2dSpec() });
    expect(await run([{ kind: "started" }, { kind: "finished", exitCode: 1 }])).toMatchObject({
      kind: "failed",
      message: "fid.com exited with status 1",
    });
    expect(await run([{ kind: "failed", message: "csh not found" }])).toMatchObject({
      kind: "failed",
      message: "csh not found",
    });
    expect(await run([{ kind: "started" }, { kind: "cancelled" }])).toMatchObject({ kind: "cancelled" });
  });

  it("turns a failed write into a failed result without running", async () => {
    const { provider, calls } = fakeProvider([{ kind: "finished", exitCode: 0 }], { writeFails: true });
    const result = await writeAndRun(provider, { dir: "d", scriptName: "fid.com", spec: bruker2dSpec() });
    expect(result).toMatchObject({ kind: "failed", message: "403: path outside the workspace roots", written: false });
    expect(calls).toEqual(["emit ./test.fid", "write d/fid.com"]);
  });

  it("readScriptOnDisk is null when there is no script", async () => {
    expect(await readScriptOnDisk(fakeProvider([]).provider, "nope/fid.com")).toBeNull();
  });
});
