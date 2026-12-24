import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpDataProvider, HttpRequestError } from "./http";

function plane(values: number[], headers: Record<string, string>): Response {
  return new Response(new Float32Array(values).buffer, {
    status: 200,
    headers: { "Content-Type": "application/octet-stream", ...headers },
  });
}

describe("HttpDataProvider", () => {
  it("requests the health route with the base URL and caller headers", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ status: "ok", version: "1.2.3", jobsUnsupported: null }));
    const provider = new HttpDataProvider({
      baseUrl: "http://host:8787/",
      headers: { Authorization: "Bearer t" },
      fetch: fetchMock,
    });

    await expect(provider.health()).resolves.toEqual({ status: "ok", version: "1.2.3", jobsUnsupported: null });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://host:8787/api/v1/health");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer t");
    expect(headers.get("Accept")).toBe("application/json");
  });

  it("opens a spectrum with a JSON POST", async () => {
    const meta = { id: "s1", path: "2d_real.ft2", dims: 2, axes: [] };
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(meta));
    await expect(new HttpDataProvider({ fetch: fetchMock }).openSpectrum("2d_real.ft2")).resolves.toEqual(
      meta,
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/v1/spectra/open");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ path: "2d_real.ft2" });
  });

  it("reports the server's JSON error message", async () => {
    const provider = new HttpDataProvider({
      fetch: async () => Response.json({ error: "x is outside the workspace" }, { status: 403 }),
    });
    await expect(provider.openSpectrum("x")).rejects.toThrow("HTTP 403 from /api/v1/spectra/open: x is outside the workspace");
  });

  it("fetches a binary plane and reads its dimensions from headers", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      plane([1, 2, 3, 4, 5, 6], { "X-Dim-X": "3", "X-Dim-Y": "2" }),
    );
    const frame = await new HttpDataProvider({ fetch: fetchMock }).fetchPlane("a b/c");

    expect(fetchMock.mock.calls[0]![0]).toBe("/api/v1/spectra/a%20b%2Fc/plane");
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("Accept")).toBe(
      "application/octet-stream",
    );
    expect(frame).toMatchObject({ width: 3, height: 2, noiseMad: null, flags: 0 });
    expect(Array.from(frame.data)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("rejects a plane whose headers are missing", async () => {
    const provider = new HttpDataProvider({ fetch: async () => plane([1], {}) });
    await expect(provider.fetchPlane("x")).rejects.toThrow(/X-Dim-X/);
  });

  it("rejects a plane whose size does not match its headers", async () => {
    const provider = new HttpDataProvider({
      fetch: async () => plane([1, 2, 3], { "X-Dim-X": "2", "X-Dim-Y": "2" }),
    });
    await expect(provider.fetchPlane("x")).rejects.toThrow(/size mismatch/);
  });

  it("surfaces HTTP errors with status and body", async () => {
    const provider = new HttpDataProvider({
      fetch: async () => new Response("no such spectrum", { status: 404 }),
    });
    const error = await provider.fetchPlane("x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpRequestError);
    expect(error).toMatchObject({ status: 404 });
    expect((error as Error).message).toContain("no such spectrum");
  });
});

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  open() {
    this.onopen?.({});
  }
  send(ev: unknown) {
    this.onmessage?.({ data: JSON.stringify(ev) });
  }
  drop() {
    this.onclose?.({});
  }
  close() {
    this.closed = true;
  }
}

const factory = (url: string) => new FakeSocket(url);

