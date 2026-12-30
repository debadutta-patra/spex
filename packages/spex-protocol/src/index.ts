// @spex/protocol: backend-neutral contract shared by both app shells.
//
// This entry point never loads a transport. Apps pick one adapter:
//   apps/web      -> import { HttpDataProvider } from "@spex/protocol/http"
//   apps/desktop  -> import { TauriDataProvider } from "@spex/protocol/tauri"
// and inject it into @spex/ui as a SpectrumDataProvider.

import type { components } from "./generated/openapi";
import type { PlaneFrame, StripFrame } from "./codec";

export * from "./codec";

type Schemas = components["schemas"];

/** Backend liveness report. Generated from spex-server's OpenAPI spec; the
 * desktop backend returns the same shape (checked in tauri.test.ts). */
export type HealthResponse = Schemas["HealthResponse"];

/** Calibration of one physical axis (`NMRPIPE_FORMAT_SPEC.md` §3). */
export type AxisMetadata = Schemas["AxisMetadata"];
/** `NDP0`/`NDP1` of an axis: the phase `PS` recorded (degrees). */
export type HeaderPhase = Schemas["HeaderPhase"];

/** An open spectrum; `axes` are physical X, Y, Z, A (`dims` entries). */
export type SpectrumMetadata = Schemas["SpectrumMetadata"];

/** A plane: axis pair, fixed indices of the other axes, component, region. */
export type PlaneRequest = Schemas["PlaneRequest"];
export type PlaneComponent = Schemas["PlaneComponent"];
/** A 1D vector along `axis` through `coords`. */
export type Slice1DRequest = Schemas["Slice1DRequest"];
/** One cropped real strip of a batch. */
export type StripRequest = Schemas["StripRequest"];
/** Table-driven strip extraction request (`P2-03`). */
export type StripsFromTableRequest = Schemas["StripsFromTableRequest"];
/** Automated 1D–4D peak picker request (`P2-01`). */
export type PickPeaksRequest = Schemas["PickPeaksRequest"];
/** Another processed version of a cube, beside it (`ft`, `smile`, ...). */
export type SpectrumVersion = Schemas["SpectrumVersion"];
export type PeakExclusionBox = Schemas["PeakExclusionBox"];
/** Interactive peak centering request/result (`P2-01`). */
export type CenterPeakRequest = Schemas["CenterPeakRequest"];
export type CenteredPeak = Schemas["CenteredPeak"];
/** Chemical-shift axis calibration (`P2-01`). */
export type AxisShift = Schemas["AxisShift"];
export type CalibrateSpectrumRequest = Schemas["CalibrateSpectrumRequest"];
export type CalibrateSpectrumResponse = Schemas["CalibrateSpectrumResponse"];

/** A decoded 1D slice: `height` is 1; complex slices set flag bit 0 and
 * interleave real and imaginary values. */
export type Slice1DFrame = PlaneFrame;

/** An NMRPipe GDB `.tab` table. */
export type GdbTable = Schemas["GdbTableDoc"];
export type GdbCell = Schemas["GdbCell"];

/** A `.com` script and its `PS` stages. */
export type ComScript = Schemas["ComScriptDoc"];
export type PatchPsRequest = Schemas["PatchPsRequest"];
export type PatchPsResponse = Schemas["PatchPsResponse"];
export type DirectoryListing = Schemas["DirectoryListing"];
export type DirectoryEntry = Schemas["DirectoryEntry"];

/** Editable `fid.com` conversion parameters (`conv.tcl` parity). */
export type ConversionSpec = Schemas["ConversionSpec"];
/** Where the carriers of Bruker data come from (`bruker`'s Chemical Shift Calibration). */
export type InspectOptions = Schemas["InspectOptions"];

/** `basicFT1–4.com`-form processing parameters (`nmrproc.com`). Numbers are
 * the text written in the script; `y` null makes a 1D script, `z` a 3D and
 * `a` a 4D one, `pseudo3d` a series of 2D planes, `xyPlane` one XY, XZ or XA
 * plane of a 3D/4D plane series (`basicFT2.com -xy/-xz/-xa`). */
