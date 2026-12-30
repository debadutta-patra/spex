import { describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  decodeTauriPlaneFrame,
  type ConversionSpec,
  type HealthResponse,
  type JobInfo,
  type JobUpdate,
  type ProcParams,
  type ProcParmLoaded,
  type ProcParmReadRequest,
  type ProcParmWriteRequest,
  type ProjectionsRequest,
  type ProjectionsWritten,
  type ExtractRequest,
  type ExtractWritten,
  type Proc1dRequest,
  type Proc1dScript,
  type QuantPlan,
  type QuantRequest,
  type ProcessingDefaults,
  type SpectrumMetadata,
} from "./index";
import type { commands, SpectrumMetadata_Serialize as TauriSpectrumMetadata } from "./generated/tauri";
import {
  TauriCommandError,
  TauriDataProvider,
  toConversionSpec,
  toJobUpdate,
  toSpectrumMetadata,
  type TauriCommands,
  type TauriEvents,
} from "./tauri";

/** Builds a §3.1 frame: u32 width, u32 height, f32 noise, u32 flags, then f32 values. */
function frame(width: number, height: number, noise: number, flags: number, values: number[]) {
  const buffer = new ArrayBuffer(16 + values.length * 4);
  const view = new DataView(buffer);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  view.setFloat32(8, noise, true);
  view.setUint32(12, flags, true);
  values.forEach((v, i) => view.setFloat32(16 + i * 4, v, true));
  return buffer;
}

const META: TauriSpectrumMetadata = {
  id: "s1",
  path: "/data/2d_real.ft2",
  dims: 2,
  axes: [
    { label: "HN", size: 128, swHz: 4800, origHz: 4800.78, obsMhz: 800.13, complex: false, domain: "freq" },
    { label: "N15", size: 64, swHz: 2400, origHz: 8513.4, obsMhz: 81.08, complex: false, domain: "freq" },
  ],
  fileTemplate: null,
  dataRange: { min: -1, max: 2 },
  noiseMad: null,
};

const JOB = { id: "j1", state: "running", cwd: "/d", outputs: ["a.ft2"], startedMs: 1 } as unknown as JobInfo;