describe("HttpDataProvider requests", () => {
  it("encodes plane, slice and strip requests", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetchMock: typeof fetch = async (url, init) => {
      calls.push([String(url), init]);
      if (String(url).includes("/strips")) {
        const b = new ArrayBuffer(4);
        return new Response(b, { status: 200 });
      }
      return plane([1, 2], { "X-Dim-X": "1", "X-Dim-Y": "1", "X-Frame-Flags": "1" });
    };
    const p = new HttpDataProvider({ fetch: fetchMock });
    await p.fetchPlane("s1", {
      xAxis: 0,
      yAxis: 2,
      fixedIndices: [0, 3, 0, 0],
      component: "magnitude",
      region: { x: [1, 5], y: [0, 2] },
    });
    expect(calls[0]![0]).toBe(
      "/api/v1/spectra/s1/plane?xAxis=0&yAxis=2&x=0&y=3&z=0&a=0&component=magnitude&x0=1&x1=5&y0=0&y1=2",
    );
    const slice = await p.fetchSlice1D("s1", { axis: 1, coords: [4, 0, 2, 0], complex: true });
    expect(calls[1]![0]).toBe("/api/v1/spectra/s1/slice1d?axis=1&x=4&y=0&z=2&a=0&complex=true");
    expect(slice.flags).toBe(1);
    expect(Array.from(slice.data)).toEqual([1, 2]);
    await expect(p.fetchStripsBatch("s1", [])).resolves.toEqual([]);
    expect(calls[2]![1]?.method).toBe("POST");
  });

  it("maps files, conversion and close onto their routes", async () => {
    const calls: [string, string | undefined, unknown][] = [];
    const fetchMock: typeof fetch = async (url, init) => {
      calls.push([String(url), init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
      if (init?.method === "DELETE" && String(url).includes("spectra")) {
        return new Response(null, { status: 204 });
      }
      if (String(url).includes("expand-nus")) {
        return Response.json({ file: "ser_full" });
      }
      if (String(url).includes("nus-mask")) {
        return Response.json({ file: "./mask/test%03d.fid" });
      }
      return Response.json(String(url).includes("emit") ? { text: "fid" } : {});
    };
    const p = new HttpDataProvider({ fetch: fetchMock });
    await p.closeSpectrum("s 1");
    await p.readGdbTable("a b.tab");
    await p.writeGdbTable("t.tab", { remarks: [], data: [], vars: ["A"], formats: ["%d"], rows: [[1]] });
    await p.readComScript("x.com");
    await p.writeComScript("x.com", "text");
    await p.patchComPs({ path: "x.com", p0: 1, p1: 2, dim: 0 });
    await p.listDirectory("hsqc dir");
    await p.inspectConversionDir("bruker_2d");
    await expect(p.conversionFileSize("bruker_2d", "./ser")).resolves.toBeNull();
    await expect(p.emitFidCom({} as never)).resolves.toBe("fid");
    await expect(p.expandNus("nus", { input: "./ser_full" } as never)).resolves.toBe("ser_full");
    await expect(p.writeNusMask("nus", { input: "./ser_full" } as never)).resolves.toBe("./mask/test%03d.fid");
    await p.resampleNus({ dir: "hsqc", input: "test.fid", schedule: "nuslist_us", pattern: { kind: "random", count: 64, seed: 3 } });
    expect(calls.map(([u, m]) => `${m ?? "GET"} ${u}`)).toEqual([
      "DELETE /api/v1/spectra/s%201",
      "GET /api/v1/files/tab?path=a+b.tab",
      "PUT /api/v1/files/tab?path=t.tab",
      "GET /api/v1/files/com?path=x.com",
      "PUT /api/v1/files/com?path=x.com",
      "POST /api/v1/files/com/patch-ps",
      "GET /api/v1/files/list?path=hsqc+dir",
      "POST /api/v1/conversion/inspect",
      "POST /api/v1/conversion/file-size",
      "POST /api/v1/conversion/emit",
      "POST /api/v1/conversion/expand-nus",
      "POST /api/v1/conversion/nus-mask",
      "POST /api/v1/processing/nus/resample",
    ]);
    expect(calls[12]![2]).toEqual({ dir: "hsqc", input: "test.fid", schedule: "nuslist_us", pattern: { kind: "random", count: 64, seed: 3 } });
    expect(calls[11]![2]).toEqual({ dir: "nus", spec: { input: "./ser_full" } });
    expect(calls[10]![2]).toEqual({ dir: "nus", spec: { input: "./ser_full" } });
    expect(calls[4]![2]).toEqual({ text: "text" });
    expect(calls[7]![2]).toEqual({ dir: "bruker_2d" });
    expect(calls[8]![2]).toEqual({ dir: "bruker_2d", file: "./ser" });
    await p.inspectConversionDir("bruker_2d", { calibration: "o1" });
    expect(calls[13]![2]).toEqual({ dir: "bruker_2d", options: { calibration: "o1" } });
  });
});

describe("HttpDataProvider processing scripts", () => {
  it("maps defaults, emit and parse onto the processing routes", async () => {
    const calls: [string, unknown][] = [];
    const fetchMock: typeof fetch = async (url, init) => {
      const u = String(url);
      calls.push([u, init?.body === undefined ? undefined : JSON.parse(String(init.body))]);
      if (u.endsWith("/defaults")) {
        return Response.json({ params: { input: "test.fid" }, script: "hsqc/nmrproc.com", notes: [] });
      }
      if (u.endsWith("/emit")) {
        return Response.json({ text: "#!/bin/csh\n" });
      }
      if (u.endsWith("/parm/read")) {
        return Response.json({ params: { input: "test.fid" }, ftScript: "nmr_ft.com", notes: [], text: "t" });
      }
      if (u.endsWith("/parm/write")) {
        return Response.json({ text: "t", notes: [] });
      }
      if (u.endsWith("/header")) {
        return Response.json({ text: "FILE: a" });
      }
      if (u.endsWith("/projections")) {
        return Response.json({ files: [{ pair: "XY", path: "hnco/ftproj/projXY.dat" }] });
      }
      return Response.json(calls.length === 3 ? { params: { input: "a" } } : {});
    };
    const p = new HttpDataProvider({ fetch: fetchMock });
    const d = await p.processingDefaults("hsqc/test.fid");
    expect(d.script).toBe("hsqc/nmrproc.com");
    await expect(p.emitProcScript(d.params)).resolves.toBe("#!/bin/csh\n");
    await expect(p.parseProcScript("x")).resolves.toEqual({ input: "a" });
    // A hand-edited script: the server omits or nulls `params`.
    await expect(p.parseProcScript("y")).resolves.toBeNull();
    // parse's `nus` field: absent here.
    await expect(p.parseNusScript("z")).resolves.toBeNull();
    await p.processingDefaults("hnco/fid/test%03d.fid", "hnco/proc.com");
    await p.processingDefaults("hnco/fid/test%03d.fid", undefined, true);
    const loaded = await p.readProcParm({ path: "hsqc/procParm.txt", fid: "hsqc/test.fid", script: null });
    expect(loaded.ftScript).toBe("nmr_ft.com");
    await expect(
      p.writeProcParm({ path: "hsqc/procParm.txt", fid: "hsqc/test.fid", params: d.params, ftScript: "nmrproc.com" }),
    ).resolves.toEqual({ text: "t", notes: [] });
    await expect(p.writeProjections({ input: "hnco/ft/test%03d.ft3", outDir: "hnco/ftproj" })).resolves.toEqual({
      files: [{ pair: "XY", path: "hnco/ftproj/projXY.dat" }],
    });
    await expect(p.headerText("s1")).resolves.toBe("FILE: a");
    await p.extract({ input: "a.ft3", output: "ext.dat", axes: [0, 2], coords: [0, 5] });
    await p.proc1d({ input: "hsqc/test.fid", axis: 0, coords: [0, 16] });
    await p.scriptTemplates();
    await p.macroHeader({ p0: [1], p1: [], input: "test.fid", output: "test.ft2" });
    expect(calls).toEqual([
      ["/api/v1/processing/defaults", { fid: "hsqc/test.fid", script: null }],
      ["/api/v1/processing/emit", { input: "test.fid" }],
      ["/api/v1/processing/parse", { text: "x" }],
      ["/api/v1/processing/parse", { text: "y" }],
      ["/api/v1/processing/parse", { text: "z" }],
      ["/api/v1/processing/defaults", { fid: "hnco/fid/test%03d.fid", script: "hnco/proc.com" }],
      ["/api/v1/processing/defaults", { fid: "hnco/fid/test%03d.fid", script: null, pseudo3d: true }],
      ["/api/v1/processing/parm/read", { path: "hsqc/procParm.txt", fid: "hsqc/test.fid", script: null }],
      [
        "/api/v1/processing/parm/write",
        { path: "hsqc/procParm.txt", fid: "hsqc/test.fid", params: { input: "test.fid" }, ftScript: "nmrproc.com" },
      ],
      ["/api/v1/processing/projections", { input: "hnco/ft/test%03d.ft3", outDir: "hnco/ftproj" }],
      ["/api/v1/spectra/s1/header", undefined],
      ["/api/v1/processing/extract", { input: "a.ft3", output: "ext.dat", axes: [0, 2], coords: [0, 5] }],
      ["/api/v1/processing/proc1d", { input: "hsqc/test.fid", axis: 0, coords: [0, 16] }],
      ["/api/v1/processing/templates", undefined],
      ["/api/v1/processing/macro-header", { p0: [1], p1: [], input: "test.fid", output: "test.ft2" }],
    ]);
  });
});

describe("HttpDataProvider behind a host's login", () => {
  it("asks for the headers before each request", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json([]));
    let login = "one";
    const p = new HttpDataProvider({
      baseUrl: "/api/spex",
      headers: async () => ({ Authorization: `Bearer ${login}` }),
      fetch: fetchMock,
    });
    await p.listJobs();
    login = "two";
    await p.listJobs();
    expect(fetchMock.mock.calls.map(([url, init]) => [url, new Headers(init?.headers).get("Authorization")])).toEqual([
      ["/api/spex/api/v1/jobs", "Bearer one"],
      ["/api/spex/api/v1/jobs", "Bearer two"],
    ]);
  });

  it("gives the WebSocket a full address when baseUrl is only a path", () => {
    vi.stubGlobal("document", { baseURI: "https://app.example.org/lab/page" });
    try {
      const url = (baseUrl: string) => new HttpDataProvider({ baseUrl }).webSocketUrl();
      expect(url("")).toBe("wss://app.example.org/api/v1/ws");
      expect(url("/api/spex/")).toBe("wss://app.example.org/api/spex/api/v1/ws");
      expect(url("http://127.0.0.1:8787")).toBe("ws://127.0.0.1:8787/api/v1/ws");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fetches a ticket for each connection, and tries again when that fails", async () => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    try {
      const answers: (() => string)[] = [
        () => "t1",
        () => {
          throw new Error("logged out");
        },
        () => "t2",
      ];
      const p = new HttpDataProvider({
        baseUrl: "https://host",
        webSocket: factory,
        webSocketUrl: async (url) => `${url}?ticket=${answers.shift()!()}`,
        reconnectDelayMs: 100,
      });
      const stop = p.subscribeFileChanges(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeSocket.all.map((s) => s.url)).toEqual(["wss://host/api/v1/ws?ticket=t1"]);
      FakeSocket.all[0]!.open();
      FakeSocket.all[0]!.drop();
      await vi.advanceTimersByTimeAsync(100);
      expect(FakeSocket.all).toHaveLength(1);
      expect(answers).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(FakeSocket.all[1]!.url).toBe("wss://host/api/v1/ws?ticket=t2");
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens no socket when nobody listens any more once the ticket is there", async () => {
    FakeSocket.all = [];
    let give: (ticket: string) => void = () => {};
    const p = new HttpDataProvider({
      webSocket: factory,
      webSocketUrl: (url) => new Promise((resolve) => (give = (t) => resolve(url + t))),
    });
    p.subscribeFileChanges(() => {})();
    give("?ticket=late");
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeSocket.all).toHaveLength(0);
    const stop = p.subscribeFileChanges(() => {});
    give("?ticket=new");
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeSocket.all).toHaveLength(1);
    stop();
  });
});