export type ProcParams = Schemas["ProcParams"];
export type ProcXyPlane = Schemas["ProcXyPlane"];
export type ProcPlaneAxes = Schemas["ProcPlaneAxes"];
export type ProcAxis = Schemas["ProcAxis"];
export type ProcWindow = Schemas["ProcWindow"];
export type ProcSolvent = Schemas["ProcSolvent"];
export type ProcLp = Schemas["ProcLp"];
export type ProcLpMode = Schemas["ProcLpMode"];
/** `basicAutoPhase.com` options of an X P0 of `Auto` (P1-20). */
export type ProcAutoPhase = Schemas["ProcAutoPhase"];
export type ProcAutoPhaseMode = Schemas["ProcAutoPhaseMode"];
/** nmrDraw's `procParm.txt` (Settings ▸ Read/Save Parameters). */
export type ProcParmReadRequest = Schemas["ProcParmReadRequest"];
export type ProcParmLoaded = Schemas["ProcParmLoaded"];
export type ProcParmWriteRequest = Schemas["ProcParmWriteRequest"];
export type ProcParmWritten = Schemas["ProcParmWritten"];
/** 2D projections of 3D/4D data (`ftproj/projXY.dat`, ...): P1-24. */
export type ProjectionsRequest = Schemas["ProjectionsRequest"];
export type ProjectionsWritten = Schemas["ProjectionsWritten"];
export type ProjectionFile = Schemas["ProjectionFile"];
export type ProjectionKind = Schemas["ProjectionKind"];
/** Binary 1D/2D projection request (`POST /spectra/{id}/projection`, P2-04). */
export type SpectrumProjectionRequest = Schemas["SpectrumProjectionRequest"];
export type SpectrumProjectionKind = Schemas["SpectrumProjectionKind"];
export type SpectrumProjectionMode = Schemas["SpectrumProjectionMode"];
/** A vector or plane written as an NMRPipe file (Extract 2D, Write): P1-25. */
export type ExtractRequest = Schemas["ExtractRequest"];
export type ExtractWritten = Schemas["ExtractWritten"];
/** nmrDraw's Auto-Process 1D (`proc1d.com`): P1-25. */
export type Proc1dRequest = Schemas["Proc1dRequest"];
export type Proc1dScript = Schemas["Proc1dScript"];
/** The script editor's templates and help texts, from the NMRPipe installation. */
export type ScriptTemplates = Schemas["ScriptTemplates"];
export type ScriptTemplateMenu = Schemas["ScriptTemplateMenu"];
export type ScriptTemplate = Schemas["ScriptTemplate"];
export type ScriptHelp = Schemas["ScriptHelp"];
export type MacroHeaderRequest = Schemas["MacroHeaderRequest"];
/** Phase 3 fitting and image jobs on NMRPipe's 64-bit tools. */
export type QuantRequest = Schemas["QuantRequest"];
export type QuantPlan = Schemas["QuantPlan"];
export type SeriesMethod = Schemas["SeriesMethod"];
/** Defaults for a FID, the suggested script path and notes; `nus` is NUS
 * mode's `nmr_nus.com` when a mask or schedule is beside the FID. */
export type ProcessingDefaults = Schemas["ProcessingDefaults"];
/** NUS reconstruction (P1-28): nmrDraw's NUS Reconstruction menu, NUS mode's
 * `nmr_nus.com`, and NUS-style extrapolation of uniform data. */
export type ProcNusMethod = Schemas["ProcNusMethod"];
export type ProcExtrapolation = Schemas["ProcExtrapolation"];
export type ProcResample = Schemas["ProcResample"];
export type NusScriptParams = Schemas["NusScriptParams"];
export type NusScriptRequest = Schemas["NusScriptRequest"];
export type NusScriptPlan = Schemas["NusScriptPlan"];
export type ResampleNusRequest = Schemas["ResampleNusRequest"];
export type ResampledNus = Schemas["ResampledNus"];
export type NusPattern = Schemas["NusPattern"];

/** `{ scriptPath }` runs a script file in its directory; `{ text, cwd }`
 * runs script text in `cwd`. */
export type JobRequest = Schemas["JobRequest"];
export type JobInfo = Schemas["JobInfo"];
export type JobEvent = Schemas["JobEvent"];
export type JobUpdate = Schemas["JobUpdate"];
/** A file was replaced; spectra in `spectrumIds` now read the new data. */
export type FileUpdatedEvent = Schemas["FileUpdated"];
/** One message of the server's `/ws` stream. */
export type ServiceEvent = Schemas["ServiceEvent"];

/** Where NMRPipe is on this computer, for a backend that can be told (the desktop app). */
export interface NmrPipeSettings {
  /** The folder in use; null when none is chosen. */
  nmrbase: string | null;
  /** Which of its programs: `linux239_64` stands for `nmrbin.linux239_64`. */
  bintype: string | null;
  /** Why no job can run with it, or why the settings file cannot be read. */
  problem: string | null;
  /** `SPEX_NMRBASE` names the folder: nothing can be chosen. */
  fromEnvironment: boolean;
  /** The settings file, which need not exist yet. */
  file: string | null;
}

