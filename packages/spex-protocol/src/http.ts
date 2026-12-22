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
  type Proc1dRequest,
  type Proc1dScript,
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
  quant: "/api/v1/processing/quant",
  jobs: "/api/v1/jobs",
  job: "/api/v1/jobs/{id}",
  ws: "/api/v1/ws",
} as const satisfies Record<string, keyof paths>;

type ErrorResponse = components["schemas"]["ErrorResponse"];
type FidComText = components["schemas"]["FidComText"];
type ProcScriptText = components["schemas"]["ProcScriptText"];
type ParsedProcScript = components["schemas"]["ParsedProcScript"];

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
  /** Extra headers sent with every request, e.g. auth for embedded use. */
  headers?: HeadersInit;
  /** Injected fetch, for tests and non-browser hosts. Default: globalThis.fetch. */
  fetch?: typeof fetch;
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
 * reconnects with exponential backoff and re-sends nothing: clients refetch. */
class EventSocket {
  private socket: WebSocketLike | null = null;
  private open = false;
  private waiters: Array<() => void> = [];
  private readonly listeners = new Set<(ev: ServiceEvent) => void>();
  private delay: number;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly url: () => string,
    private readonly factory: (url: string) => WebSocketLike,
    private readonly firstDelay: number,
    private readonly maxDelay: number,
  ) {
    this.delay = firstDelay;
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
    if (this.socket || this.timer || this.listeners.size === 0) {
      return;
    }
    const socket = this.factory(this.url());
    this.socket = socket;
    socket.onopen = () => {
      this.open = true;
      this.delay = this.firstDelay;
      const waiters = this.waiters.splice(0);
      waiters.forEach((w) => w());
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
      this.open = false;
      if (this.listeners.size === 0) {
        return;
      }
      this.timer = setTimeout(() => {
        this.timer = null;
        this.connect();
      }, this.delay);
      this.delay = Math.min(this.delay * 2, this.maxDelay);
    };
  }

  private shutdown(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.open = false;
    this.delay = this.firstDelay;
    socket?.close();
  }
}

export class HttpDataProvider implements SpectrumDataProvider {
  private readonly baseUrl: string;
  private readonly headers: HeadersInit;
  private readonly fetchImpl: typeof fetch;
  private readonly events: EventSocket;
  private readonly jobs = new JobEventRouter();
  private readonly openTimeout: number;
  private stopJobListener: (() => void) | null = null;

  constructor(options: HttpDataProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
    this.headers = options.headers ?? {};
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.openTimeout = options.socketOpenTimeoutMs ?? 5000;
    const factory = options.webSocket ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.events = new EventSocket(
      () => this.webSocketUrl(),
      factory,
      options.reconnectDelayMs ?? 500,
      options.maxReconnectDelayMs ?? 10_000,
    );
  }

  /** `ws(s)://` URL of the event stream. */
  webSocketUrl(): string {
    const origin =
      this.baseUrl ||
      (typeof location === "undefined" ? "http://localhost" : `${location.protocol}//${location.host}`);
    return origin.replace(/^http/, "ws") + P.ws;
  }

  private async request(
    path: string,
    accept: string,
    init: { method?: string; json?: unknown } = {},
  ): Promise<Response> {
    const url = this.baseUrl + path;
    const headers = new Headers(this.headers);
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
    const response = await this.request(path, "application/json", init);
    return (await response.json()) as T;
  }

  async health(): Promise<HealthResponse> {
    return this.json(P.health);
  }

  async openSpectrum(path: string): Promise<SpectrumMetadata> {
    return this.json(P.open, { json: { path } });
  }

  async getSpectrum(id: string): Promise<SpectrumMetadata> {
    return this.json(withId(P.spectrum, id));
  }

  async headerText(id: string): Promise<string> {
    return (await this.json<{ text: string }>(withId(P.header, id))).text;
  }

  async closeSpectrum(id: string): Promise<void> {
    await this.request(withId(P.spectrum, id), "application/json", { method: "DELETE" });
  }

  async fetchPlane(id: string, req?: PlaneRequest): Promise<PlaneFrame> {
    const response = await this.request(withId(P.plane, id) + planeQuery(req), "application/octet-stream");
    return decodeHttpPlane(await response.arrayBuffer(), response.headers);
  }

  async fetchSlice1D(id: string, req: Slice1DRequest): Promise<Slice1DFrame> {
    const [x, y, z, a] = req.coords ?? [0, 0, 0, 0];
    const q = query({ axis: req.axis, x, y, z, a, complex: req.complex ?? false });
    const response = await this.request(withId(P.slice, id) + q, "application/octet-stream");
    return decodeHttpPlane(await response.arrayBuffer(), response.headers);
  }

  async fetchStripsBatch(id: string, reqs: StripRequest[]): Promise<StripFrame[]> {
    const response = await this.request(withId(P.strips, id), "application/octet-stream", { json: reqs });
    return decodeStripBatch(await response.arrayBuffer());
  }

  async stripsFromTable(id: string, req: StripsFromTableRequest): Promise<StripFrame[]> {
    const response = await this.request(withId(P.stripsFromTable, id), "application/octet-stream", { json: req });
    return decodeStripBatch(await response.arrayBuffer());
  }

  async fetchProjection(id: string, req: SpectrumProjectionRequest): Promise<PlaneFrame> {
    const response = await this.request(withId(P.projection, id), "application/octet-stream", { json: req });
    return decodeHttpPlane(await response.arrayBuffer(), response.headers);
  }

  async pickPeaks(id: string, req: PickPeaksRequest = {}): Promise<GdbTable> {
    return this.json(withId(P.pickPeaks, id), { json: req });
  }

  async centerPeak(id: string, req: CenterPeakRequest): Promise<CenteredPeak> {
    return this.json(withId(P.centerPeak, id), { json: req });
  }

  async calibrateSpectrum(id: string, req: CalibrateSpectrumRequest): Promise<CalibrateSpectrumResponse> {
    return this.json(withId(P.calibrate, id), { json: req });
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

  async runJob(req: JobRequest, onEvent: (ev: JobEvent) => void): Promise<JobHandle> {
    this.ensureJobListener();
    this.jobs.expect();
    await this.events.ready(this.openTimeout);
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

  async inspectConversionDir(dir: string): Promise<ConversionSpec> {
    return this.json(P.inspect, { json: { dir } });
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
    return this.events.listen((ev) => {
      if (ev.type === "fileUpdated") {
        onChange(ev);
      }
    });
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