/** Fake commands: every command records its arguments. */
function fakeCommands(overrides: Partial<Record<keyof TauriCommands, (...a: never[]) => unknown>> = {}) {
  const calls: [string, unknown[]][] = [];
  const base: Record<string, (...a: never[]) => unknown> = {
    spexHealth: () => ({ status: "ok", version: "0.1.0", jobsUnsupported: null }),
    spexOpenSpectrum: () => META,
    spexGetSpectrum: () => META,
    spexCloseSpectrum: () => null,
    spexGetPlane: () => frame(2, 2, 0.25, 0, [0, 1, -1, 2.5]),
    spexGetSlice1d: () => frame(2, 1, 0, 1, [1, 2, 3, 4]),
    spexGetStrips: () => new Uint32Array([0]).buffer,
    spexStripsFromTable: () => new Uint32Array([0]).buffer,
    spexGetProjection: () => frame(2, 1, 0.1, 0, [1, 2]),
    spexPickPeaks: () => ({ remarks: [], data: [], vars: [], formats: [], rows: [] }),
    spexCenterPeak: () => ({
      dims: 2,
      axis: [33, 17, 1, 1],
      delta: [0, 0, 0, 0],
      ppm: [10.45, 126.74, 0, 0],
      widthPts: [4, 4, 0, 0],
      widthHz: [150, 150, 0, 0],
      height: 120,
      dheight: 0.5,
      volume: 3500,
    }),
    spexCalibrateSpectrum: () => ({ metadata: META, sethdrCommand: "sethdr 2d_real.ft2 -xORIG 4880.79", filesUpdated: 1 }),
    spexReadTab: () => ({ remarks: [], data: [], vars: [], formats: [], rows: [] }),
    spexWriteTab: () => ({ remarks: [], data: [], vars: [], formats: [], rows: [] }),
    spexReadCom: () => ({ text: "x", psStages: [] }),
    spexWriteCom: () => ({ text: "y", psStages: [] }),
    spexPatchComPs: () => ({ text: "z", diff: [], stagesPatched: 1 }),
    spexInspectConversion: () => ({ dims: [{ n: 2, t: 1, mode: "DQD", swHz: 1, obsMhz: 2, carPpm: 3, label: "H" }] }),
    spexConversionFileSize: () => ({ bytes: 32768 }),
    spexEmitFidCom: () => ({ text: "fid" }),
    spexExpandNus: () => ({ file: "ser_full" }),
    spexWriteNusMask: () => ({ file: "./mask.fid" }),
    spexProcessingDefaults: () => ({ params: { input: "test.fid" }, script: "nmrproc.com", notes: [] }),
    spexEmitProcScript: () => ({ text: "proc" }),
    spexParseProcScript: () => ({ params: null }),
    spexNusScript: () => ({
      nus: {
        method: "ist",
        ndim: 3,
        input: "fid/test%03d.fid",
        mask: "mask/test%03d.fid",
        sample: null,
        output: "ist/test%03d.ft3",
        extrapolate: true,
        axisArgs: [],
      },
      text: "nus",
      extrapArgs: [],
      available: false,
    }),
    spexReadProcParm: () => ({ params: { input: "test.fid" }, ftScript: null, notes: [], text: "t" }),
    spexWriteProcParm: () => ({ text: "t", notes: ["n"] }),
    spexWriteProjections: () => ({ files: [{ pair: "XZ", path: "ftproj/projXZ.dat" }] }),
    spexGetHeader: () => ({ text: "FILE: a" }),
    spexSpectrumVersions: () => [{ name: "smile", path: "57/smile/test%03d.ft3" }],
    spexExtract: () => ({ path: "ext.dat", dims: 2, width: 64, height: 8, complex: false }),
    spexQuant: () => ({ text: "t", cwd: "fit", outputs: ["fit/nlin.tab"] }),
    spexProc1d: () => ({ text: "t", cwd: ".", macroPath: "/m", input: "proc1D.dat", output: "proc1D.ft1" }),
    spexScriptTemplates: () => ({ menus: [], help: [{ name: "nmrPipe.FT", text: "FT" }] }),
    spexMacroHeader: () => ({ text: "set XP0 = 0" }),
    spexRunJob: () => JOB,
    spexCancelJob: () => ({ ...JOB, state: "cancelled" }),
    spexListJobs: () => [JOB],
    spexPickPath: () => "/picked",
    spexNmrpipeSettings: () => ({ nmrbase: null, bintype: null, problem: null, fromEnvironment: false, file: "/home/u/spex.toml" }),
    spexSetNmrpipeFolder: (folder: string) => ({
      nmrbase: folder,
      bintype: "linux239_64",
      problem: null,
      fromEnvironment: false,
      file: "/home/u/spex.toml",
    }),
    spexShowLog: () => null,
    spexWriteLog: () => null,
    ...overrides,
  };
  const commands = Object.fromEntries(
    Object.entries(base).map(([k, f]) => [
      k,
      async (...args: never[]) => {
        calls.push([k, args]);
        return f(...args);
      },
    ]),
  ) as unknown as TauriCommands;
  return { commands, calls };
}

/** Fake tauri-specta events with an `emit` for tests. */
function fakeEvents() {
  const listeners = new Map<string, Set<(e: { payload: unknown }) => void>>();
  const source = (name: string) => ({
    listen: async (cb: (e: { payload: unknown }) => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(cb);
      return () => listeners.get(name)!.delete(cb);
    },
  });
  const events = { spexJobEvent: source("job"), spexFileUpdated: source("file"), dragDrop: source("drop") } as unknown as TauriEvents;
  const emit = (name: "job" | "file" | "drop", payload: unknown) => listeners.get(name)?.forEach((cb) => cb({ payload }));
  const count = (name: "job" | "file" | "drop") => listeners.get(name)?.size ?? 0;
  return { events, emit, count };
}

