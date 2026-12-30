// TauriDataProvider: the desktop backend over Tauri IPC.
//
// The generated bindings (and with them @tauri-apps/api) load lazily on first
// use, so importing this module outside a Tauri webview has no side effects.

import { WireFormatError, decodeStripBatch, decodeTauriPlaneFrame, type PlaneFrame, type StripFrame } from "./codec";
import type {
  CalibrateSpectrumResponse_Serialize as TauriCalibrateSpectrumResponse,
  CenteredPeak as TauriCenteredPeak,
  commands as generatedCommands,
  ConversionSpec_Serialize as TauriConversionSpec,
  PickPeaksRequest_Deserialize as TauriPickPeaksRequest,
  SpexFileUpdated as TauriFileUpdated,
  SpexJobEvent as TauriJobUpdate,
  SpectrumMetadata_Serialize as TauriSpectrumMetadata,
  SpectrumProjectionRequest_Deserialize as TauriSpectrumProjectionRequest,
  StartRequest,
  StripsFromTableRequest_Deserialize as TauriStripsFromTableRequest,
} from "./generated/tauri";
import {
  JobEventRouter,
  type CalibrateSpectrumRequest,
  type CalibrateSpectrumResponse,
  type CenterPeakRequest,
  type CenteredPeak,
  type ComScript,
  type ConversionSpec,
  type InspectOptions,
  type FileUpdatedEvent,
  type GdbTable,
  type HealthResponse,
  type NmrPipeSettings,
  type JobEvent,
  type JobHandle,
  type JobRequest,
  type JobInfo,
  type JobUpdate,
  type PatchPsRequest,
  type PatchPsResponse,
  type PickPeaksRequest,
  type PlaneRequest,
  type NusScriptParams,
  type NusScriptPlan,
  type NusScriptRequest,
  type ResampledNus,
  type ResampleNusRequest,
  type ProcParams,
  type ProcParmLoaded,
  type ProcParmReadRequest,
  type ProcParmWriteRequest,
  type ProcParmWritten,
  type ExtractRequest,
  type ExtractWritten,
  type MacroHeaderRequest,
  type Proc1dRequest,
  type Proc1dScript,
  type ScriptTemplates,
  type DroppedItem,
  type SystemDetails,
  type QuantPlan,
  type QuantRequest,
  type ProjectionsRequest,
  type ProjectionsWritten,
  type ProcessingDefaults,
  type Slice1DFrame,
  type Slice1DRequest,
  type SpectrumDataProvider,
  type SpectrumMetadata,
  type SpectrumVersion,
  type SpectrumProjectionRequest,
  type StripRequest,
  type StripsFromTableRequest,
} from "./index";

/** The tauri-specta command surface this adapter uses. */
export type TauriCommands = Pick<
  typeof generatedCommands,
  | "spexHealth"
  | "spexStartRequest"
  | "spexDropped"
  | "spexOpenSpectrum"
  | "spexGetSpectrum"
  | "spexGetHeader"
  | "spexSpectrumVersions"
  | "spexCloseSpectrum"
  | "spexGetPlane"
  | "spexGetSlice1d"
  | "spexGetStrips"
  | "spexStripsFromTable"
  | "spexGetProjection"
  | "spexPickPeaks"
  | "spexCenterPeak"
  | "spexCalibrateSpectrum"
  | "spexReadTab"
  | "spexWriteTab"
  | "spexReadCom"
  | "spexWriteCom"
  | "spexPatchComPs"
  | "spexInspectConversion"
  | "spexConversionFileSize"
  | "spexEmitFidCom"
  | "spexExpandNus"
  | "spexWriteNusMask"
  | "spexProcessingDefaults"
  | "spexEmitProcScript"
  | "spexParseProcScript"
  | "spexNusScript"
  | "spexResampleNus"
  | "spexReadProcParm"
  | "spexWriteProcParm"
  | "spexWriteProjections"
  | "spexExtract"
  | "spexProc1d"
  | "spexScriptTemplates"
  | "spexMacroHeader"
  | "spexQuant"
  | "spexRunJob"
  | "spexCancelJob"
  | "spexListJobs"
  | "spexPickPath"
  | "spexNmrpipeSettings"
  | "spexSetNmrpipeFolder"
  | "spexShowLog"
  | "spexSystemDetails"
  | "spexWriteLog"
