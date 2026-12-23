import { existsSync, readFileSync } from "node:fs";

import type { TraceSpec } from "@spex/canvas";
import { type Dsp, loadDsp } from "@spex/dsp-wasm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  baselineRange,
  fullPsToSlice,
  psFrameOf,
  psFromPivot,
  psText,
  SliceOverlay,
  sliceP1,
  sliceParts,
  slicePsToFull,
} from "./slice-overlay";
import { VECTOR_ROWS } from "./vector-view";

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

describe("SliceOverlay over the whole plot (a 1D file)", () => {
  /** A camera whose view can move, and the traces' value ranges. */
  function overlay(calibration: unknown = null) {
    const ranges = new Map<string, [number, number]>();
    const along = new Map<string, unknown>();
    const listeners: (() => void)[] = [];
    const camera = {
      view: { x0: -0.5, x1: 7.5, y0: -0.5, y1: VECTOR_ROWS - 0.5 },
      calibration,
      subscribe: (f: () => void) => {
        listeners.push(f);
        return () => {};
      },
    };
    const fake = {
      camera,
      hud: { setPivot: () => {} },
      traces: {
        setTrace: (id: string, spec: { valueRange: [number, number]; along?: unknown }) => {
          ranges.set(id, spec.valueRange);
          along.set(id, spec.along);
        },
        removeTrace: (id: string) => ranges.delete(id),
        setTraceData: () => {},
        updateTrace: (id: string, patch: { valueRange?: [number, number] }) => {
          if (patch.valueRange) ranges.set(id, patch.valueRange);
        },
      },
    };
    const o = new SliceOverlay(fake as unknown as ConstructorParameters<typeof SliceOverlay>[0]);
    const moveTo = (y0: number, y1: number) => {
      camera.view = { ...camera.view, y0, y1 };
      listeners.forEach((f) => f());
    };
    return { o, ranges, along, moveTo };
  }
  const cal = { size: 8, swHz: 1000, origHz: 0, obsMhz: 100 };
  const axis = (domain: "time" | "freq", size: number) => ({ ...cal, size, domain, label: "1H", complex: false });
  const frame = (v: number, n = 8) => ({ width: n, height: 1, noiseMad: null, flags: 0, data: new Float32Array(n).fill(v) });

  it("draws the trace and its zero line at nmrDraw's height, and follows a vertical zoom", () => {
    const { o, ranges, moveTo } = overlay();
    o.setWholePlot("freq");
    o.setScale(10);
    o.setSlice(0, 0, frame(10), cal);
    const [lo, hi] = ranges.get("slice-x")!;
    expect(-lo / (hi - lo)).toBeCloseTo(0.15, 9);
    expect((10 - lo) / (hi - lo)).toBeCloseTo(0.8, 9);
    expect(ranges.get("zero-x")).toEqual([lo, hi]);
    expect(o.plotRange).toEqual([lo, hi]);
    moveTo(VECTOR_ROWS / 2 - 0.5, VECTOR_ROWS - 0.5);
    expect(ranges.get("slice-x")![0]).toBeCloseTo((lo + hi) / 2, 9);
    expect(ranges.get("slice-x")![1]).toBeCloseTo(hi, 9);
    expect(ranges.get("zero-x")).toEqual(ranges.get("slice-x"));
  });

  it("gives a trace of the other domain a scale of its own over the whole width", () => {
    const { o, ranges, along } = overlay([axis("freq", 16), axis("freq", 16)]);
    // A FID of 8 points kept beside its spectrum of 16, whose scale the plot has.
    o.setWholePlot("freq");
    o.setScale(5000);
    o.setSlice(0, 0, frame(10), axis("time", 8));
    o.append();
    o.setSlice(0, 0, frame(5000, 16), axis("freq", 16));
    const height = (id: string, v: number) => {
      const [lo, hi] = ranges.get(id)!;
      return (v - lo) / (hi - lo);
    };
    expect(height("slice-x", 5000)).toBeCloseTo(0.8, 9);
    expect(height("slice-appended-1", 10)).toBeCloseTo(0.8, 9);
    expect(along.get("slice-x")).toBe("camera-x");
    // The view's 8 of 16 points are the first half of the FID.
    expect(along.get("slice-appended-1")).toEqual([-0.5, 3.5]);
    // Two traces of one domain share the scale.
    o.setSlice(0, 0, frame(2500, 16), axis("freq", 16));
    expect(height("slice-x", 2500)).toBeCloseTo(0.15 + 0.325, 9);
  });

  it("lists what is drawn along X for Print/Export: phased, scaled and zoomed, the lowest first", () => {
    const specs = new Map<string, TraceSpec>();
    const camera = { view: { x0: 1.5, x1: 5.5, y0: -0.5, y1: VECTOR_ROWS - 0.5 }, calibration: [cal, cal], subscribe: () => () => {} };
    const traces = {
      get ids() {
        return [...specs.keys()];
      },
      getTrace: (id: string) => specs.get(id),
      setTrace: (id: string, spec: TraceSpec) => specs.set(id, spec),
      setTraceData: (id: string, data: Float32Array) => specs.set(id, { ...specs.get(id)!, data }),
      updateTrace: (id: string, patch: Partial<TraceSpec>) => specs.set(id, { ...specs.get(id)!, ...patch }),
      removeTrace: (id: string) => specs.delete(id),
    };
    const o = new SliceOverlay({ camera, hud: { setPivot: () => {} }, traces } as unknown as ConstructorParameters<typeof SliceOverlay>[0]);
    o.setDsp(dsp);
    o.setWholePlot("freq");
    o.setScale(10);
    o.setSlice(0, 0, frame(10), cal);
    o.append();
    o.setSlice(0, 0, frame(5), cal);
    o.setTrial(new Float32Array(8).fill(2), null);
    // Another part of the workspace may draw with the same renderer.
    traces.setTrace("proj-x", { axis: "x", data: new Float32Array(8), color: [1, 1, 1, 1], valueRange: [0, 1] });
    o.setPhase({ axis: 0, p0: 180, p1: 0, pivotPpm: null, zfht: false });

    const drawn = o.drawnAlongX();
    expect(drawn.map((t) => [t.id, t.color])).toEqual([
      ["slice-appended-1", "appended"],
      ["slice-x", "x"],
      ["zero-x", "zero"],
      ["trial", "trial"],
    ]);
    expect(drawn[0]!.data[3]).toBeCloseTo(-10, 4);
    expect(drawn[1]!.data[3]).toBeCloseTo(-5, 4);
    expect(drawn[1]!.along).toEqual([1.5, 5.5]);
    expect(drawn[1]!.valueRange).toEqual(o.plotRange);
    // The zero line and a trial without an axis span the plot whatever the zoom.
    expect(drawn[2]!.along).toEqual([0, 1]);
    expect(drawn[3]!.along).toEqual([-0.5, 7.5]);
  });

  it("goes back to the rows of a plane", () => {
    const { o, ranges } = overlay();
    o.setWholePlot("freq");
    o.setScale(10);
    o.setWholePlot(null);
    o.setScale(35);
    o.setSlice(0, VECTOR_ROWS / 2 - 0.5, frame(35), cal);
    expect(ranges.get("slice-x")![0]).toBeCloseTo(-50, 6);
    expect(ranges.get("slice-x")![1]).toBeCloseTo(50, 6);
  });
});