describe("TauriDataProvider", () => {
  it("returns the backend health report", async () => {
    const provider = new TauriDataProvider({ commands: fakeCommands().commands });
    await expect(provider.health()).resolves.toEqual({ status: "ok", version: "0.1.0", jobsUnsupported: null });
  });

  it("opens a spectrum and passes metadata through", async () => {
    const provider = new TauriDataProvider({ commands: fakeCommands().commands });
    await expect(provider.openSpectrum("2d_real.ft2")).resolves.toEqual(META);
    await expect(provider.getSpectrum("s1")).resolves.toEqual(META);
  });

  it("rejects metadata with null (non-finite) calibration", async () => {
    const bad = { ...META, axes: [{ ...META.axes[0]!, swHz: null }] };
    const provider = new TauriDataProvider({ commands: fakeCommands({ spexOpenSpectrum: () => bad }).commands });
    await expect(provider.openSpectrum("x")).rejects.toThrow(/not finite/);
  });

  it("passes the header phase through, and rejects a null one", async () => {
    const phased = { ...META, axes: [{ ...META.axes[0]!, phase: { p0: -98, p1: 0 } }, ...META.axes.slice(1)] };
    const ok = new TauriDataProvider({ commands: fakeCommands({ spexOpenSpectrum: () => phased }).commands });
    await expect(ok.openSpectrum("x")).resolves.toEqual(phased);
    const bad = { ...META, axes: [{ ...META.axes[0]!, phase: { p0: null, p1: 0 } }] };
    const provider = new TauriDataProvider({ commands: fakeCommands({ spexOpenSpectrum: () => bad }).commands });
    await expect(provider.openSpectrum("x")).rejects.toThrow(/P0 is not finite/);
  });

  it("turns rejected invokes into errors", async () => {
    const { commands } = fakeCommands({
      spexGetSpectrum: () => {
        throw "unknown spectrum id: s9";
      },
    });
    const err = await new TauriDataProvider({ commands }).getSpectrum("s9").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TauriCommandError);
    expect((err as Error).message).toBe("unknown spectrum id: s9");
  });

  it("decodes plane and slice frames and passes requests through", async () => {
    const { commands, calls } = fakeCommands();
    const provider = new TauriDataProvider({ commands });
    const plane = await provider.fetchPlane("s1");
    expect(plane).toMatchObject({ width: 2, height: 2, noiseMad: 0.25, flags: 0 });
    expect(Array.from(plane.data)).toEqual([0, 1, -1, 2.5]);
    const req = { xAxis: 0, yAxis: 2, fixedIndices: [0, 3, 0, 0] };
    await provider.fetchPlane("s1", req);
    const slice = await provider.fetchSlice1D("s1", { axis: 0, coords: [0, 0, 0, 0], complex: true });
    expect(slice.flags).toBe(1);
    expect(Array.from(slice.data)).toEqual([1, 2, 3, 4]);
    await expect(provider.fetchStripsBatch("s1", [])).resolves.toEqual([]);
    expect(calls.slice(0, 2)).toEqual([
      ["spexGetPlane", ["s1", null]],
      ["spexGetPlane", ["s1", req]],
    ]);
  });

  it("sets the window title and quits through the native window", async () => {
    const { commands } = fakeCommands();
    const window = { setTitle: vi.fn(async () => undefined), close: vi.fn(async () => undefined) };
    const p = new TauriDataProvider({ commands, window });
    await p.setWindowTitle("2d_real.ft2 — spex");
    await p.quit();
    expect(window.setTitle).toHaveBeenCalledWith("2d_real.ft2 — spex");
    expect(window.close).toHaveBeenCalledOnce();
  });

  it("closes the window only when it may", async () => {
    const { commands } = fakeCommands();
    let request!: (ev: { preventDefault(): void }) => Promise<void>;
    const unlisten = vi.fn();
    const window = {
      setTitle: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      onCloseRequested: vi.fn(async (fn: typeof request) => {
        request = fn;
        return unlisten;
      }),
    };
    const p = new TauriDataProvider({ commands, window });
    const mayClose = vi.fn(async () => false);
    const stop = p.onCloseRequested(mayClose);
    await vi.waitFor(() => expect(window.onCloseRequested).toHaveBeenCalledOnce());
    const kept = async () => {
      const preventDefault = vi.fn();
      await request({ preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    expect(await kept()).toBe(true);
    mayClose.mockResolvedValueOnce(true);
    expect(await kept()).toBe(false);
    // A question that fails must not leave a window that never closes.
    mayClose.mockRejectedValueOnce(new Error("no dialog"));
    expect(await kept()).toBe(false);
    stop();
    expect(await kept()).toBe(false);
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
  });

  it("reports the paths of files dropped on the window", async () => {
    const ev = fakeEvents();
    const isFolder = (path: string) => path === "/data/hsqc";
    const commands = fakeCommands({
      spexDropped: (path: string) => {
        if (path === "/data/odd") {
          throw new Error("no answer");
        }
        return { file: isFolder(path) ? null : path, conversionDir: isFolder(path) ? path : null };
      },
    }).commands;
    const p = new TauriDataProvider({ commands, events: ev.events });
    const onDrop = vi.fn();
    const stop = p.onFilesDropped(onDrop);
    await vi.waitFor(() => expect(ev.count("drop")).toBe(1));
    ev.emit("drop", { paths: [] });
    expect(onDrop).not.toHaveBeenCalled();
    ev.emit("drop", { paths: ["/data/a.ft2", "/data/b.ft2"] });
    // The first of several; a folder is data to convert; without an answer it is a file.
    await vi.waitFor(() => expect(onDrop).toHaveBeenLastCalledWith({ file: "/data/a.ft2", conversionDir: null }));
    ev.emit("drop", { paths: ["/data/hsqc"] });
    await vi.waitFor(() => expect(onDrop).toHaveBeenLastCalledWith({ file: null, conversionDir: "/data/hsqc" }));
    ev.emit("drop", { paths: ["/data/odd"] });
    await vi.waitFor(() => expect(onDrop).toHaveBeenLastCalledWith({ file: "/data/odd", conversionDir: null }));
    expect(onDrop).toHaveBeenCalledTimes(3);
    // Of two at once the last counts, and none after the end.
    ev.emit("drop", { paths: ["/data/c.ft2"] });
    ev.emit("drop", { paths: ["/data/d.ft2"] });
    await vi.waitFor(() => expect(onDrop).toHaveBeenLastCalledWith({ file: "/data/d.ft2", conversionDir: null }));
    expect(onDrop).toHaveBeenCalledTimes(4);
    ev.emit("drop", { paths: ["/data/e.ft2"] });
    stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onDrop).toHaveBeenCalledTimes(4);
    await vi.waitFor(() => expect(ev.count("drop")).toBe(0));
  });

  it("passes on what the command line names", async () => {
    const start = { file: "/data/a.ft2", conversionDir: null };
    const p = new TauriDataProvider({ commands: fakeCommands({ spexStartRequest: () => start }).commands });
    await expect(p.startRequest()).resolves.toEqual(start);
  });

  it("maps files, conversion, jobs and the dialog onto commands", async () => {
    const { commands, calls } = fakeCommands();
    const p = new TauriDataProvider({ commands });
    await p.closeSpectrum("s1");
    await p.readGdbTable("a.tab");
    await p.writeGdbTable("a.tab", { remarks: [], data: [], vars: [], formats: [], rows: [] });
    await p.readComScript("x.com");
    await p.writeComScript("x.com", "text");
    await p.patchComPs({ path: "x.com", p0: 1, p1: 2, dim: 0 });
    const spec = await p.inspectConversionDir("bruker");
    expect(spec.dims[0]!.carPpm).toBe(3);
    await expect(p.conversionFileSize("bruker", "./ser")).resolves.toBe(32768);
    await expect(p.emitFidCom(spec)).resolves.toBe("fid");
    await expect(p.expandNus("nus", spec)).resolves.toBe("ser_full");
    await expect(p.writeNusMask("nus", spec)).resolves.toBe("./mask.fid");
    await expect(p.listJobs()).resolves.toEqual([JOB]);
    await expect(p.pickPath({ directory: true, start: "ft" })).resolves.toBe("/picked");
    await p.pickPath({ directory: false });
    expect(calls.map(([name]) => name)).toEqual([
      "spexCloseSpectrum",
      "spexReadTab",
      "spexWriteTab",
      "spexReadCom",
      "spexWriteCom",
      "spexPatchComPs",
      "spexInspectConversion",
      "spexConversionFileSize",
      "spexEmitFidCom",
      "spexExpandNus",
      "spexWriteNusMask",
      "spexListJobs",
      "spexPickPath",
      "spexPickPath",
    ]);
    expect(calls[4]![1]).toEqual(["x.com", "text"]);
    expect(calls[6]![1]).toEqual(["bruker", {}]);
    expect(calls[7]![1]).toEqual(["bruker", "./ser"]);
    expect(calls[9]![1]).toEqual(["nus", spec]);
    expect(calls[10]![1]).toEqual(["nus", spec]);
    expect(calls[12]![1]).toEqual([true, "ft"]);
    expect(calls[13]![1]).toEqual([false, null]);
  });

  it("asks for the NMRPipe folder and sets it", async () => {
    const { commands, calls } = fakeCommands({
      spexSetNmrpipeFolder: (folder: string) => {
        if (!folder) {
          throw "no 64-bit NMRPipe in /tmp";
        }
        return { nmrbase: folder, bintype: "linux239_64", problem: null, fromEnvironment: false, file: null };
      },
    });
    const p = new TauriDataProvider({ commands });
    await expect(p.nmrPipeSettings()).resolves.toMatchObject({ nmrbase: null, file: "/home/u/spex.toml" });
    await expect(p.setNmrPipeFolder("/opt/nmr")).resolves.toMatchObject({ nmrbase: "/opt/nmr", bintype: "linux239_64" });
    await expect(p.setNmrPipeFolder("")).rejects.toThrow("no 64-bit NMRPipe");
    expect(calls).toEqual([
      ["spexNmrpipeSettings", []],
      ["spexSetNmrpipeFolder", ["/opt/nmr"]],
      ["spexSetNmrpipeFolder", [""]],
    ]);
  });

  it("describes the computer", async () => {
    const details = { system: "Ubuntu 24.04, x86_64", webView: "2.48", appImage: false, nmrPipe: "no folder chosen" };
    const { commands } = fakeCommands({ spexSystemDetails: () => details });
    await expect(new TauriDataProvider({ commands }).systemDetails()).resolves.toEqual(details);
  });

  it("writes to the log file", async () => {
    const { commands, calls } = fakeCommands();
    const p = new TauriDataProvider({ commands });
    await p.writeLog("info", "graphics: x");
    await p.writeLog("error", "broken", "at App");
    expect(calls).toEqual([
      ["spexWriteLog", ["info", "graphics: x", ""]],
      ["spexWriteLog", ["error", "broken", "at App"]],
    ]);
  });

  it("shows the log file, or says why not", async () => {
    const { commands, calls } = fakeCommands();
    await new TauriDataProvider({ commands }).showLogFile();
    expect(calls).toEqual([["spexShowLog", []]]);
    const failing = fakeCommands({
      spexShowLog: () => {
        throw "There is no log file";
      },
    });
    await expect(new TauriDataProvider({ commands: failing.commands }).showLogFile()).rejects.toThrow("There is no log file");
  });

  it("maps processing defaults, emit and parse onto commands", async () => {
    const { commands, calls } = fakeCommands();
    const p = new TauriDataProvider({ commands });
    const d = await p.processingDefaults("test.fid");
    expect(d.script).toBe("nmrproc.com");
    await expect(p.emitProcScript(d.params)).resolves.toBe("proc");
    await expect(p.parseProcScript("hand edited")).resolves.toBeNull();
    await p.processingDefaults("fid/test%03d.fid", "proc.com");
    await p.processingDefaults("fid/test%03d.fid", undefined, true);
    await expect(p.readProcParm({ path: "procParm.txt", fid: "test.fid", script: null })).resolves.toMatchObject({
      ftScript: null,
    });
    await expect(
      p.writeProcParm({ path: "procParm.txt", fid: "test.fid", params: d.params, ftScript: "nmrproc.com" }),
    ).resolves.toEqual({ text: "t", notes: ["n"] });
    await expect(p.writeProjections({ input: "ft/test%03d.ft3", outDir: "ftproj", mode: "sum" })).resolves.toEqual({
      files: [{ pair: "XZ", path: "ftproj/projXZ.dat" }],
    });
    await expect(p.headerText("s1")).resolves.toBe("FILE: a");
    await expect(p.spectrumVersions("s1")).resolves.toEqual([{ name: "smile", path: "57/smile/test%03d.ft3" }]);
    await expect(p.extract({ input: "a.ft3", output: "ext.dat", axes: [0, 2], coords: [0, 5] })).resolves.toMatchObject({
      height: 8,
    });
    await expect(p.proc1d({ input: "test.fid", axis: 0, coords: [0, 16], p0: [-98] })).resolves.toMatchObject({
      output: "proc1D.ft1",
    });
    await expect(p.scriptTemplates()).resolves.toMatchObject({ help: [{ name: "nmrPipe.FT" }] });
    const header = { p0: [1], p1: [], input: "test.fid", output: "test.ft2" };
    await expect(p.macroHeader(header)).resolves.toBe("set XP0 = 0");
    const quant = { kind: "ipap" as const, inPhase: "ip.ft2", antiPhase: "ap.ft2", outDir: "fit" };
    await expect(p.quantPlan(quant)).resolves.toMatchObject({ cwd: "fit" });
    expect(calls).toEqual([
      ["spexProcessingDefaults", [{ fid: "test.fid", script: null }]],
      ["spexEmitProcScript", [{ input: "test.fid" }]],
      ["spexParseProcScript", ["hand edited"]],
      ["spexProcessingDefaults", [{ fid: "fid/test%03d.fid", script: "proc.com" }]],
      ["spexProcessingDefaults", [{ fid: "fid/test%03d.fid", script: null, pseudo3d: true }]],
      ["spexReadProcParm", [{ path: "procParm.txt", fid: "test.fid", script: null }]],
      [
        "spexWriteProcParm",
        [{ path: "procParm.txt", fid: "test.fid", params: { input: "test.fid" }, ftScript: "nmrproc.com" }],
      ],
      ["spexWriteProjections", [{ input: "ft/test%03d.ft3", outDir: "ftproj", mode: "sum" }]],
      ["spexGetHeader", ["s1"]],
      ["spexSpectrumVersions", ["s1"]],
      ["spexExtract", [{ input: "a.ft3", output: "ext.dat", axes: [0, 2], coords: [0, 5] }]],
      ["spexProc1d", [{ input: "test.fid", axis: 0, coords: [0, 16], p0: [-98] }]],
      ["spexScriptTemplates", []],
      ["spexMacroHeader", [header]],
      ["spexQuant", [quant]],
    ]);
  });

  it("maps the NUS script onto its command and parse's nus field", async () => {
    const { commands, calls } = fakeCommands();
    const p = new TauriDataProvider({ commands });
    const req = { fid: "fid/test%03d.fid", script: null, params: { input: "fid/test%03d.fid" } as ProcParams };
    const plan = await p.nusScript({ ...req, method: "ist", extrapolate: true, mask: null, sample: null, output: null });
    expect(plan.nus.output).toBe("ist/test%03d.ft3");
    await expect(p.parseNusScript("hand edited")).resolves.toBeNull();
    expect(calls.map((c) => c[0])).toEqual(["spexNusScript", "spexParseProcScript"]);
  });

  it("resamples NUS data through spex_resample_nus", async () => {
    const out = { output: "nus.fid", mask: "mask.fid", schedule: "nuslist_us", scheduleWritten: true, sampled: 128, increments: 256, scheduleText: "    0\n" };
    const { commands, calls } = fakeCommands({ spexResampleNus: () => out });
    const p = new TauriDataProvider({ commands });
    const req = { dir: "hsqc", input: "test.fid", schedule: "nuslist_us", pattern: { kind: "every" as const, step: 2, offset: 0 } };
    await expect(p.resampleNus(req)).resolves.toEqual(out);
    expect(calls).toEqual([["spexResampleNus", [req]]]);
  });

  it("runs a job, delivering events emitted before the command returned", async () => {
    const ev = fakeEvents();
    const { commands } = fakeCommands({
      spexRunJob: () => {
        ev.emit("job", { jobId: "j1", event: { kind: "started" } });
        return JOB;
      },
    });
    const p = new TauriDataProvider({ commands, events: ev.events });
    const seen = vi.fn();
    const handle = await p.runJob({ scriptPath: "nmrproc.com" }, seen);
    ev.emit("job", { jobId: "other", event: { kind: "started" } });
    ev.emit("job", { jobId: "j1", event: { kind: "autoPhase", p0: -98 } });
    ev.emit("job", { jobId: "j1", event: { kind: "cancelled" } });
    await expect(handle.done).resolves.toEqual({ kind: "cancelled" });
    expect(seen.mock.calls.map((c) => c[0])).toEqual([
      { kind: "started" },
      { kind: "autoPhase", p0: -98 },
      { kind: "cancelled" },
    ]);
    await expect(handle.cancel()).resolves.toMatchObject({ state: "cancelled" });
    await Promise.resolve();
    expect(ev.count("job")).toBe(0);
  });

  it("subscribes to file updates until unsubscribed", async () => {
    const ev = fakeEvents();
    const p = new TauriDataProvider({ commands: fakeCommands().commands, events: ev.events });
    const seen = vi.fn();
    const stop = p.subscribeFileChanges(seen);
    await new Promise((r) => setTimeout(r, 0));
    const update = { path: "a.ft2", mtimeMs: 1, byteLen: 2, spectrumIds: ["s1"] };
    ev.emit("file", update);
    stop();
    ev.emit("file", update);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith(update);
    await new Promise((r) => setTimeout(r, 0));
    expect(ev.count("file")).toBe(0);
  });

  it("does not load @tauri-apps/api until a command runs", () => {
    expect(() => new TauriDataProvider()).not.toThrow();
  });
});

describe("decodeTauriPlaneFrame", () => {
  const bytes = new Uint8Array(frame(2, 1, 0, 0, [3, -4]));

  it("accepts the postMessage fallback's plain byte array", () => {
    expect(Array.from(decodeTauriPlaneFrame(Array.from(bytes)).data)).toEqual([3, -4]);
  });

  it("copies when a byte view starts at an unaligned offset", () => {
    const shifted = new Uint8Array(bytes.length + 1);
    shifted.set(bytes, 1);
    const plane = decodeTauriPlaneFrame(shifted.subarray(1));
    expect(Array.from(plane.data)).toEqual([3, -4]);
  });

  it("doubles the payload for complex-interleaved frames", () => {
    const plane = decodeTauriPlaneFrame(frame(1, 1, 0, 1, [1, -1]));
    expect(plane.flags).toBe(1);
    expect(Array.from(plane.data)).toEqual([1, -1]);
  });

  it("rejects truncated frames and non-binary payloads", () => {
    expect(() => decodeTauriPlaneFrame(new ArrayBuffer(8))).toThrow(/too short/);
    expect(() => decodeTauriPlaneFrame(frame(2, 2, 0, 0, [1]))).toThrow(/size mismatch/);
    expect(() => decodeTauriPlaneFrame("oops")).toThrow(/binary IPC payload/);
  });
});

describe("generated types", () => {
  it("give one HealthResponse shape across tauri-specta and OpenAPI", () => {
    type TauriHealth = Awaited<ReturnType<typeof commands.spexHealth>>;
    expectTypeOf<TauriHealth>().toEqualTypeOf<HealthResponse>();
  });

  it("give the same SpectrumMetadata fields, with specta's nullable floats", () => {
    type TauriMeta = Awaited<ReturnType<typeof commands.spexOpenSpectrum>>;
    expectTypeOf<TauriMeta>().toEqualTypeOf<TauriSpectrumMetadata>();
    // Every OpenAPI value is a valid Tauri value...
    expectTypeOf<SpectrumMetadata>().toExtend<TauriSpectrumMetadata>();
    // ...and toSpectrumMetadata narrows back exactly.
    expectTypeOf(toSpectrumMetadata).returns.toEqualTypeOf<SpectrumMetadata>();
    expectTypeOf<keyof TauriSpectrumMetadata["axes"][number]>().toEqualTypeOf<
      keyof SpectrumMetadata["axes"][number]
    >();
  });

  it("share the processing types with the OpenAPI shape", () => {
    type TauriDefaults = Awaited<ReturnType<typeof commands.spexProcessingDefaults>>;
    expectTypeOf<TauriDefaults>().toExtend<ProcessingDefaults>();
    expectTypeOf<ProcParams>().toExtend<Parameters<typeof commands.spexEmitProcScript>[0]>();
    type TauriParsed = Awaited<ReturnType<typeof commands.spexParseProcScript>>;
    expectTypeOf<TauriParsed["params"]>().toExtend<ProcParams | null>();
    type TauriLoaded = Awaited<ReturnType<typeof commands.spexReadProcParm>>;
    expectTypeOf<TauriLoaded>().toExtend<ProcParmLoaded>();
    expectTypeOf<ProcParmWriteRequest>().toExtend<Parameters<typeof commands.spexWriteProcParm>[0]>();
    expectTypeOf<ProcParmReadRequest>().toExtend<Parameters<typeof commands.spexReadProcParm>[0]>();
    expectTypeOf<ProjectionsRequest>().toExtend<Parameters<typeof commands.spexWriteProjections>[0]>();
    type TauriProjections = Awaited<ReturnType<typeof commands.spexWriteProjections>>;
    expectTypeOf<TauriProjections>().toExtend<ProjectionsWritten>();
    expectTypeOf<ExtractRequest>().toExtend<Parameters<typeof commands.spexExtract>[0]>();
    expectTypeOf<Awaited<ReturnType<typeof commands.spexExtract>>>().toExtend<ExtractWritten>();
    expectTypeOf<Proc1dRequest>().toExtend<Parameters<typeof commands.spexProc1d>[0]>();
    expectTypeOf<Awaited<ReturnType<typeof commands.spexProc1d>>>().toExtend<Proc1dScript>();
    expectTypeOf<QuantRequest>().toExtend<Parameters<typeof commands.spexQuant>[0]>();
    expectTypeOf<Awaited<ReturnType<typeof commands.spexQuant>>>().toExtend<QuantPlan>();
  });

  it("narrow job updates to the OpenAPI shape", () => {
    expectTypeOf(toJobUpdate).returns.toEqualTypeOf<JobUpdate>();
    expect(() => toJobUpdate({ jobId: "j1", event: { kind: "autoPhase", p0: null } })).toThrow(/not finite/);
    expect(toJobUpdate({ jobId: "j1", event: { kind: "istProgress", iteration: 3, threshold: 74.5 } })).toEqual({
      jobId: "j1",
      event: { kind: "istProgress", iteration: 3, threshold: 74.5 },
    });
    expect(() =>
      toJobUpdate({ jobId: "j1", event: { kind: "istProgress", iteration: 3, threshold: null } }),
    ).toThrow(/not finite/);
  });

  it("narrow conversion specs to the OpenAPI shape", () => {
    expectTypeOf(toConversionSpec).returns.toEqualTypeOf<ConversionSpec>();
    expectTypeOf<ConversionSpec>().toExtend<Parameters<typeof commands.spexEmitFidCom>[0]>();
  });

  it("refuses a number of an interleaved experiment that is not one", () => {
    const interleave = { names: ["A", "B"], order: "inner", rows: 8, output: "custom", coefficients: [[1, 0.5]], tau: null };
    const spec = { dims: [], tauList: null, choices: null, interleave, interleaveFound: null } as unknown as Parameters<typeof toConversionSpec>[0];
    expect(toConversionSpec(spec).interleave).toEqual(interleave);
    const bad = { ...spec, interleave: { ...spec.interleave!, coefficients: [[1, null]] } };
    expect(() => toConversionSpec(bad)).toThrow(/plane 1/);
  });
});