>;

export type { StartRequest };

/** A tauri-specta event: `listen` resolves to an unlisten function. */
export interface TauriEventSource<T> {
  listen(cb: (event: { payload: T }) => void): Promise<() => void>;
}

/** The tauri-specta events this adapter uses, and Tauri's own for a file drop. */
export interface TauriEvents {
  spexJobEvent: TauriEventSource<TauriJobUpdate>;
  spexFileUpdated: TauriEventSource<TauriFileUpdated>;
  dragDrop: TauriEventSource<{ paths: string[] }>;
}

/** The native window calls this adapter uses (`@tauri-apps/api/window`). */
export interface TauriWindow {
  setTitle(title: string): Promise<void>;
  close(): Promise<void>;
  /** Optional: a window without it closes unasked. */
  onCloseRequested?(handler: (ev: { preventDefault(): void }) => Promise<void>): Promise<() => void>;
}

/** Error a desktop command returned (invoke rejects with the Rust error string). */
export class TauriCommandError extends Error {
  override name = "TauriCommandError";
}

function withErrors(commands: TauriCommands): TauriCommands {
  const wrapped = Object.entries(commands).map(([name, fn]) => [
    name,
    async (...args: unknown[]) => {
      try {
        return await (fn as (...a: unknown[]) => Promise<unknown>)(...args);
      } catch (e) {
        throw e instanceof Error ? e : new TauriCommandError(String(e));
      }
    },
  ]);
  return Object.fromEntries(wrapped) as TauriCommands;
}

function finite(value: number | null, what: string): number {
  if (value === null) {
    throw new WireFormatError(`${what} is not finite`);
  }
  return value;
}

/**
 * specta types Rust `f64` as `number | null` (serde writes NaN and infinity
 * as null). spex-core rejects non-finite calibration, so a null here is a
 * protocol error rather than data.
 */
export function toSpectrumMetadata(meta: TauriSpectrumMetadata): SpectrumMetadata {
  return {
    ...meta,
    axes: meta.axes.map(({ swHz, origHz, obsMhz, phase, timeDomain, ...rest }) => ({
      ...rest,
      swHz: finite(swHz, `Axis ${rest.label} sweep width`),
      origHz: finite(origHz, `Axis ${rest.label} origin`),
      obsMhz: finite(obsMhz, `Axis ${rest.label} observe frequency`),
      // The backend leaves a non-finite header phase out.
      ...(phase
        ? { phase: { p0: finite(phase.p0, `Axis ${rest.label} P0`), p1: finite(phase.p1, `Axis ${rest.label} P1`) } }
        : {}),
      ...(timeDomain
        ? {
            timeDomain: {
              points: timeDomain.points,
              window: timeDomain.window,
              swHz: finite(timeDomain.swHz, `Axis ${rest.label} time-domain sweep width`),
              q1: finite(timeDomain.q1, `Axis ${rest.label} Q1`),
              q2: finite(timeDomain.q2, `Axis ${rest.label} Q2`),
              q3: finite(timeDomain.q3, `Axis ${rest.label} Q3`),
            },
          }
        : {}),
    })),
    dataRange: meta.dataRange && {
      min: finite(meta.dataRange.min, "dataRange.min"),
      max: finite(meta.dataRange.max, "dataRange.max"),
    },
  };
}

function finite4(arr: [(number | null), (number | null), (number | null), (number | null)], what: string): number[] {
  return arr.map((v, i) => finite(v, `${what}[${i}]`));
}

export function toCenteredPeak(p: TauriCenteredPeak): CenteredPeak {
  return {
    dims: p.dims,
    axis: finite4(p.axis, "CenteredPeak.axis"),
    delta: finite4(p.delta, "CenteredPeak.delta"),
    ppm: finite4(p.ppm, "CenteredPeak.ppm"),
    widthPts: finite4(p.widthPts, "CenteredPeak.widthPts"),
    widthHz: finite4(p.widthHz, "CenteredPeak.widthHz"),
    height: finite(p.height, "CenteredPeak.height"),
    dheight: finite(p.dheight, "CenteredPeak.dheight"),
    volume: finite(p.volume, "CenteredPeak.volume"),
  };
}

