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