describe("SliceOverlay joint phasing (P1-22)", () => {
  const planeCal = { size: 64, swHz: 1000, origHz: 0, obsMhz: 100 };
  function overlay() {
    const traces = new Map<string, Float32Array>();
    const fake = {
      camera: { view: { x0: 0, x1: 63, y0: 0, y1: 31 }, calibration: [planeCal, planeCal], subscribe: () => () => {} },
      hud: { setPivot: () => {} },
      traces: {
        setTrace: (id: string, spec: { data: Float32Array }) => traces.set(id, spec.data),
        removeTrace: (id: string) => traces.delete(id),
        setTraceData: (id: string, data: Float32Array) => traces.set(id, data),
        updateTrace: () => {},
      },
    };
    const o = new SliceOverlay(fake as unknown as ConstructorParameters<typeof SliceOverlay>[0]);
    o.setDsp(dsp);
    return { o, traces };
  }
  const n = 32;
  const line = (at: number) => {
    const re = new Float32Array(n).map((_, i) => Math.exp(-(((i - at) / 2) ** 2)));
    return { width: n, height: 1, noiseMad: null, flags: 0, data: re };
  };
  const ownCal = { size: n, swHz: 500, origHz: 100, obsMhz: 100 };

  it("phases the active and every appended slice with one setPhase", () => {
    const { o, traces } = overlay();
    for (const row of [3, 9, 15]) {
      o.setSlice(0, row, line(row), ownCal);
      o.append();
    }
    o.setSlice(0, 20, line(20), ownCal);
    const before = new Map(traces);
    o.setPhase({ p0: 90, p1: 0, pivotPpm: null, zfht: false, axis: 0 });
    for (const id of ["slice-appended-1", "slice-appended-2", "slice-appended-3", "slice-x"]) {
      expect(traces.get(id)).not.toEqual(before.get(id));
      expect(traces.get(id)).toEqual(dsp.phase1d(before.get(id)!, undefined, 90, 0, undefined, false));
    }
  });

  it("takes the pivot of a point-axis slice from the plot's points, and the newest appended slice when none is active", () => {
    const { o } = overlay();
    // A processed FID row drawn point for point: plot point 12 is point 12 of the row.
    o.setSlice(0, 4, line(10), ownCal, { pointAxis: true });
    const ppm = 1000 / 100 / 64 * (64 - 1 - 12) / 1; // Hz(12) / obs on the plane axis
    const phase = { p0: 10, p1: 90, pivotPpm: ppm, zfht: false, axis: 0 as const };
    expect(o.pivotPoint(phase)).toBeCloseTo(12, 6);
    expect(o.pivotScale(0)).toEqual({ cal: planeCal, size: n });
    expect(o.ps(phase)).toEqual({ p0: 10 - (90 * 12) / n, p1: 90, text: expect.any(String) });
    o.append();
    expect(o.activeSlice).toBeUndefined();
    expect(o.pivotPoint(phase)).toBeCloseTo(12, 6);
    expect(o.pivotScale(0)?.size).toBe(n);
  });
});