export function toCalibrateSpectrumResponse(r: TauriCalibrateSpectrumResponse): CalibrateSpectrumResponse {
  return {
    metadata: toSpectrumMetadata(r.metadata),
    sethdrCommand: r.sethdrCommand,
    filesUpdated: r.filesUpdated,
  };
}

/** Narrows specta's nullable floats in `autoPhase` and `istProgress` job events (see {@link toSpectrumMetadata}). */
export function toJobUpdate(update: TauriJobUpdate): JobUpdate {
  const { event } = update;
  if (event.kind === "autoPhase") {
    return { ...update, event: { ...event, p0: finite(event.p0, "Auto-phase P0") } };
  }
  if (event.kind === "istProgress") {
    return { ...update, event: { ...event, threshold: finite(event.threshold, "IST threshold") } };
  }
  return { ...update, event };
}

type TauriInterleave = NonNullable<TauriConversionSpec["interleave"]>;

function toInterleave(i: TauriInterleave): NonNullable<ConversionSpec["interleave"]> {
  return {
    ...i,
    coefficients: i.coefficients.map((row, p) => row.map((c) => finite(c, `Coefficient of plane ${p + 1}`))),
    tau: i.tau?.map((tau, k) => finite(tau, `Tau of experiment ${k + 1}`)) ?? null,
  };
}

/** Narrows specta's nullable floats in a conversion spec (see {@link toSpectrumMetadata}). */
export function toConversionSpec(spec: TauriConversionSpec): ConversionSpec {
  return {
    ...spec,
    dims: spec.dims.map(({ swHz, obsMhz, carPpm, ...rest }) => ({
      ...rest,
      swHz: finite(swHz, `Dimension ${rest.label} sweep width`),
      obsMhz: finite(obsMhz, `Dimension ${rest.label} observe frequency`),
      carPpm: finite(carPpm, `Dimension ${rest.label} carrier`),
    })),
    tauList: spec.tauList?.map((tau, i) => finite(tau, `Tau value ${i + 1}`)) ?? null,
    choices: spec.choices && {
      swHz: spec.choices.swHz.map((c) => ({ ...c, value: finite(c.value, c.source) })),
      obsMhz: spec.choices.obsMhz.map((c) => ({ ...c, value: finite(c.value, c.source) })),
      carPpm: spec.choices.carPpm.map((c) => ({ ...c, value: finite(c.value, c.source) })),
    },
    interleave: spec.interleave && toInterleave(spec.interleave),
    interleaveFound: spec.interleaveFound && { ...spec.interleaveFound, proposal: toInterleave(spec.interleaveFound.proposal) },
  };
}

type Tuple<N extends 2 | 4> = N extends 2 ? [number, number] : [number, number, number, number];

/** OpenAPI has fixed-size Rust arrays as `number[]`; specta as tuples. */
function tuple<N extends 2 | 4>(values: number[], n: N, what: string): Tuple<N> {
  if (values.length !== n) {
    throw new RangeError(`${what} needs ${n} entries, got ${values.length}`);
  }
  return values as Tuple<N>;
}

type TauriPlaneRequest = NonNullable<Parameters<TauriCommands["spexGetPlane"]>[1]>;
type TauriStripRequest = Parameters<TauriCommands["spexGetStrips"]>[1][number];

function toTauriPlaneRequest(req: PlaneRequest): TauriPlaneRequest {
  return {
    xAxis: req.xAxis,
    yAxis: req.yAxis,
    ...(req.component !== undefined && { component: req.component }),
    ...(req.fixedIndices && { fixedIndices: tuple(req.fixedIndices, 4, "fixedIndices") }),
    ...(req.region && {
      region: { x: tuple(req.region.x, 2, "region.x"), y: tuple(req.region.y, 2, "region.y") },
    }),
  };
}

function toTauriStripRequest(req: StripRequest): TauriStripRequest {
  return {
    id: req.id,
    xAxis: req.xAxis,
    yAxis: req.yAxis,
    ...(req.fixedIndices && { fixedIndices: tuple(req.fixedIndices, 4, "fixedIndices") }),
    xRange: tuple(req.xRange, 2, "xRange"),
    yRange: tuple(req.yRange, 2, "yRange"),
  };
}

