// HttpDataProvider: spex-server over HTTP plus one shared WebSocket, for the
// standalone and embedded web app.

import { decodeHttpPlane, decodeStripBatch, type PlaneFrame, type StripFrame } from "./codec";
import type { components, paths } from "./generated/openapi";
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
  type JobEvent,
  type JobHandle,
  type JobInfo,
  type JobRequest,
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
  type DirectoryListing,
  type ExtractRequest,
  type ExtractWritten,
  type MacroHeaderRequest,
  type Proc1dRequest,
  type Proc1dScript,
  type ScriptTemplates,
  type QuantPlan,
  type QuantRequest,
  type ProjectionsRequest,
  type ProjectionsWritten,
  type ProcessingDefaults,
  type ServiceEvent,
  type Slice1DFrame,
  type Slice1DRequest,
  type SpectrumDataProvider,
  type SpectrumMetadata,
  type SpectrumVersion,
  type SpectrumProjectionRequest,
  type StripRequest,
  type StripsFromTableRequest,
} from "./index";

const P = {
  health: "/api/v1/health",
  open: "/api/v1/spectra/open",
  spectrum: "/api/v1/spectra/{id}",
  plane: "/api/v1/spectra/{id}/plane",
  slice: "/api/v1/spectra/{id}/slice1d",
  header: "/api/v1/spectra/{id}/header",
  versions: "/api/v1/spectra/{id}/versions",
  strips: "/api/v1/spectra/{id}/strips",
  stripsFromTable: "/api/v1/spectra/{id}/strips/from-table",
  projection: "/api/v1/spectra/{id}/projection",
  pickPeaks: "/api/v1/spectra/{id}/peaks/pick",
  centerPeak: "/api/v1/spectra/{id}/peaks/center",
  calibrate: "/api/v1/spectra/{id}/calibrate",
  tab: "/api/v1/files/tab",
  com: "/api/v1/files/com",
  patchPs: "/api/v1/files/com/patch-ps",
  list: "/api/v1/files/list",
  inspect: "/api/v1/conversion/inspect",
  fileSize: "/api/v1/conversion/file-size",
  emit: "/api/v1/conversion/emit",
  expandNus: "/api/v1/conversion/expand-nus",
  nusMask: "/api/v1/conversion/nus-mask",
  procDefaults: "/api/v1/processing/defaults",
  nusScript: "/api/v1/processing/nus/script",
  resampleNus: "/api/v1/processing/nus/resample",
  procEmit: "/api/v1/processing/emit",
  procParse: "/api/v1/processing/parse",
  procParmRead: "/api/v1/processing/parm/read",
  procParmWrite: "/api/v1/processing/parm/write",
  projections: "/api/v1/processing/projections",
  extract: "/api/v1/processing/extract",
  proc1d: "/api/v1/processing/proc1d",
  templates: "/api/v1/processing/templates",
  macroHeader: "/api/v1/processing/macro-header",
  quant: "/api/v1/processing/quant",
  jobs: "/api/v1/jobs",
  job: "/api/v1/jobs/{id}",
  ws: "/api/v1/ws",
} as const satisfies Record<string, keyof paths>;

type ErrorResponse = components["schemas"]["ErrorResponse"];
type FidComText = components["schemas"]["FidComText"];
type ProcScriptText = components["schemas"]["ProcScriptText"];
type ParsedProcScript = components["schemas"]["ParsedProcScript"];

const JSON_TYPE = "application/json";
const BINARY_TYPE = "application/octet-stream";

/** A spectrum this client opened. */
interface OpenedSpectrum {
  path: string;
  /** Its id on the server now; differs from the client's after a restart. */
  serverId: string;
  reopening?: Promise<void>;
}

const isNotFound = (e: unknown) => e instanceof HttpRequestError && e.status === 404;

const withId = (path: string, id: string) => path.replace("{id}", encodeURIComponent(id));

/** The subset of the browser WebSocket the provider uses. */
export interface WebSocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
}