/** The computer an app runs on, for the About window. */
export interface SystemDetails {
  /** The system with its version, and the processor. */
  system: string;
  /** The version of the web view that shows the interface. */
  webView: string;
  /** spex runs from an AppImage. */
  appImage: boolean;
  /** Which NMRPipe programs run the jobs, or why none can. */
  nmrPipe: string;
}

/** True for the last event of a job. */
export function isTerminalJobEvent(event: JobEvent): boolean {
  return event.kind === "finished" || event.kind === "failed" || event.kind === "cancelled";
}

/** A started job. */
export interface JobHandle {
  readonly job: JobInfo;
  /** Asks the backend to stop the job; a `cancelled` event follows. */
  cancel(): Promise<JobInfo>;
  /** Resolves with the job's last event. */
  readonly done: Promise<JobEvent>;
}

/** Something dropped on the window, as an absolute path: one of the two is set. */
export interface DroppedItem {
  /** A spectrum or FID. */
  file: string | null;
  /** Spectrometer data to convert: a folder, or a JEOL `.jdf` file. */
  conversionDir: string | null;
}

/**
 * Everything @spex/ui may ask of a backend (SYSTEM_ARCHITECTURE.md §3.3).
 * Paths follow the backend's rules: the server confines them to its
 * workspace roots, the desktop resolves relative paths against its data root.
 */