export interface TauriDataProviderOptions {
  /** Injected commands, for tests. Default: the generated tauri-specta bindings. */
  commands?: TauriCommands;
  /** Injected events, for tests. Default: the generated tauri-specta events. */
  events?: TauriEvents;
  /** Injected window, for tests. Default: `getCurrentWindow()` of `@tauri-apps/api/window`. */
  window?: TauriWindow;
}

export class TauriDataProvider implements SpectrumDataProvider {
  private commandsPromise: Promise<TauriCommands> | null;
  private eventsPromise: Promise<TauriEvents> | null;
  private windowPromise: Promise<TauriWindow> | null;
  private readonly jobs = new JobEventRouter();
  private jobListener: Promise<() => void> | null = null;

  constructor(options: TauriDataProviderOptions = {}) {
    this.commandsPromise = options.commands ? Promise.resolve(withErrors(options.commands)) : null;
    this.eventsPromise = options.events ? Promise.resolve(options.events) : null;
    this.windowPromise = options.window ? Promise.resolve(options.window) : null;
  }

  private window(): Promise<TauriWindow> {
    this.windowPromise ??= import("@tauri-apps/api/window").then((m) => m.getCurrentWindow());
    return this.windowPromise;
  }

  private commands(): Promise<TauriCommands> {
    this.commandsPromise ??= import("./generated/tauri").then((m) => withErrors(m.commands));
    return this.commandsPromise;
  }

  private events(): Promise<TauriEvents> {
    this.eventsPromise ??= import("./generated/tauri").then(
      (m) => ({ ...m.events, dragDrop: m.tauriEvents.dragDrop }) as unknown as TauriEvents,
    );
    return this.eventsPromise;
  }

  async health(): Promise<HealthResponse> {
    return (await this.commands()).spexHealth();
  }

  async openSpectrum(path: string): Promise<SpectrumMetadata> {
    return toSpectrumMetadata(await (await this.commands()).spexOpenSpectrum(path));
  }

  async getSpectrum(id: string): Promise<SpectrumMetadata> {
    return toSpectrumMetadata(await (await this.commands()).spexGetSpectrum(id));
  }

  async headerText(id: string): Promise<string> {
    return (await (await this.commands()).spexGetHeader(id)).text;
  }

  async spectrumVersions(id: string): Promise<SpectrumVersion[]> {
    return await (await this.commands()).spexSpectrumVersions(id);
  }

  async closeSpectrum(id: string): Promise<void> {
    await (await this.commands()).spexCloseSpectrum(id);
  }

  async fetchPlane(id: string, req?: PlaneRequest): Promise<PlaneFrame> {
    return decodeTauriPlaneFrame(await (await this.commands()).spexGetPlane(id, req ? toTauriPlaneRequest(req) : null));
  }

  async fetchSlice1D(id: string, req: Slice1DRequest): Promise<Slice1DFrame> {
    return decodeTauriPlaneFrame(await (await this.commands()).spexGetSlice1d(id, {
      axis: req.axis,
      ...(req.complex !== undefined && { complex: req.complex }),
      ...(req.coords && { coords: tuple(req.coords, 4, "coords") }),
    }));
  }

  async fetchStripsBatch(id: string, reqs: StripRequest[]): Promise<StripFrame[]> {
    return decodeStripBatch(await (await this.commands()).spexGetStrips(id, reqs.map(toTauriStripRequest)));
  }

  async stripsFromTable(id: string, req: StripsFromTableRequest): Promise<StripFrame[]> {
    return decodeStripBatch(
      await (await this.commands()).spexStripsFromTable(id, req as unknown as TauriStripsFromTableRequest),
    );
  }

  async fetchProjection(id: string, req: SpectrumProjectionRequest): Promise<PlaneFrame> {
    return decodeTauriPlaneFrame(
      await (await this.commands()).spexGetProjection(id, req as unknown as TauriSpectrumProjectionRequest),
    );
  }

  async pickPeaks(id: string, req: PickPeaksRequest = {}): Promise<GdbTable> {
    return await (await this.commands()).spexPickPeaks(id, req as unknown as TauriPickPeaksRequest);
  }