describe("phase of an extracted slice (EXT before the slice)", () => {
  // fixtures/golden/phase-ext: HSQC row 81, X points 32-482 of a 1024-point FT, from NMRPipe.
  const dir = new URL("../../../../../fixtures/golden/phase-ext/", import.meta.url);
  const f32 = (name: string) => {
    const b = readFileSync(new URL(name, dir));
    return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  };
  const xAxis = { size: 451, swHz: 3303.22265625, origHz: 3072.174072265625, obsMhz: 600.2369995117188, ftSize: 1024, extX1: 32 };
  const relErr = (a: Float32Array, b: Float32Array) => {
    let d = 0;
    let s = 0;
    for (let i = 0; i < a.length; i++) {
      d += (a[i]! - b[i]!) ** 2;
      s += b[i]! ** 2;
    }
    return Math.sqrt(d / s);
  };

  it("maps between the slice's PS and the script's, and back", () => {
    const frame = psFrameOf(xAxis)!;
    expect(frame).toEqual({ ftSize: 1024, offset: 31 });
    expect(psFrameOf({})).toBeNull();
    const full = slicePsToFull({ p0: 10, p1: -20 }, 451, frame);
    expect(full.p1).toBeCloseTo((-20 * 1024) / 451, 9);
    expect(full.p0).toBeCloseTo(10 - (full.p1 * 31) / 1024, 9);
    const back = fullPsToSlice(full, 451, frame);
    expect(back.p0).toBeCloseTo(10, 9);
    expect(back.p1).toBeCloseTo(-20, 9);
    expect(sliceP1(-30, 451, frame)).toBeCloseTo((-30 * 451) / 1024, 9);
    // No frame, or one smaller than the slice: the slice is the whole vector.
    expect(slicePsToFull({ p0: 1, p1: 2 }, 451, null)).toEqual({ p0: 1, p1: 2 });
    expect(slicePsToFull({ p0: 1, p1: 2 }, 451, { ftSize: 100, offset: 0 })).toEqual({ p0: 1, p1: 2 });
  });

  it("undoes NMRPipe's X P1 error the way the script's PS would", () => {
    const wrong = f32("row81_xp1_30.f32");
    const ref = f32("row81_ref.f32");
    expect(wrong.length).toBe(451);
    // The data was phased with X P1 30 too many; the script's correction is PS -p0 0 -p1 -30.
    const fake = {
      camera: { view: { x0: 0, x1: 450, y0: 0, y1: 10 }, calibration: null, subscribe: () => () => {} },
      hud: { setPivot: () => {} },
      traces: { setTrace: () => {}, removeTrace: () => {}, setTraceData: () => {}, updateTrace: () => {} },
    };
    const o = new SliceOverlay(fake as unknown as ConstructorParameters<typeof SliceOverlay>[0]);
    o.setDsp(dsp);
    o.setSlice(0, 81, { width: 451, height: 1, noiseMad: null, flags: 0, data: wrong }, xAxis);
    for (const pivotPpm of [null, 8.2]) {
      const base = { p0: 0, p1: 0, pivotPpm, zfht: false, axis: 0 as const };
      const phase = o.phaseFromPs(0, -30, base);
      // The row keeps P1 in the script's units; P0 is the phase at the pivot.
      expect(phase.p1).toBe(-30);
      const ps = o.ps(phase)!;
      expect(ps.p0).toBeCloseTo(0, 3);
      expect(ps.p1).toBeCloseTo(-30, 3);
      // What the row draws matches NMRPipe's correctly phased row.
      const slice = o.activeSlice!;
      const pivot = pivotPpm === null ? undefined : o.pivotPoint(phase);
      const drawn = dsp.phase1d(slice.re, undefined, phase.p0, sliceP1(phase.p1, 451, slice.psFrame), pivot, false);
      expect(relErr(drawn, ref)).toBeLessThan(0.01);
    }
    // Before this fix the row's -30 went across the 451 points as is: far off.
    expect(relErr(dsp.phase1d(wrong, undefined, 0, -30, undefined, false), ref)).toBeGreaterThan(0.1);
  });
});