export interface HttpDataProviderOptions {
  /** Origin (and optional path prefix) of spex-server. Default: same origin. */
  baseUrl?: string;
  /**
   * Extra headers sent with every request, such as the login of the
   * application that embeds spex. A function is asked before each request, so
   * a renewed login is used.
   */
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  /** Injected fetch, for tests and non-browser hosts. Default: globalThis.fetch. */
  fetch?: typeof fetch;
  /**
   * The address of the event stream, asked before each connection; `url` is
   * the default one. A browser sends no extra headers with a WebSocket, so
   * this is the place to add a short-lived ticket: `` `${url}?ticket=…` ``.
   */
  webSocketUrl?: (url: string) => string | Promise<string>;
  /** Injected WebSocket factory. Default: `new WebSocket(url)`. */
  webSocket?: (url: string) => WebSocketLike;
  /** First reconnect delay in ms (doubles up to {@link maxReconnectDelayMs}). Default 500. */
  reconnectDelayMs?: number;
  /** Longest reconnect delay in ms. Default 10000. */
  maxReconnectDelayMs?: number;
  /** How long `runJob` waits for the socket before starting anyway, in ms. Default 5000. */
  socketOpenTimeoutMs?: number;
}

export class HttpRequestError extends Error {
  override name = "HttpRequestError";
  constructor(
    readonly status: number,
    readonly url: string,
    detail: string,
  ) {
    super(`HTTP ${status} from ${url}${detail ? `: ${detail}` : ""}`);
  }
}

/** One shared `/ws` connection, open while anyone listens. After a drop it
 * reconnects with exponential backoff. The server does not repeat what was
 * sent meanwhile, so the provider then asks for the state it missed. */
class EventSocket {
  /** How many times a connection has opened. */
  opens = 0;
  private socket: WebSocketLike | null = null;
  private open = false;
  private waiters: Array<() => void> = [];
  private readonly listeners = new Set<(ev: ServiceEvent) => void>();
  private delay: number;
  private lost = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The address being asked for; another one once this attempt is given up. */
  private asking: Promise<void> | null = null;

  constructor(
    private readonly url: () => string | Promise<string>,
    private readonly factory: (url: string) => WebSocketLike,
    private readonly firstDelay: number,
    private readonly maxDelay: number,
    /** `again`: an earlier connection was lost, so events may be missing. */
    private readonly onOpen: (again: boolean) => void,
    private readonly onLost: () => void,
  ) {
    this.delay = firstDelay;
  }

  get isOpen(): boolean {
    return this.open;
  }

  listen(fn: (ev: ServiceEvent) => void): () => void {
    this.listeners.add(fn);
    this.connect();
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0) {
        this.shutdown();
      }
    };
  }

  /** Resolves once the socket is open, or after `timeoutMs`. */
  ready(timeoutMs: number): Promise<void> {
    if (this.open) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const t = setTimeout(resolve, timeoutMs);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  private connect(): void {
    if (this.socket || this.timer || this.asking || this.listeners.size === 0) {
      return;
    }
    const url = this.url();
    if (typeof url === "string") {
      this.openAt(url);
      return;
    }
    const finish = (then: () => void) => () => {
      if (this.asking === asking) {
        this.asking = null;
        then();
      }
    };
    const asking: Promise<void> = url.then(
      (at) => finish(() => this.openAt(at))(),
      finish(() => this.retry()),
    );
    this.asking = asking;
  }

  private retry(): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, this.delay);
    this.delay = Math.min(this.delay * 2, this.maxDelay);
  }

  private openAt(url: string): void {
    const socket = this.factory(url);
    this.socket = socket;
    socket.onopen = () => {
      this.open = true;
      this.delay = this.firstDelay;
      this.opens++;
      const waiters = this.waiters.splice(0);
      waiters.forEach((w) => w());
      const again = this.lost;
      this.lost = false;
      this.onOpen(again);
    };
    socket.onmessage = (msg) => {
      if (typeof msg.data !== "string") {
        return;
      }
      let ev: ServiceEvent;
      try {
        ev = JSON.parse(msg.data) as ServiceEvent;
      } catch {
        return;
      }
      for (const fn of [...this.listeners]) {
        fn(ev);
      }
    };
    socket.onerror = () => {};
    socket.onclose = () => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      const wasOpen = this.open;
      this.open = false;
      if (this.listeners.size === 0) {
        return;
      }
      if (wasOpen) {
        this.lost = true;
        this.onLost();
      }
      this.retry();
    };
  }

  private shutdown(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.asking = null;
    this.open = false;
    this.lost = false;
    this.delay = this.firstDelay;
    socket?.close();
  }
}

