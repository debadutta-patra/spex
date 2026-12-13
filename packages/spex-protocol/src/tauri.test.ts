import { describe, expect, expectTypeOf, it } from "vitest";

import { decodeTauriPlaneFrame, type HealthResponse, type SpectrumMetadata } from "./index";
import type { commands, SpectrumMetadata as TauriSpectrumMetadata } from "./generated/tauri";
import { TauriDataProvider, toSpectrumMetadata, type TauriCommands } from "./tauri";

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
    { label: "HN", size: 128, swHz: 4800, origHz: 4800.78, obsMhz: 800.13 },
    { label: "N15", size: 64, swHz: 2400, origHz: 8513.4, obsMhz: 81.08 },
  ],
};

const stubCommands = (planePayload: unknown, meta = META): TauriCommands => ({
  spexHealth: async () => ({ status: "ok", version: "0.1.0" }),
  spexOpenSpectrum: async () => meta,
  spexGetPlane: async () => planePayload,
});

describe("TauriDataProvider", () => {
  it("returns the backend health report", async () => {
    const provider = new TauriDataProvider({ commands: stubCommands(null) });
    await expect(provider.health()).resolves.toEqual({ status: "ok", version: "0.1.0" });
  });

  it("opens a spectrum and passes metadata through", async () => {
    const provider = new TauriDataProvider({ commands: stubCommands(null) });
    await expect(provider.openSpectrum("2d_real.ft2")).resolves.toEqual(META);
  });

  it("rejects metadata with null (non-finite) calibration", async () => {
    const bad = { ...META, axes: [{ ...META.axes[0]!, swHz: null }] };
    const provider = new TauriDataProvider({ commands: stubCommands(null, bad) });
    await expect(provider.openSpectrum("x")).rejects.toThrow(/non-finite/);
  });

  it("decodes the frame header and payload", async () => {
    const provider = new TauriDataProvider({
      commands: stubCommands(frame(2, 2, 0.25, 0, [0, 1, -1, 2.5])),
    });
    const plane = await provider.fetchPlane("hello");
    expect(plane).toMatchObject({ width: 2, height: 2, noiseMad: 0.25, flags: 0 });
    expect(Array.from(plane.data)).toEqual([0, 1, -1, 2.5]);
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
});