  async centerPeak(id: string, req: CenterPeakRequest): Promise<CenteredPeak> {
    return toCenteredPeak(
      await (await this.commands()).spexCenterPeak(id, {
        coords: tuple(req.coords, 4, "coords"),
        ...(req.searchRadius !== undefined && { searchRadius: req.searchRadius }),
      }),
    );
  }

  async calibrateSpectrum(id: string, req: CalibrateSpectrumRequest): Promise<CalibrateSpectrumResponse> {
    return toCalibrateSpectrumResponse(await (await this.commands()).spexCalibrateSpectrum(id, req));
  }

  private ensureJobListener(): Promise<() => void> {
    this.jobListener ??= this.events().then((e) => e.spexJobEvent.listen((ev) => this.jobs.push(toJobUpdate(ev.payload))));
    return this.jobListener;
  }

  private releaseJobListener(): void {
    if (!this.jobs.active && this.jobListener) {
      const stop = this.jobListener;
      this.jobListener = null;
      void stop.then((unlisten) => unlisten());
    }
  }

  async runJob(req: JobRequest, onEvent: (ev: JobEvent) => void): Promise<JobHandle> {
    this.jobs.expect();
    let job: JobInfo;
    try {
      await this.ensureJobListener();
      job = await (await this.commands()).spexRunJob(req);
    } catch (e) {
      this.jobs.abandon();
      this.releaseJobListener();
      throw e;
    }
    const done = this.jobs.attach(job.id, onEvent).then((ev) => {
      this.releaseJobListener();
      return ev;
    });
    return {
      job,
      done,
      cancel: async () => await (await this.commands()).spexCancelJob(job.id),
    };
  }

  async listJobs(): Promise<JobInfo[]> {
    return (await this.commands()).spexListJobs();
  }

  async readGdbTable(path: string): Promise<GdbTable> {
    return await (await this.commands()).spexReadTab(path);
  }

  async writeGdbTable(path: string, table: GdbTable): Promise<GdbTable> {
    return await (await this.commands()).spexWriteTab(path, table);
  }

  async readComScript(path: string): Promise<ComScript> {
    return await (await this.commands()).spexReadCom(path);
  }

  async writeComScript(path: string, text: string): Promise<ComScript> {
    return await (await this.commands()).spexWriteCom(path, text);
  }

  async patchComPs(req: PatchPsRequest): Promise<PatchPsResponse> {
    return await (await this.commands()).spexPatchComPs(req);
  }

  async inspectConversionDir(dir: string, options?: InspectOptions): Promise<ConversionSpec> {
    return toConversionSpec(await (await this.commands()).spexInspectConversion(dir, options ?? {}));
  }

  async conversionFileSize(dir: string, file: string): Promise<number | null> {
    return (await (await this.commands()).spexConversionFileSize(dir, file)).bytes;
  }

  async emitFidCom(spec: ConversionSpec): Promise<string> {
    return (await (await this.commands()).spexEmitFidCom(spec)).text;
  }

  async expandNus(dir: string, spec: ConversionSpec): Promise<string> {
    return (await (await this.commands()).spexExpandNus(dir, spec)).file;
  }

  async writeNusMask(dir: string, spec: ConversionSpec): Promise<string> {
    return (await (await this.commands()).spexWriteNusMask(dir, spec)).file;
  }

  async processingDefaults(fid: string, script?: string, pseudo3d?: boolean): Promise<ProcessingDefaults> {
    return await (await this.commands()).spexProcessingDefaults({
      fid,
      script: script ?? null,
      ...(pseudo3d ? { pseudo3d: true } : {}),
    });
  }

  async readProcParm(req: ProcParmReadRequest): Promise<ProcParmLoaded> {
    return await (await this.commands()).spexReadProcParm(req);
  }

  async writeProcParm(req: ProcParmWriteRequest): Promise<ProcParmWritten> {
    return await (await this.commands()).spexWriteProcParm(req);
  }

  async writeProjections(req: ProjectionsRequest): Promise<ProjectionsWritten> {
    return await (await this.commands()).spexWriteProjections(req);
  }

  async extract(req: ExtractRequest): Promise<ExtractWritten> {
    return await (await this.commands()).spexExtract(req);
  }

  async proc1d(req: Proc1dRequest): Promise<Proc1dScript> {
    return await (await this.commands()).spexProc1d(req);
  }

