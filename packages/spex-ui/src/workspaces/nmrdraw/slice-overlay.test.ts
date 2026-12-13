import { existsSync, readFileSync } from "node:fs";

import { type Dsp, loadDsp } from "@spex/dsp-wasm";
import { beforeAll, describe, expect, it } from "vitest";

import { baselineRange, psFromPivot, psText, sliceParts } from "./slice-overlay";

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