export interface SpectrumDataProvider {
  health(): Promise<HealthResponse>;
  /** Opens an NMRPipe file or `%03d` template; reopening returns the same id. */
  openSpectrum(path: string): Promise<SpectrumMetadata>;
  /** Fresh metadata, e.g. after a file-update event. */
  getSpectrum(id: string): Promise<SpectrumMetadata>;
  /** The header as NMRPipe's `showhdr` prints it (nmrDraw's Parameters, `q`). */
  headerText(id: string): Promise<string>;
  closeSpectrum(id: string): Promise<void>;
  /** The other processed versions of the cube's experiment, which strips compare. */
  spectrumVersions(id: string): Promise<SpectrumVersion[]>;
  /** A plane; without `req`, the real XY plane at the first Z/A point. */
  fetchPlane(id: string, req?: PlaneRequest): Promise<PlaneFrame>;
  fetchSlice1D(id: string, req: Slice1DRequest): Promise<Slice1DFrame>;
  /** Strips in request order. */
  fetchStripsBatch(id: string, reqs: StripRequest[]): Promise<StripFrame[]>;
  /** Table-driven strips indexed by a root `.tab` file (`P2-03`). */
  stripsFromTable(id: string, req: StripsFromTableRequest): Promise<StripFrame[]>;
  /** Binary 1D edge projection (`height = 1`) or 2D cube projection (`P2-04`). */
  fetchProjection(id: string, req: SpectrumProjectionRequest): Promise<PlaneFrame>;
  /** Automated 1D–4D peak picker returning a canonical GDB `.tab` table (`P2-01`). */
  pickPeaks(id: string, req?: PickPeaksRequest): Promise<GdbTable>;
  /** Parabolically centers an interactive peak click/drag (`P2-01`). */
  centerPeak(id: string, req: CenterPeakRequest): Promise<CenteredPeak>;
  /** Atomic `FDORIG` chemical-shift calibration (`P2-01`). */
  calibrateSpectrum(id: string, req: CalibrateSpectrumRequest): Promise<CalibrateSpectrumResponse>;
  /** Starts a job; `onEvent` sees every event of this job, `started` first. */
  runJob(req: JobRequest, onEvent: (ev: JobEvent) => void): Promise<JobHandle>;
  listJobs(): Promise<JobInfo[]>;
  readGdbTable(path: string): Promise<GdbTable>;
  /** Staged write; returns the table as written. */
  writeGdbTable(path: string, table: GdbTable): Promise<GdbTable>;
  readComScript(path: string): Promise<ComScript>;
  /** Staged write. */
  writeComScript(path: string, text: string): Promise<ComScript>;
  /** Patches `PS` in the file (or in `req.text`); `req.write` saves it. */
  patchComPs(req: PatchPsRequest): Promise<PatchPsResponse>;
  /** Reads the parameters in `dir`. `options`: another calibration or temperature (Bruker). */
  inspectConversionDir(dir: string, options?: InspectOptions): Promise<ConversionSpec>;
  /** The size in bytes of `file`, named as in the script, in `dir`; null when there is no such file. */
  conversionFileSize(dir: string, file: string): Promise<number | null>;
  /** The `fid.com` text for a spec. */
  emitFidCom(spec: ConversionSpec): Promise<string>;
  /**
   * Expands Bruker NUS data in `dir` (`ser` + `nuslist`) into `ser_full`, the
   * file a NUS spec's `fid.com` reads. Resolves to the file name written.
   */
  expandNus(dir: string, spec: ConversionSpec): Promise<string>;
  /**
   * Writes the sampling mask of converted NUS data beside it (`conv.tcl`'s
   * `nusExpand.tcl -mask` step): run it after the spec's `fid.com` succeeded.
   * Resolves to the mask written (`./mask/test%03d.fid` or `./mask.fid`).
   */
  writeNusMask(dir: string, spec: ConversionSpec): Promise<string>;
  /**
   * basicFT's processing defaults for a FID (file or `%03d` template).
   * `script` is where `nmrproc.com` will be written; by default next to the
   * FID, or above a `fid/` template directory. `pseudo3d` reads a 3D FID
   * template as a series of 2D planes (`basicFT2.com -pseudo3D`).
   */
  processingDefaults(fid: string, script?: string, pseudo3d?: boolean): Promise<ProcessingDefaults>;
  /** Settings ▸ Read Parameters: an nmrDraw `procParm.txt` as panel values. */
  readProcParm(req: ProcParmReadRequest): Promise<ProcParmLoaded>;
  /**
   * Settings ▸ Save Parameters: writes the panel as an nmrDraw
   * `procParm.txt` (keys spex does not model are kept from the old file).
   */
  writeProcParm(req: ProcParmWriteRequest): Promise<ProcParmWritten>;
  /**
   * Writes the 2D projections of a 3D/4D spectrum into `outDir` (nmrDraw's
   * `proj3D.tcl -axis -outDir ftproj`): skyline unless `mode` says `sum`.
   */
  writeProjections(req: ProjectionsRequest): Promise<ProjectionsWritten>;
  /**
   * Writes the vector (one axis) or real plane (two axes) through `coords`
   * as an NMRPipe file at `output`: nmrDraw's Extract 2D (`ext.dat`) and Write.
   */
  extract(req: ExtractRequest): Promise<ExtractWritten>;
  /**
   * Auto-Process 1D: writes the slice to `proc1D.dat` beside the data and
   * returns the job (run it with `runJob({ text, cwd })`) that pipes it
   * through `proc1d.com` into `output`.
   */
  proc1d(req: Proc1dRequest): Promise<Proc1dScript>;
  /**
   * A series intensity, decay fit, IP/AP, PCA or classification job: writes
   * its input files into `outDir` and returns the job (run it with
   * `runJob({ text, cwd })`) and the files it will write.
   */
  quantPlan(req: QuantRequest): Promise<QuantPlan>;
  /** nmrDraw's Macro Edit menus and help texts, as the NMRPipe installation has them. Fails without NMRPipe. */
  scriptTemplates(): Promise<ScriptTemplates>;
  /** nmrDraw's Macro Header: script lines that set the phases and file names as variables. */
  macroHeader(req: MacroHeaderRequest): Promise<string>;
  /** The `nmrproc.com` text for processing parameters. */
  emitProcScript(params: ProcParams): Promise<string>;
  /** Parameters of a basicFT-form script; null when it was edited by hand. */
  parseProcScript(text: string): Promise<ProcParams | null>;
  /**
   * NUS mode's Update: `nmr_nus.com` for the panel (axis settings as nmrDraw
   * passes them), whether the method can run here, and the parameters'
   * NUS-style extrapolation flags (`ProcExtrapolation.args`).
   */
  nusScript(req: NusScriptRequest): Promise<NusScriptPlan>;
  /**
   * NUS Resampling mode (`resampleNMR.com`, natively): writes the schedule
   * (from `pattern`, or every increment when there is none), then the
   * resampled FID with unsampled increments zeroed, and its mask.
   */
  resampleNus(req: ResampleNusRequest): Promise<ResampledNus>;
  /** The NUS settings of an `nmr_nus.com`; null when it is not one. */
  parseNusScript(text: string): Promise<NusScriptParams | null>;
  /** Calls `onChange` for every replaced file; returns an unsubscribe function. */
  subscribeFileChanges(onChange: (ev: FileUpdatedEvent) => void): () => void;
  /**
   * Native "Open…" dialog (desktop only); null when cancelled. It opens in
   * the folder `start`, or the nearest one above it that exists.
   */
  pickPath?(options: { directory: boolean; start?: string }): Promise<string | null>;
  /**
   * A directory's entries inside the server's workspace roots (web only: its
   * file chooser, where the desktop has `pickPath`). `""` lists the first
   * root; paths come back in the form the other calls take.
   */
  listDirectory?(path: string): Promise<DirectoryListing>;
  /** The NMRPipe folder that jobs use (desktop only: a server's is for whoever starts it to say). */
  nmrPipeSettings?(): Promise<NmrPipeSettings>;
  /**
   * Uses the NMRPipe in `folder` from now on, also after a restart; `""` takes
   * the setting out. Rejects, and changes nothing, when no job could run with it.
   */
  setNmrPipeFolder?(folder: string): Promise<NmrPipeSettings>;
  /** What to say about this computer in a report (desktop only: a server's is not the user's). */
  systemDetails?(): Promise<SystemDetails>;
  /**
   * Adds a message to the app's log file, with a stack or the like as `detail` (desktop only: a client
   * could fill a server's disk). Long ones are cut, and one run writes only the first 50.
   */
  writeLog?(level: "info" | "error", message: string, detail?: string): Promise<void>;
  /** Opens the folder of the app's log file, with the file selected (desktop only: a server's log is not the user's). */
  showLogFile?(): Promise<void>;
  /** Sets the native window's title (desktop only; a web page sets `document.title`). */
  setWindowTitle?(title: string): Promise<void>;
  /**
   * Calls `mayClose` when the user closes the app window, and closes it only
   * once that resolves to true (desktop only; a web page has `beforeunload`).
   * Returns an unsubscribe function.
   */
  onCloseRequested?(mayClose: () => Promise<boolean>): () => void;
  /**
   * Calls `onDrop` with what was dropped on the app window, the first of
   * several (desktop only: a web page does not learn where a file is).
   * Returns an unsubscribe function.
   */
  onFilesDropped?(onDrop: (dropped: DroppedItem) => void): () => void;
  /** Closes the app window: File ▸ Quit (desktop only). Asks `onCloseRequested` first. */
  quit?(): Promise<void>;
}

