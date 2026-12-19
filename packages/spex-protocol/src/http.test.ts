import { describe, expect, it, vi } from "vitest";

import { HttpDataProvider, HttpRequestError } from "./http";

function plane(values: number[], headers: Record<string, string>): Response {
  return new Response(new Float32Array(values).buffer, {
    status: 200,
    headers: { "Content-Type": "application/octet-stream", ...headers },
  });
}

describe("HttpDataProvider", () => {
  it("requests the health route with the base URL and caller headers", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ status: "ok", version: "1.2.3" }));
    const provider = new HttpDataProvider({
      baseUrl: "http://host:8787/",
      headers: { Authorization: "Bearer t" },
      fetch: fetchMock,
    });

    await expect(provider.health()).resolves.toEqual({ status: "ok", version: "1.2.3" });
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
      "POST /api/v1/conversion/emit",
      "POST /api/v1/conversion/expand-nus",
      "POST /api/v1/conversion/nus-mask",
      "POST /api/v1/processing/nus/resample",
    ]);
    expect(calls[11]![2]).toEqual({ dir: "hsqc", input: "test.fid", schedule: "nuslist_us", pattern: { kind: "random", count: 64, seed: 3 } });
    expect(calls[10]![2]).toEqual({ dir: "nus", spec: { input: "./ser_full" } });
    expect(calls[9]![2]).toEqual({ dir: "nus", spec: { input: "./ser_full" } });
    expect(calls[4]![2]).toEqual({ text: "text" });
    expect(calls[7]![2]).toEqual({ dir: "bruker_2d" });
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
    ]);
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

  it("reconnects with exponential backoff and re-sends nothing", () => {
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
