import { existsSync, readFileSync } from "node:fs";

import { type Dsp, loadDsp } from "@spex/dsp-wasm";
import { beforeAll, describe, expect, it } from "vitest";

import { baselineRange, psFromPivot, psText, SliceOverlay, sliceParts } from "./slice-overlay";

const wasm = new URL("../../../../spex-dsp-wasm/pkg/spex_dsp_bg.wasm", import.meta.url);
let dsp: Dsp;

beforeAll(async () => {
  if (!existsSync(wasm)) {
    throw new Error("@spex/dsp-wasm pkg/ is missing: run `pnpm build:wasm` first");
  }
  dsp = await loadDsp(readFileSync(wasm));
});

describe("slice helpers", () => {
  it("splits interleaved complex slices", () => {
    const frame = { width: 2, height: 1, noiseMad: null, flags: 1, data: new Float32Array([1, 2, 3, 4]) };
    expect(sliceParts(frame)).toEqual({ re: new Float32Array([1, 3]), im: new Float32Array([2, 4]) });
    const real = { ...frame, flags: 0 };
    expect(sliceParts(real)).toEqual({ re: real.data, im: null });
  });

  it("puts value 0 at the slice's row", () => {
    expect(baselineRange(0, 10)).toEqual([-0, 10]);
    expect(baselineRange(0.25, 8)).toEqual([-2, 6]);
  });
});

describe("PS values from a pivot", () => {
  it("are the pivot phase itself without a pivot", () => {
    expect(psFromPivot(37.5, -112, undefined, 512)).toEqual({ p0: 37.5, p1: -112 });
  });

  it("match spex-core PsFlags::from_pivot and phase the same as the pivoted call", () => {
    const n = 512;
    const re = new Float32Array(n).map((_, i) => Math.exp(-(((i - 200) / 6) ** 2)) - 0.5 * Math.exp(-(((i - 380) / 9) ** 2)));
    for (const [p0, p1, pivot] of [
      [-18.5, -112, 256],
      [10, 45.25, 100.4],
      [0, 0, 0],
    ] as const) {
      const ps = psFromPivot(p0, p1, pivot, n);
      expect(ps.p0).toBeCloseTo(p0 - (p1 * pivot) / n, 4);
      const viaPivot = dsp.phase1d(re, undefined, p0, p1, pivot, false);
      const viaPs = dsp.phase1d(re, undefined, ps.p0, ps.p1, undefined, false);
      for (let i = 0; i < n; i++) {
        expect(viaPs[i]).toBeCloseTo(viaPivot[i]!, 3);
      }
      // The text the drawer shows is the WASM PsFlags text, and the TS fallback agrees.
      expect(psText(ps.p0, ps.p1, dsp)).toBe(psText(ps.p0, ps.p1, null));
    }
  });
});

describe("SliceOverlay slices (P1-25)", () => {
  /** Stand-ins for the camera, HUD and trace renderer: only what the overlay calls. */
  function overlay() {
    const traces = new Map<string, { data: Float32Array; color: number[]; along?: unknown }>();
    const fake = {
      camera: {
        view: { x0: 0, x1: 63, y0: 0, y1: 31 },
        calibration: null,
        subscribe: () => () => {},
      },
      hud: { setPivot: () => {} },
      traces: {
        setTrace: (id: string, spec: { data: Float32Array; color: number[]; along?: unknown }) => traces.set(id, { ...spec }),
        removeTrace: (id: string) => traces.delete(id),
        setTraceData: (id: string, data: Float32Array) => {
          traces.get(id)!.data = data;
        },
        updateTrace: () => {},
      },
    };
    const o = new SliceOverlay(fake as unknown as ConstructorParameters<typeof SliceOverlay>[0]);
    return { o, traces };
  }
  const frame = (n: number, v: number) => ({ width: n, height: 1, noiseMad: null, flags: 0, data: new Float32Array(n).fill(v) });
  const cal = { size: 8, swHz: 1000, origHz: 0, obsMhz: 100 };

  it("appends any number of slices and keeps their sources", () => {
    const { o, traces } = overlay();
    expect(o.append()).toBe(0);
    for (let row = 0; row < 3; row++) {
      const source = { path: "test.fid", axis: 0, coords: [0, row, 0, 0] };
      o.setSlice(0, row, frame(8, row), cal, { source, raw: source });
      expect(o.activeSlice?.raw?.coords[1]).toBe(row);
      expect(o.append()).toBe(1);
      expect(o.activeSlice).toBeUndefined();
    }
    expect(o.appended.map((s) => s.at)).toEqual([0, 1, 2]);
    expect([...traces.keys()]).toEqual(["slice-appended-1", "slice-appended-2", "slice-appended-3"]);
    expect(traces.get("slice-appended-2")!.color).toEqual([0.3, 0.88, 0.35, 1]);
    o.setSlice(1, 4, frame(8, 9), cal);
    expect(o.activeSlice?.axis).toBe(1);
    o.clearSlices();
    expect(o.appended).toEqual([]);
    expect(traces.size).toBe(0);
  });

  it("draws a processed slice point for point and Z/A vectors across the plot", () => {
    const { o, traces } = overlay();
    o.setSlice(0, 3, frame(5, 1), cal, { pointAxis: true, processedBy: "proc1d.com" });
    expect(traces.get("slice-x")!.along).toBe("camera-x");
    expect(o.activeSlice?.processedBy).toBe("proc1d.com");
    o.setVector("z", { x: 10, y: 5 }, new Float32Array([1, 2, 3]));
    expect(traces.get("vector-z")!.along).toEqual([-0.5, 2.5]);
    expect(o.getVector("z")?.at).toEqual({ x: 10, y: 5 });
    o.clearVectors();
    expect(traces.has("vector-z")).toBe(false);
    expect(traces.has("slice-x")).toBe(true);
  });
});