describe("HttpDataProvider events", () => {
  it("shares one socket, delivers file updates and closes when unused", () => {
    FakeSocket.all = [];
    const p = new HttpDataProvider({ baseUrl: "https://host:1/x", webSocket: factory, fetch: async () => new Response() });
    const a = vi.fn();
    const b = vi.fn();
    const stopA = p.subscribeFileChanges(a);
    const stopB = p.subscribeFileChanges(b);
    expect(FakeSocket.all).toHaveLength(1);
    expect(FakeSocket.all[0]!.url).toBe("wss://host:1/x/api/v1/ws");
    const update = { type: "fileUpdated", path: "a.ft2", mtimeMs: 1, byteLen: 2, spectrumIds: ["s1"] };
    FakeSocket.all[0]!.open();
    FakeSocket.all[0]!.send(update);
    FakeSocket.all[0]!.send({ type: "job", jobId: "j1", event: { kind: "started" } });
    expect(a).toHaveBeenCalledTimes(1);
    expect(a.mock.calls[0]![0]).toMatchObject({ path: "a.ft2", spectrumIds: ["s1"] });
    stopA();
    expect(FakeSocket.all[0]!.closed).toBe(false);
    stopB();
    expect(FakeSocket.all[0]!.closed).toBe(true);
  });

  it("reconnects with exponential backoff", () => {
    vi.useFakeTimers();
    try {
      FakeSocket.all = [];
      const p = new HttpDataProvider({ webSocket: factory, reconnectDelayMs: 100, maxReconnectDelayMs: 300 });
      const stop = p.subscribeFileChanges(() => {});
      FakeSocket.all[0]!.drop();
      vi.advanceTimersByTime(99);
      expect(FakeSocket.all).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(2);
      FakeSocket.all[1]!.drop();
      vi.advanceTimersByTime(199);
      expect(FakeSocket.all).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(3);
      FakeSocket.all[2]!.drop();
      vi.advanceTimersByTime(300);
      expect(FakeSocket.all).toHaveLength(4);
      FakeSocket.all[3]!.open();
      FakeSocket.all[3]!.drop();
      vi.advanceTimersByTime(100);
      expect(FakeSocket.all).toHaveLength(5);
      stop();
      FakeSocket.all[4]!.drop();
      vi.advanceTimersByTime(1000);
      expect(FakeSocket.all).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a job, buffering events that arrive before its id", async () => {
    FakeSocket.all = [];
    let socket: FakeSocket | undefined;
    const fetchMock: typeof fetch = async (url, init) => {
      if (init?.method === "DELETE") {
        return Response.json({ id: "j7", state: "running" });
      }
      // The server emits `started` before the POST returns.
      socket!.send({ type: "job", jobId: "j7", event: { kind: "started" } });
      socket!.send({ type: "job", jobId: "j6", event: { kind: "started" } });
      return Response.json({ id: "j7", state: "running", cwd: ".", outputs: [], startedMs: 0 });
    };
    const p = new HttpDataProvider({
      webSocket: (url) => {
        socket = new FakeSocket(url);
        queueMicrotask(() => socket!.open());
        return socket;
      },
      fetch: fetchMock,
    });
    const events: unknown[] = [];
    const handle = await p.runJob({ scriptPath: "nmrproc.com" }, (ev) => events.push(ev));
    expect(handle.job.id).toBe("j7");
    socket!.send({ type: "job", jobId: "j7", event: { kind: "log", stream: "stdout", line: "hi" } });
    socket!.send({ type: "job", jobId: "j7", event: { kind: "finished", exitCode: 0 } });
    await expect(handle.done).resolves.toEqual({ kind: "finished", exitCode: 0 });
    expect(events).toEqual([
      { kind: "started" },
      { kind: "log", stream: "stdout", line: "hi" },
      { kind: "finished", exitCode: 0 },
    ]);
    expect(socket!.closed).toBe(true);
    await expect(handle.cancel()).resolves.toMatchObject({ id: "j7" });
  });

  it("releases the socket when a job fails to start", async () => {
    FakeSocket.all = [];
    const p = new HttpDataProvider({
      webSocket: (url) => {
        const s = new FakeSocket(url);
        queueMicrotask(() => s.open());
        return s;
      },
      fetch: async () => Response.json({ error: "NMRPipe not configured: x" }, { status: 503 }),
    });
    await expect(p.runJob({ text: "x", cwd: "." }, () => {})).rejects.toThrow(/503.*NMRPipe not configured/);
    expect(FakeSocket.all[0]!.closed).toBe(true);
  });
});

/** A server that can restart: it then knows no spectrum and no job. */
class FakeServer {
  boot = 1;
  jobs: Record<string, unknown>[] = [];
  open = new Map<string, string>();
  calls: string[] = [];
  failJobList = 0;
  /** While true, every request fails as if nothing listened. */
  down = false;

  restart() {
    this.boot++;
    this.jobs = [];
    this.open.clear();
  }

  fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    this.calls.push(`${method} ${url}`);
    if (this.down) {
      throw new TypeError("fetch failed");
    }
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.endsWith("/spectra/open")) {
      const { path } = JSON.parse(String(init?.body)) as { path: string };
      if (path === "gone.ft2") {
        return json({ error: "not found: gone.ft2" }, 404);
      }
      const known = [...this.open].find(([, p]) => p === path)?.[0];
      const id = known ?? `s${this.boot}-${this.open.size + 1}`;
      this.open.set(id, path);
      return json({ id, path });
    }
    if (url.endsWith("/jobs")) {
      if (method === "POST") {
        const job = { id: `j${this.boot}-${this.jobs.length + 1}`, state: "running", outputs: ["out.ft2"], exitCode: null, message: null };
        this.jobs.push(job);
        return json(job);
      }
      return this.failJobList-- > 0 ? json({ error: "busy" }, 500) : json(this.jobs);
    }
    const id = /spectra\/([^/?]+)/.exec(url)?.[1] ?? "";
    const path = this.open.get(id);
    if (!path) {
      return json({ error: `unknown spectrum id: ${id}` }, 404);
    }
    if (method === "DELETE") {
      this.open.delete(id);
      return new Response(null, { status: 204 });
    }
    return url.endsWith("/header") ? json({ text: `header of ${path}` }) : json({ id, path });
  }) as typeof fetch;
}