  async scriptTemplates(): Promise<ScriptTemplates> {
    return await (await this.commands()).spexScriptTemplates();
  }

  async macroHeader(req: MacroHeaderRequest): Promise<string> {
    return (await (await this.commands()).spexMacroHeader(req)).text;
  }

  async quantPlan(req: QuantRequest): Promise<QuantPlan> {
    return await (await this.commands()).spexQuant(req);
  }

  async emitProcScript(params: ProcParams): Promise<string> {
    return (await (await this.commands()).spexEmitProcScript(params)).text;
  }

  async parseProcScript(text: string): Promise<ProcParams | null> {
    return (await (await this.commands()).spexParseProcScript(text)).params;
  }

  async nusScript(req: NusScriptRequest): Promise<NusScriptPlan> {
    return await (await this.commands()).spexNusScript(req);
  }

  async resampleNus(req: ResampleNusRequest): Promise<ResampledNus> {
    return await (await this.commands()).spexResampleNus(req);
  }

  async parseNusScript(text: string): Promise<NusScriptParams | null> {
    return (await (await this.commands()).spexParseProcScript(text)).nus ?? null;
  }

  subscribeFileChanges(onChange: (ev: FileUpdatedEvent) => void): () => void {
    let stopped = false;
    const unlisten = this.events().then((e) =>
      e.spexFileUpdated.listen((ev) => {
        if (!stopped) {
          onChange(ev.payload);
        }
      }),
    );
    return () => {
      stopped = true;
      void unlisten.then((fn) => fn());
    };
  }

  async pickPath(options: { directory: boolean; start?: string }): Promise<string | null> {
    return await (await this.commands()).spexPickPath(options.directory, options.start ?? null);
  }

  async nmrPipeSettings(): Promise<NmrPipeSettings> {
    return await (await this.commands()).spexNmrpipeSettings();
  }

  async setNmrPipeFolder(folder: string): Promise<NmrPipeSettings> {
    return await (await this.commands()).spexSetNmrpipeFolder(folder);
  }

  async systemDetails(): Promise<SystemDetails> {
    return await (await this.commands()).spexSystemDetails();
  }

  async writeLog(level: "info" | "error", message: string, detail = ""): Promise<void> {
    await (await this.commands()).spexWriteLog(level, message, detail);
  }

  async showLogFile(): Promise<void> {
    await (await this.commands()).spexShowLog();
  }

  /** Needs the `core:window:allow-set-title` capability. */
  async setWindowTitle(title: string): Promise<void> {
    await (await this.window()).setTitle(title);
  }

  /** Needs the `core:window:allow-destroy` capability. */
  onCloseRequested(mayClose: () => Promise<boolean>): () => void {
    let stopped = false;
    const unlisten = this.window().then((w) =>
      w.onCloseRequested?.(async (ev) => {
        // A question that cannot be asked must not leave a window that never closes.
        if (!stopped && !(await mayClose().catch(() => true))) {
          ev.preventDefault();
        }
      }),
    );
    return () => {
      stopped = true;
      void unlisten.then((fn) => fn?.());
    };
  }

  onFilesDropped(onDrop: (dropped: DroppedItem) => void): () => void {
    let stopped = false;
    let last = 0;
    const unlisten = this.events().then((e) =>
      e.dragDrop.listen(({ payload }) => {
        // Text or a layer of the Overlay dragged inside the window has no paths.
        const [path] = payload.paths;
        if (stopped || !path) {
          return;
        }
        const seq = ++last;
        void this.commands()
          .then((c) => c.spexDropped(path))
          // Opened as a file, it says what is wrong with it.
          .catch(() => ({ file: path, conversionDir: null }))
          .then((dropped) => {
            if (!stopped && seq === last) {
              onDrop(dropped);
            }
          });
      }),
    );
    return () => {
      stopped = true;
      void unlisten.then((fn) => fn());
    };
  }

  /** The spectrum (`spex test.ft2`) or the raw data to convert (`spex .`) named on the command line. */
  async startRequest(): Promise<StartRequest> {
    return await (await this.commands()).spexStartRequest();
  }

  /** Needs the `core:window:allow-close` capability. */
  async quit(): Promise<void> {
    await (await this.window()).close();
  }
}