export class HttpDataProvider implements SpectrumDataProvider {
  private readonly baseUrl: string;
  private readonly headers: () => HeadersInit | Promise<HeadersInit>;
  private readonly fetchImpl: typeof fetch;
  private readonly events: EventSocket;
  private readonly jobs = new JobEventRouter();
  private readonly openTimeout: number;
  private readonly retryDelay: number;
  private stopJobListener: (() => void) | null = null;
  /** Spectra this client opened, by the id it was given. */
  private readonly opened = new Map<string, OpenedSpectrum>();
  private readonly fileListeners = new Set<(ev: FileUpdatedEvent) => void>();

  constructor(options: HttpDataProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
    const headers = options.headers ?? {};
    this.headers = typeof headers === "function" ? headers : () => headers;
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.openTimeout = options.socketOpenTimeoutMs ?? 5000;
    this.retryDelay = options.reconnectDelayMs ?? 500;
    const factory = options.webSocket ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.events = new EventSocket(
      () => {
        const url = this.webSocketUrl();
        return options.webSocketUrl?.(url) ?? url;
      },
      factory,
      this.retryDelay,
      options.maxReconnectDelayMs ?? 10_000,
      (again) => {
        void this.catchUpJobs();
        if (again) {
          this.reloadSpectra();
        }
      },
      () => this.jobs.note("[spex: connection to the server lost; reconnecting]"),
    );
  }

  /** Full `ws(s)://` address of the event stream: not every browser accepts one without a host. */
  webSocketUrl(): string {
    const page = typeof document === "undefined" ? "http://localhost" : document.baseURI;
    return new URL(this.baseUrl + P.ws, page).href.replace(/^http/, "ws");
  }

  private async request(
    path: string,
    accept: string,
    init: { method?: string; json?: unknown } = {},
  ): Promise<Response> {
    const url = this.baseUrl + path;
    const headers = new Headers(await this.headers());
    headers.set("Accept", accept);
    const req: RequestInit = { headers };
    if (init.method) {
      req.method = init.method;
    }
    if (init.json !== undefined) {
      headers.set("Content-Type", "application/json");
      req.method ??= "POST";
      req.body = JSON.stringify(init.json);
    }
    const response = await this.fetchImpl(url, req);
    if (!response.ok) {
      throw new HttpRequestError(response.status, url, await errorDetail(response));
    }
    return response;
  }

  private async json<T>(path: string, init?: { method?: string; json?: unknown }): Promise<T> {
    const response = await this.request(path, JSON_TYPE, init);
    return (await response.json()) as T;
  }

  /**
   * A request about the open spectrum `id`. The server forgets its spectra
   * when it restarts, and another client may close a shared one: then the
   * file is opened again and `id` goes on naming it.
   */
  private async onSpectrum(
    id: string,
    route: string,
    accept: string,
    init: { method?: string; json?: unknown; query?: string } = {},
  ): Promise<Response> {
    const { query: q = "", ...rest } = init;
    const used = this.opened.get(id)?.serverId ?? id;
    try {
      return await this.request(withId(route, used) + q, accept, rest);
    } catch (e) {
      if (!isNotFound(e) || !(await this.reopen(id, used))) {
        throw e;
      }
      return this.request(withId(route, this.opened.get(id)?.serverId ?? id) + q, accept, rest);
    }
  }

  /** Opens `id`'s file again unless that has happened since `used` was its id; false when nothing changed. */
  private async reopen(id: string, used: string): Promise<boolean> {
    const entry = this.opened.get(id);
    if (!entry) {
      return false;
    }
    if (entry.serverId === used) {
      entry.reopening ??= this.json<SpectrumMetadata>(P.open, { json: { path: entry.path } })
        .then((meta) => {
          entry.serverId = meta.id;
        })
        .catch(() => undefined)
        .finally(() => {
          delete entry.reopening;
        });
      await entry.reopening;
    }
    return entry.serverId !== used;
  }

  /** `meta` under the id this client knows the spectrum by. */
  private adopt(meta: SpectrumMetadata, known?: string): SpectrumMetadata {
    const id = known ?? this.clientIds(meta.id)[0] ?? meta.id;
    if (known === undefined || this.opened.has(id)) {
      const entry = this.opened.get(id);
      if (entry) {
        entry.serverId = meta.id;
        entry.path = meta.path;
      } else {
        this.opened.set(id, { path: meta.path, serverId: meta.id });
      }
    }
    return id === meta.id ? meta : { ...meta, id };
  }