describe("HttpDataProvider after a lost connection", () => {
  const setup = () => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    const server = new FakeServer();
    const p = new HttpDataProvider({ webSocket: factory, fetch: server.fetch, reconnectDelayMs: 100 });
    const latest = () => FakeSocket.all[FakeSocket.all.length - 1]!;
    const startJob = async (events: unknown[]) => {
      const starting = p.runJob({ scriptPath: "a.com" }, (ev) => events.push(ev));
      latest().open();
      return starting;
    };
    const reconnect = async () => {
      latest().drop();
      await vi.advanceTimersByTimeAsync(100);
      latest().open();
      await vi.advanceTimersByTimeAsync(0);
    };
    return { server, p, latest, startJob, reconnect };
  };
  afterEach(() => vi.useRealTimers());

  it("fails a job the restarted server does not know", async () => {
    const { server, startJob, latest } = setup();
    const events: { kind: string; line?: string }[] = [];
    const job = await startJob(events);
    server.restart();
    latest().drop();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "log", line: expect.stringContaining("connection to the server lost") });
    await vi.advanceTimersByTimeAsync(100);
    latest().open();
    await expect(job.done).resolves.toMatchObject({ kind: "failed", message: expect.stringContaining("restarted") });
    expect(events.at(-1)?.kind).toBe("failed");
    // Nothing listens any more: the socket is released.
    expect(latest().closed).toBe(true);
  });

  it.each([
    [{ state: "finished", exitCode: 0 }, { kind: "finished", exitCode: 0 }],
    [{ state: "finished", exitCode: 3 }, { kind: "finished", exitCode: 3 }],
    [{ state: "cancelled" }, { kind: "cancelled" }],
    [{ state: "failed", message: "no output" }, { kind: "failed", message: "no output" }],
  ])("reads the outcome of a job that ended meanwhile: %o", async (ended, last) => {
    const { server, p, startJob, reconnect } = setup();
    const files: string[] = [];
    p.subscribeFileChanges((ev) => files.push(ev.path));
    const job = await startJob([]);
    Object.assign(server.jobs[0]!, ended);
    await reconnect();
    await expect(job.done).resolves.toEqual(last);
    expect(files).toEqual("exitCode" in last && last.exitCode === 0 ? ["out.ft2"] : []);
  });

  it("goes on following a job that still runs, also when the first question fails", async () => {
    const { server, startJob, reconnect, latest } = setup();
    server.failJobList = 1;
    const events: unknown[] = [];
    const job = await startJob(events);
    await reconnect();
    const asked = () => server.calls.filter((c) => c === "GET /api/v1/jobs").length;
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(asked()).toBe(2);
    latest().send({ type: "job", jobId: job.job.id, event: { kind: "finished", exitCode: 0 } });
    await expect(job.done).resolves.toEqual({ kind: "finished", exitCode: 0 });
  });

  it("keeps a spectrum's id across a server restart", async () => {
    const { server, p } = setup();
    const a = await p.openSpectrum("a.ft2");
    const b = await p.openSpectrum("b.ft2");
    server.restart();
    // The restarted server gives its first id to another file.
    await p.openSpectrum("c.ft2");
    const texts = await Promise.all([p.headerText(a.id), p.headerText(a.id), p.headerText(b.id)]);
    expect(texts).toEqual(["header of a.ft2", "header of a.ft2", "header of b.ft2"]);
    expect(server.calls.filter((c) => c.endsWith("/spectra/open"))).toHaveLength(5);
    expect((await p.getSpectrum(a.id)).id).toBe(a.id);
    // Opening the file again names the same spectrum.
    expect((await p.openSpectrum("a.ft2")).id).toBe(a.id);
    // The server's events name its new id; listeners get theirs.
    const seen: string[][] = [];
    p.subscribeFileChanges((ev) => seen.push(ev.spectrumIds));
    FakeSocket.all[0]!.open();
    const now = [...server.open].find(([, path]) => path === "a.ft2")![0];
    expect(now).not.toBe(a.id);
    FakeSocket.all[0]!.send({ type: "fileUpdated", path: "a.ft2", mtimeMs: 1, byteLen: 2, spectrumIds: [now] });
    expect(seen).toEqual([[a.id]]);
    // Closing works on the new id, and also when the server forgot it again.
    await p.closeSpectrum(a.id);
    expect(server.open.has(now)).toBe(false);
    server.restart();
    await expect(p.closeSpectrum(b.id)).resolves.toBeUndefined();
  });

  it("still reports a 404 that opening again does not cure", async () => {
    const { server, p } = setup();
    await expect(p.headerText("never-opened")).rejects.toMatchObject({ status: 404 });
    const a = await p.openSpectrum("a.ft2");
    server.restart();
    server.open.set = () => server.open; // the file cannot be opened any more
    await expect(p.headerText(a.id)).rejects.toMatchObject({ status: 404 });
    await expect(p.openSpectrum("gone.ft2")).rejects.toMatchObject({ status: 404 });
  });

  it("has open spectra read again after a reconnect, not on the first connection", async () => {
    const { p, latest, reconnect } = setup();
    const a = await p.openSpectrum("a.ft2");
    const seen: unknown[] = [];
    p.subscribeFileChanges((ev) => seen.push(ev.spectrumIds));
    latest().open();
    expect(seen).toEqual([]);
    await reconnect();
    expect(seen).toEqual([[a.id]]);
  });
});
