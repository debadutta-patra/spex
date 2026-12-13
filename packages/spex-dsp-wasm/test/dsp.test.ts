import { existsSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { type Dsp, loadDsp } from "../src/index";
import cases from "./ps-flags-cases.json";
import { maxRelativeError, readPipe1D } from "./pipe-file";

const wasmFile = new URL("../pkg/spex_dsp_bg.wasm", import.meta.url);
const nmrpipe = new URL("../../../crates/spex-core/tests/data/nmrpipe/ht/", import.meta.url);
const golden = new URL("../../../fixtures/golden/", import.meta.url);

let dsp: Dsp;

beforeAll(async () => {
  if (!existsSync(wasmFile)) {
    throw new Error("pkg/ is missing: run `pnpm build:wasm` first");
  }
  dsp = await loadDsp(readFileSync(wasmFile));
});

/** The real 512-point spectrum the NMRPipe HT/PS references start from. */
function real1d(): Float32Array {
  const { re, im } = readPipe1D(new URL("1d_real.ft1", golden));
  expect(im).toBeUndefined();
  return re;
}

function reference(name: string) {
  const v = readPipe1D(new URL(name, nmrpipe));
  if (!v.im) throw new Error(`${name} should be complex`);
  return { re: v.re, im: v.im };
}

describe("loadDsp", () => {
  it("returns one shared instance", async () => {
    expect(await loadDsp()).toBe(dsp);
  });
});

describe("phase1d matches NMRPipe HT + PS", () => {
  it("htps.ft1: HT -ps0-0 | PS -p0 37.5 -p1 -112.0", () => {
    const want = reference("htps.ft1");
    const got = dsp.phase1d(real1d(), undefined, 37.5, -112.0, undefined, false);
    expect(maxRelativeError(got, want.re)).toBeLessThanOrEqual(1e-5);
  });

  it("htps.ft1 from the HT output's own imaginary part", () => {
    const ht = reference("ht.ft1");
    const got = dsp.phase1d(ht.re, ht.im, 37.5, -112.0, undefined, false);
    expect(maxRelativeError(got, reference("htps.ft1").re)).toBeLessThanOrEqual(1e-5);
  });

  it("htps.ft1 with the same phase expressed about a pivot", () => {
    const real = real1d();
    const direct = dsp.phase1d(real, undefined, 37.5, -112.0, undefined, false);
    // p0 at point 256 of 512 = 37.5 + (-112) * 256 / 512.
    const pivoted = dsp.phase1d(real, undefined, -18.5, -112.0, 256, false);
    expect(pivoted).toEqual(direct);
    expect(dsp.phase1d(real, undefined, 37.5, -112.0, 0, false)).toEqual(direct);
  });

  it("ht500zfps.ft1: HT -zf on 500 points | PS -p0 -61.25 -p1 245.5", () => {
    const want = reference("ht500zfps.ft1");
    const got = dsp.phase1d(real1d().subarray(0, 500), undefined, -61.25, 245.5, undefined, true);
    expect(maxRelativeError(got, want.re)).toBeLessThanOrEqual(1e-5);
  });

  it("returns arrays JavaScript owns", () => {
    const real = real1d();
    const a = dsp.phase1d(real, undefined, 10, 20, undefined, false);
    const b = dsp.phase1d(real, undefined, 50, 0, undefined, false);
    expect(a).toBeInstanceOf(Float32Array);
    expect(a.buffer).not.toBe(b.buffer);
    // A view into WASM memory would sit in a much larger buffer.
    expect(a.buffer.byteLength).toBe(a.byteLength);
    expect(a).toEqual(dsp.phase1d(real, undefined, 10, 20, undefined, false));
  });

  it("rejects bad input", () => {
    const re = new Float32Array(8);
    expect(() => dsp.phase1d(re, new Float32Array(7), 0, 0, undefined, false)).toThrow(/length/);
    expect(() => dsp.phase1d(re, undefined, Number.NaN, 0, undefined, false)).toThrow(/finite/);
    expect(() => dsp.psFlags(0, Infinity)).toThrow(/finite/);
  });
});

describe("psFlags", () => {
  // The same table is checked against PsFlags' Display in
  // crates/spex-core/src/wasm.rs, so the two always agree.
  it.each(cases)("PS for ($p0, $p1)", ({ p0, p1, text }) => {
    expect(dsp.psFlags(p0, p1)).toBe(text);
  });
});

describe("noiseMad", () => {
  it("is 1.4826 x the median absolute deviation, ignoring non-finite values", () => {
    const v = new Float32Array([1, 2, 3, 4, 5, 1000, Number.NaN, Infinity]);
    expect(dsp.noiseMad(v)).toBeCloseTo(1.4826 * 2, 5);
    expect(dsp.noiseMad(new Float32Array([0, 1, 2, 3, 4]))).toBeCloseTo(1.4826, 5);
    expect(dsp.noiseMad(new Float32Array())).toBe(0);
  });
});

describe("performance", () => {
  // Logged, not asserted: CI runners are too noisy for a timing gate.
  it("phases a 32,768-point slice (median of 50 runs)", () => {
    const n = 32_768;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      re[i] = Math.cos(i * 0.01) * Math.exp(-i / 4000);
      im[i] = Math.sin(i * 0.01) * Math.exp(-i / 4000);
    }
    const median = (run: (k: number) => void) => {
      for (let k = 0; k < 5; k++) run(k); // warm-up
      const times: number[] = [];
      for (let k = 0; k < 50; k++) {
        const t = performance.now();
        run(k);
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      return (times[24]! + times[25]!) / 2;
    };
    const complex = median((k) => dsp.phase1d(re, im, k, -k, n / 2, false));
    const hilbert = median((k) => dsp.phase1d(re, undefined, k, -k, n / 2, false));
    console.log(
      `phase1d, ${n} points, median of 50: ${complex.toFixed(3)} ms with im, ` +
        `${hilbert.toFixed(3)} ms with HT (target < 2 ms with im)`,
    );
    expect(complex).toBeGreaterThan(0);
  });
});