  private clientIds(serverId: string): string[] {
    return [...this.opened].filter(([, s]) => s.serverId === serverId).map(([id]) => id);
  }

  async health(): Promise<HealthResponse> {
    return this.json(P.health);
  }

  async openSpectrum(path: string): Promise<SpectrumMetadata> {
    return this.adopt(await this.json<SpectrumMetadata>(P.open, { json: { path } }));
  }

  async getSpectrum(id: string): Promise<SpectrumMetadata> {
    const response = await this.onSpectrum(id, P.spectrum, JSON_TYPE);
    return this.adopt((await response.json()) as SpectrumMetadata, id);
  }

  async headerText(id: string): Promise<string> {
    const response = await this.onSpectrum(id, P.header, JSON_TYPE);
    return ((await response.json()) as { text: string }).text;
  }

  async spectrumVersions(id: string): Promise<SpectrumVersion[]> {
    const response = await this.onSpectrum(id, P.versions, JSON_TYPE);
    return (await response.json()) as SpectrumVersion[];
  }

  async closeSpectrum(id: string): Promise<void> {
    const entry = this.opened.get(id);
    this.opened.delete(id);
    try {
      await this.request(withId(P.spectrum, entry?.serverId ?? id), JSON_TYPE, { method: "DELETE" });
    } catch (e) {
      // Already gone after a server restart: closed is what was asked for.
      if (!entry || !isNotFound(e)) {
        throw e;
      }
    }
  }

  async fetchPlane(id: string, req?: PlaneRequest): Promise<PlaneFrame> {
    const response = await this.onSpectrum(id, P.plane, BINARY_TYPE, { query: planeQuery(req) });
    return decodeHttpPlane(await response.arrayBuffer(), response.headers);
  }

  async fetchSlice1D(id: string, req: Slice1DRequest): Promise<Slice1DFrame> {
    const [x, y, z, a] = req.coords ?? [0, 0, 0, 0];
    const q = query({ axis: req.axis, x, y, z, a, complex: req.complex ?? false });
    const response = await this.onSpectrum(id, P.slice, BINARY_TYPE, { query: q });
    return decodeHttpPlane(await response.arrayBuffer(), response.headers);
  }

  async fetchStripsBatch(id: string, reqs: StripRequest[]): Promise<StripFrame[]> {
    const response = await this.onSpectrum(id, P.strips, BINARY_TYPE, { json: reqs });
    return decodeStripBatch(await response.arrayBuffer());
  }

  async stripsFromTable(id: string, req: StripsFromTableRequest): Promise<StripFrame[]> {
    const response = await this.onSpectrum(id, P.stripsFromTable, BINARY_TYPE, { json: req });
    return decodeStripBatch(await response.arrayBuffer());
  }

  async fetchProjection(id: string, req: SpectrumProjectionRequest): Promise<PlaneFrame> {
    const response = await this.onSpectrum(id, P.projection, BINARY_TYPE, { json: req });
    return decodeHttpPlane(await response.arrayBuffer(), response.headers);
  }

  async pickPeaks(id: string, req: PickPeaksRequest = {}): Promise<GdbTable> {
    const response = await this.onSpectrum(id, P.pickPeaks, JSON_TYPE, { json: req });
    return (await response.json()) as GdbTable;
  }

  async centerPeak(id: string, req: CenterPeakRequest): Promise<CenteredPeak> {
    const response = await this.onSpectrum(id, P.centerPeak, JSON_TYPE, { json: req });
    return (await response.json()) as CenteredPeak;
  }

  async calibrateSpectrum(id: string, req: CalibrateSpectrumRequest): Promise<CalibrateSpectrumResponse> {
    const response = await this.onSpectrum(id, P.calibrate, JSON_TYPE, { json: req });
    const done = (await response.json()) as CalibrateSpectrumResponse;
    return { ...done, metadata: this.adopt(done.metadata, id) };
  }

  private ensureJobListener(): void {
    this.stopJobListener ??= this.events.listen((ev) => {
      if (ev.type === "job") {
        this.jobs.push(ev);
      }
    });
  }