/**
 * Delivers a job's events to `onEvent` once its id is known, including
 * events that arrived before (both transports can deliver `started` before
 * the start request returns). Shared by both adapters.
 */
export class JobEventRouter {
  private readonly early: JobUpdate[] = [];
  private readonly routes = new Map<string, { onEvent: (ev: JobEvent) => void; resolve: (ev: JobEvent) => void }>();
  private pending = 0;

  /** Call before sending a start request; pair with {@link attach} or {@link abandon}. */
  expect(): void {
    this.pending++;
  }

  /** Feed every job update the transport receives. */
  push(update: JobUpdate): void {
    const route = this.routes.get(update.jobId);
    if (route) {
      this.deliver(update, route);
    } else if (this.pending > 0) {
      this.early.push(update);
    }
  }

  /** Routes `jobId`'s events (buffered ones first); resolves on the last one. */
  attach(jobId: string, onEvent: (ev: JobEvent) => void): Promise<JobEvent> {
    this.pending = Math.max(0, this.pending - 1);
    return new Promise((resolve) => {
      const route = { onEvent, resolve };
      this.routes.set(jobId, route);
      const mine = this.early.filter((u) => u.jobId === jobId);
      this.early.splice(0, this.early.length, ...this.early.filter((u) => u.jobId !== jobId));
      for (const u of mine) {
        this.deliver(u, route);
      }
      if (this.pending === 0) {
        this.early.length = 0;
      }
    });
  }

  /** The start request failed. */
  abandon(): void {
    this.pending = Math.max(0, this.pending - 1);
    if (this.pending === 0) {
      this.early.length = 0;
    }
  }

  /** Ids of the jobs whose last event has not arrived. */
  get running(): string[] {
    return [...this.routes.keys()];
  }

  /** Adds a line to every running job's log. */
  note(line: string): void {
    for (const route of [...this.routes.values()]) {
      route.onEvent({ kind: "log", stream: "stderr", line });
    }
  }

  /** True while any job is routed or expected. */
  get active(): boolean {
    return this.routes.size > 0 || this.pending > 0;
  }

  private deliver(
    update: JobUpdate,
    route: { onEvent: (ev: JobEvent) => void; resolve: (ev: JobEvent) => void },
  ): void {
    if (!this.routes.has(update.jobId)) {
      return;
    }
    route.onEvent(update.event);
    if (isTerminalJobEvent(update.event)) {
      this.routes.delete(update.jobId);
      route.resolve(update.event);
    }
  }
}
