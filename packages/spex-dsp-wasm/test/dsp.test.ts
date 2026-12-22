import { existsSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { type AutoPhaseOptions, type Dsp, loadDsp } from "../src/index";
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

describe("autophase matches phaseNMR", () => {
  const autophaseDir = new URL("autophase/", golden);
  // fixtures/golden/autophase/results.tsv: file, phaseNMR flags, -verb line.
  // Replayed here: the synthetic lines, every case whose window and
  // signal-free region are in points (balance needs bdx in ppm: Rust only).
  const rows = readFileSync(new URL("results.tsv", autophaseDir), "utf8")
    .trim()
    .split("\n")
    .map((l) => l.split("\t") as [string, string, string]);
  const simple = rows.filter(([file, flags]) => {
    const t = flags.split(/\s+/);
    const once = new Set(t.filter((f) => f.startsWith("-"))).size === t.filter((f) => f.startsWith("-")).length;
    return file.startsWith("syn_") && once && !t.includes("-balance") && !/(ppm|Hz|%)$/.test(flagValue(t, "-window") ?? "");
  });

  function flagValue(t: string[], flag: string): string | undefined {
    const i = t.indexOf(flag);
    return i < 0 ? undefined : t[i + 1];
  }

  it("covers enough cases", () => {
    expect(simple.length).toBeGreaterThanOrEqual(60);
  });

  it("gives phaseNMR's P0 (within one step, modulo 360)", () => {
    for (const [file, flags, verb] of simple) {
      const t = flags.split(/\s+/);
      const v = verb.split(/\s+/);
      const at = (k: string) => Number(v[v.indexOf(k) + 1]);
      const ord = Number(flagValue(t, "-ord") ?? -1);
      const bx1 = flagValue(t, "-bx1");
      const step = Number(flagValue(t, "-xP0Step") ?? 1);
      const metric = t.find((f) => ["-sumNeg", "-sum", "-min", "-max", "-rms"].includes(f))!.slice(1);
      const opts: AutoPhaseOptions = {
        x1: at("ix1"),
        xn: at("ixn"),
        y1: at("iy1"),
        yn: at("iyn"),
        p0First: Number(flagValue(t, "-xP0First")),
        p0Last: Number(flagValue(t, "-xP0Last")),
        p0Step: step,
        metric: metric as NonNullable<AutoPhaseOptions["metric"]>,
        adj180: t.includes("-adj180") ? true : t.includes("-noadj180") ? false : null,
        baseline:
          ord < 0
            ? { kind: "none" }
            : bx1 !== undefined
              ? { kind: "region", bx1: Number(bx1), bxn: Number(flagValue(t, "-bxn")) }
              : { kind: "auto", ord, window: Number(flagValue(t, "-window") ?? 8) },
      };
      const { re } = readPipe1D(new URL(file, autophaseDir));
      const got = dsp.autophase(re, undefined, 1, opts);
      const d = Math.abs(got.p0 - Number(v[0]));
      expect(Math.min(d, Math.abs(d - 360)), `${file} ${flags}: ${got.p0} vs ${v[0]}`).toBeLessThanOrEqual(step + 0.005);
      expect(got.region).toEqual([opts.x1, opts.xn, 1, 1]);
      expect(got.curveP0.length).toBe(got.curveScore.length);
    }
  });

  it("splits a plane into rows and defaults like basicAutoPhase.com", () => {
    const { re } = readPipe1D(new URL("syn_a.ft1", autophaseDir));
    const plane = new Float32Array(re.length * 2);
    plane.set(re);
    plane.set(re, re.length);
    const r = dsp.autophase(plane, undefined, 2, {});
    expect(r.region).toEqual([1, re.length, 1, 2]);
    expect(r.curveP0.length).toBe(401);
    expect(r.baseline).toEqual({ kind: "auto", ord: 0, window: 8 });
    expect(() => dsp.autophase(plane, undefined, 3, {})).toThrow(/rows/);
    expect(() => dsp.autophase(re, undefined, 1, { p0Step: 0 })).toThrow(/positive/);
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

describe("fitXy", () => {
  it("fits linear and exponential overlays through spex-core models", () => {
    const xs = new Float32Array([0, 1, 2, 3, 4]);
    const ys = new Float32Array([2, 4.5, 7, 9.5, 12]);
    const sample = new Float32Array([0.5, 2.5]);
    const lin = dsp.fitXy(xs, ys, sample, "linear");
    expect(lin.kind).toBe("linear");
    expect(lin.params["intercept"]).toBeCloseTo(2, 5);
    expect(lin.params["slope"]).toBeCloseTo(2.5, 5);
    expect(lin.rSquared).toBeCloseTo(1, 5);
    expect(lin.curveY[0]).toBeCloseTo(3.25, 4);
    expect(lin.curveY[1]).toBeCloseTo(8.25, 4);

    const exX = new Float32Array([10, 40, 80, 150, 250, 400, 600, 850, 1150, 1500]);
    const exY = Float32Array.from(exX, (x) => 1000 * Math.exp(-0.00145 * x));
    const expFit = dsp.fitXy(exX, exY, new Float32Array([0, 500]), "exponential");
    expect(expFit.kind).toBe("exponential");
    expect(expFit.params["amp"]).toBeCloseTo(1000, 1);
    expect(expFit.params["rate"]).toBeCloseTo(0.00145, 5);
    expect(expFit.curveY[0]).toBeCloseTo(1000, 1);
    expect(expFit.curveY[1]).toBeCloseTo(1000 * Math.exp(-0.725), 1);
  });
});

describe("Phase 3 Wave F WASM exports", () => {
  it("fits evolution tables, simulates 1D lineshapes, pairs IP/AP doublets, and analyzes image stacks", () => {
    const tab = [
      "VARS   INDEX ASS X_PPM Y_PPM HEIGHT Z_A0 Z_A1 Z_A2 Z_A3",
      "FORMAT %5d %s %8.3f %8.3f %+e %7.4f %7.4f %7.4f %7.4f",
      "",
      "    1 G12 8.200 118.500 +1.000000e+05 1.0000 0.7408 0.5488 0.3012",
    ].join("\n");
    const cards = dsp.fitEvolutionTable(tab, new Float32Array([0, 0.1, 0.2, 0.4]), "expDecay2p", []);
    expect(cards.length).toBe(1);
    expect(cards[0]!.rate).toBeCloseTo(3.0, 1);

    const sim = dsp.simulate1dLineshapes(
      new Float32Array([4.0, 5.0, 6.0]),
      [{ label: "P1", kind: "lorentzian", center: 5.0, fwhm: 2.0, height: 10.0 }],
      undefined,
    );
    expect(sim.total[1]).toBeCloseTo(10.0, 3);
    expect(sim.total[0]).toBeCloseTo(5.0, 3);

    const comb = dsp.combineIpAp(new Float32Array([10, 20]), new Float32Array([4, -5]));
    expect(comb.sum).toEqual([14, 15]);
    expect(comb.dif).toEqual([6, 25]);

    const pairs = dsp.pairIpapDoublets(
      [{ index: 1, xPpm: 8.2, yPpm: 118.0 - 46 / 60.818, height: 1e5, assignment: "G12" }],
      [{ index: 1, xPpm: 8.2, yPpm: 118.0 + 46 / 60.818, height: 1e5, assignment: "G12" }],
      60.818,
      { xTolPpm: 0.05, jMinHz: 70, jMaxHz: 120, order: "sumDif" },
    );
    expect(pairs.length).toBe(1);
    expect(pairs[0]!.jHz).toBeCloseTo(92.0, 2);

    const at = (index: number, xPpm: number, yPpm: number) => ({ index, xPpm, yPpm, height: 1e5, assignment: "None" });
    const matched = dsp.matchHsqcTrosy(
      {
        reference: [{ ...at(1, 8.2, 119), height: 0, assignment: "G12" }],
        isotropic: { hsqc: [at(3, 8.2, 118)], trosy: [at(5, 8.2 - 46 / 600, 118 + 46 / 60)] },
        aligned: { hsqc: [at(4, 8.2, 118)], trosy: [at(6, 8.2 - 40 / 600, 118 + 40 / 60)] },
      },
      { xObsMhz: 600, yObsMhz: 60, jMinHz: 60, jMaxHz: 130, maxRdcHz: 40 },
    );
    expect(matched.isotropicShift[1]).toBeCloseTo(-1, 6);
    expect(matched.rows[0]).toMatchObject({ assignment: "G12", isotropic: { hsqcIndex: 3, trosyIndex: 5 } });
    expect(matched.rows[0]!.rdcHz).toBeCloseTo(-12, 6);

    const stack = new Float32Array(2 * 4 * 4).fill(1);
    for (let i = 0; i < 16; i++) {
      stack[i] = i < 8 ? 10 : 1;
      stack[16 + i] = i < 8 ? 5 : 2;
    }
    const axis = new Float32Array([0, 1, 2, 3]);
    const analysis = dsp.analyzeImageStack(
      stack,
      2,
      4,
      4,
      axis,
      axis,
      { kind: "box", x0: 0, y0: 0, x1: 3, y1: 1 },
      0,
      2,
      false,
      false,
    );
    expect(analysis.roiStats.length).toBe(2);
    expect(analysis.roiStats[0]!.pixelCount).toBe(8);
    expect(analysis.roiStats[0]!.mean).toBeCloseTo(10, 4);
    expect(analysis.pca.nComponents).toBe(2);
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