  private releaseJobListener(): void {
    if (!this.jobs.active && this.stopJobListener) {
      this.stopJobListener();
      this.stopJobListener = null;
    }
  }

  /**
   * Ends the jobs whose last event was sent while the socket was down: their
   * outcome comes from the server's job list. A job the server no longer
   * knows was cut off by a restart.
   */
  private async catchUpJobs(): Promise<void> {
    if (this.jobs.running.length === 0) {
      return;
    }
    const opens = this.events.opens;
    let list: JobInfo[];
    try {
      list = await this.listJobs();
    } catch {
      // While this connection lasts, nothing else would ask again.
      setTimeout(() => {
        if (this.events.isOpen && this.events.opens === opens) {
          void this.catchUpJobs();
        }
      }, this.retryDelay);
      return;
    }
    for (const id of this.jobs.running) {
      const job = list.find((j) => j.id === id);
      const last = job ? lastJobEvent(job) : LOST_JOB;
      if (!last) {
        continue;
      }
      if (last.kind === "finished" && last.exitCode === 0) {
        job?.outputs.forEach((path) => this.fileUpdated({ path, mtimeMs: job.finishedMs ?? 0, byteLen: 0, spectrumIds: [] }));
      }
      this.jobs.push({ jobId: id, event: last });
    }
  }

  /** Files may have been replaced while the socket was down: tells listeners to read open spectra again. */
  private reloadSpectra(): void {
    if (this.fileListeners.size === 0) {
      return;
    }
    for (const [id, s] of this.opened) {
      this.fileUpdated({ path: s.path, mtimeMs: 0, byteLen: 0, spectrumIds: [id] });
    }
  }

  private fileUpdated(ev: FileUpdatedEvent): void {
    for (const fn of [...this.fileListeners]) {
      fn(ev);
    }
  }

  async runJob(req: JobRequest, onEvent: (ev: JobEvent) => void): Promise<JobHandle> {
    this.ensureJobListener();
    this.jobs.expect();
    await this.events.ready(this.openTimeout);
    const opens = this.events.opens;
    let job: JobInfo;
    try {
      job = await this.json<JobInfo>(P.jobs, { json: req });
    } catch (e) {
      this.jobs.abandon();
      this.releaseJobListener();
      throw e;
    }
    const done = this.jobs.attach(job.id, onEvent).then((ev) => {
      this.releaseJobListener();
      return ev;
    });
    if (this.events.opens !== opens) {
      // The socket (re)connected before the job was known here.
      void this.catchUpJobs();
    }
    return {
      job,
      done,
      cancel: () => this.json<JobInfo>(withId(P.job, job.id), { method: "DELETE" }),
    };
  }

  async listJobs(): Promise<JobInfo[]> {
    return this.json(P.jobs);
  }

  async readGdbTable(path: string): Promise<GdbTable> {
    return this.json(P.tab + query({ path }));
  }

  async writeGdbTable(path: string, table: GdbTable): Promise<GdbTable> {
    return this.json(P.tab + query({ path }), { method: "PUT", json: table });
  }

  async readComScript(path: string): Promise<ComScript> {
    return this.json(P.com + query({ path }));
  }

  async writeComScript(path: string, text: string): Promise<ComScript> {
    return this.json(P.com + query({ path }), { method: "PUT", json: { text } });
  }

  async patchComPs(req: PatchPsRequest): Promise<PatchPsResponse> {
    return this.json(P.patchPs, { json: req });
  }

  async inspectConversionDir(dir: string, options?: InspectOptions): Promise<ConversionSpec> {
    return this.json(P.inspect, { json: { dir, ...(options ? { options } : {}) } });
  }

  async conversionFileSize(dir: string, file: string): Promise<number | null> {
    return (await this.json<{ bytes?: number | null }>(P.fileSize, { json: { dir, file } })).bytes ?? null;
  }

  async emitFidCom(spec: ConversionSpec): Promise<string> {
    return (await this.json<FidComText>(P.emit, { json: spec })).text;
  }

  async expandNus(dir: string, spec: ConversionSpec): Promise<string> {
    return (await this.json<{ file: string }>(P.expandNus, { json: { dir, spec } })).file;
  }

  async writeNusMask(dir: string, spec: ConversionSpec): Promise<string> {
    return (await this.json<{ file: string }>(P.nusMask, { json: { dir, spec } })).file;
  }

  async listDirectory(path: string): Promise<DirectoryListing> {
    return this.json(P.list + query({ path }));
  }

  async processingDefaults(fid: string, script?: string, pseudo3d?: boolean): Promise<ProcessingDefaults> {
    return this.json(P.procDefaults, {
      json: { fid, script: script ?? null, ...(pseudo3d ? { pseudo3d: true } : {}) },
    });
  }

  async readProcParm(req: ProcParmReadRequest): Promise<ProcParmLoaded> {
    return this.json(P.procParmRead, { json: req });
  }

  async writeProcParm(req: ProcParmWriteRequest): Promise<ProcParmWritten> {
    return this.json(P.procParmWrite, { json: req });
  }

  async writeProjections(req: ProjectionsRequest): Promise<ProjectionsWritten> {
    return this.json(P.projections, { json: req });
  }

  async extract(req: ExtractRequest): Promise<ExtractWritten> {
    return this.json(P.extract, { json: req });
  }

  async proc1d(req: Proc1dRequest): Promise<Proc1dScript> {
    return this.json(P.proc1d, { json: req });
  }

  async scriptTemplates(): Promise<ScriptTemplates> {
    return this.json(P.templates);
  }

  async macroHeader(req: MacroHeaderRequest): Promise<string> {
    return (await this.json<ProcScriptText>(P.macroHeader, { json: req })).text;
  }

  async quantPlan(req: QuantRequest): Promise<QuantPlan> {
    return this.json(P.quant, { json: req });
  }

  async emitProcScript(params: ProcParams): Promise<string> {
    return (await this.json<ProcScriptText>(P.procEmit, { json: params })).text;
  }

  async parseProcScript(text: string): Promise<ProcParams | null> {
    return (await this.json<ParsedProcScript>(P.procParse, { json: { text } })).params ?? null;
  }

  async nusScript(req: NusScriptRequest): Promise<NusScriptPlan> {
    return this.json(P.nusScript, { json: req });
  }

  async resampleNus(req: ResampleNusRequest): Promise<ResampledNus> {
    return this.json(P.resampleNus, { json: req });
  }

  async parseNusScript(text: string): Promise<NusScriptParams | null> {
    return (await this.json<ParsedProcScript>(P.procParse, { json: { text } })).nus ?? null;
  }

  subscribeFileChanges(onChange: (ev: FileUpdatedEvent) => void): () => void {
    const stop = this.events.listen((ev) => {
      if (ev.type === "fileUpdated") {
        const ids = ev.spectrumIds.flatMap((id) => {
          const mine = this.clientIds(id);
          return mine.length > 0 ? mine : [id];
        });
        onChange({ ...ev, spectrumIds: ids });
      }
    });
    const listener = (ev: FileUpdatedEvent) => onChange(ev);
    this.fileListeners.add(listener);
    return () => {
      this.fileListeners.delete(listener);
      stop();
    };
  }
}

/** What a job lost with its server ends with. */
const LOST_JOB: JobEvent = {
  kind: "failed",
  message: "the server was restarted while this job ran; it did not finish",
};

/** The terminal event of a job that has ended; null while it runs. */
function lastJobEvent(job: JobInfo): JobEvent | null {
  switch (job.state) {
    case "running":
      return null;
    case "finished":
      return { kind: "finished", exitCode: job.exitCode ?? 0 };
    case "cancelled":
      return { kind: "cancelled" };
    case "failed":
      return { kind: "failed", message: job.message ?? "the job failed" };
  }
}

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      q.set(k, String(v));
    }
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

function planeQuery(req: PlaneRequest | undefined): string {
  if (!req) {
    return "";
  }
  const [x, y, z, a] = req.fixedIndices ?? [0, 0, 0, 0];
  return query({
    xAxis: req.xAxis,
    yAxis: req.yAxis,
    x,
    y,
    z,
    a,
    component: req.component,
    x0: req.region?.x[0],
    x1: req.region?.x[1],
    y0: req.region?.y[0],
    y1: req.region?.y[1],
  });
}

/** The server's `{ error }` message, or the raw body text. */
async function errorDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as Partial<ErrorResponse>;
    if (typeof parsed.error === "string") {
      return parsed.error;
    }
  } catch {
    // Not JSON; fall through.
  }
  return text.slice(0, 500);
}
