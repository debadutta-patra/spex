import { describe, expect, it } from "vitest";

import { bruker2dSpec, brukerSeriesSpec } from "./fixtures.test-util";
import {
  changedFields,
  convertedSize,
  expectedOrigHz,
  isComplexMode,
  asCount,
  axisModes,
  parseTauList,
  seriesAxis,
  swapDims,
  withDim,
  withDimCount,
  withOptions,
  withSeries,
} from "./spec-edit";

describe("pseudo-3D series", () => {
  it("is the Real axis of a 3D with a tau list", () => {
    const spec = brukerSeriesSpec();
    expect(seriesAxis(spec)).toBe(1);
    expect(seriesAxis({ ...spec, tauList: null })).toBe(0);
    expect(seriesAxis(bruker2dSpec())).toBe(0);
    // Another mode on that axis: ordinary data again.
    expect(withDim(spec, 1, { mode: "Complex" }).tauList).toBeNull();
    expect(withDim(spec, 2, { carPpm: 119 }).tauList).toEqual(spec.tauList);
  });

  it("swaps Y and Z when the other loop is chosen, and back", () => {
    const spec = brukerSeriesSpec();
    const outer = withSeries(spec, 2);
    expect(outer.dims.map((d) => d.label)).toEqual(["HN", "15N", "Tau"]);
    expect(outer.tauList).toEqual(spec.tauList);
    expect(withSeries(outer, 1)).toEqual(spec);
    expect(withSeries(spec, 1)).toEqual(spec);
    expect(withSeries(spec, 0).tauList).toBeNull();
  });

  it("makes an axis of ordinary data a series with numbered planes", () => {
    const spec = withDim({ ...brukerSeriesSpec(), tauList: null }, 1, { mode: "Complex", t: 2 });
    const next = withSeries(spec, 1);
    expect(next.dims[1]).toMatchObject({ mode: "Real", n: 4, t: 4 });
    expect(next.tauList).toEqual([1, 2, 3, 4]);
    expect(withSeries(bruker2dSpec(), 1).tauList).toBeNull();
  });

  it("reads tau values with TopSpin's units", () => {
    expect(parseTauList("20m, 0.3\n1.5s 300u 5")).toEqual([20, 0.3, 1500, expect.closeTo(0.3), 5]);
    expect(parseTauList("  ")).toEqual([]);
    for (const text of ["20x", "bf ppm", "1 2 -", "1e999s2"]) {
      expect(parseTauList(text), text).toBeNull();
    }
  });
});

describe("withDim / withOptions", () => {
  it("patches one axis and leaves the original untouched", () => {
    const spec = bruker2dSpec();
    const next = withDim(spec, 1, { carPpm: 120, label: "N15" });
    expect(next.dims[1]).toMatchObject({ carPpm: 120, label: "N15", n: 32 });
    expect(next.dims[0]).toBe(spec.dims[0]);
    expect(spec.dims[1]!.carPpm).toBeCloseTo(118.005, 3);
    expect(withDim(spec, 5, { n: 1 })).toBe(spec);
  });

  it("patches vendor options but never the vendor tag", () => {
    const next = withOptions(bruker2dSpec(), { bigEndian: true, vendor: "varian" } as never);
    expect(next.options).toMatchObject({ vendor: "bruker", bigEndian: true, float64: false });
  });
});

describe("bruker's other edits", () => {
  it("keeps the valid points at all there are, unless some were left out", () => {
    const spec = bruker2dSpec();
    expect(withDim(spec, 0, { n: 128 }).dims[0]!.t).toBe(64);
    expect(withDim(spec, 1, { mode: "Real" }).dims[1]!.t).toBe(32);
    const fewer = withDim(spec, 0, { t: 100 });
    expect(withDim(fewer, 0, { n: 512 }).dims[0]!.t).toBe(100);
  });

  it("swaps axes and refuses axes that are not there", () => {
    const spec = brukerSeriesSpec();
    const swapped = swapDims(spec, 1, 2);
    expect(swapped.dims.map((d) => d.label)).toEqual(["HN", "15N", "Tau"]);
    expect(swapped.tauList).toEqual(spec.tauList);
    expect(swapDims(swapped, 1, 2)).toEqual(spec);
    expect(swapDims(spec, 1, 3)).toBe(spec);
  });

  it("changes the dimension count and the proposed output with it", () => {
    const spec = bruker2dSpec();
    const three = withDimCount(spec, 3);
    expect(three.dims).toHaveLength(3);
    expect(three.dims[2]).toMatchObject({ n: 1, t: 1, mode: "Real" });
    expect(three.output).toBe("./fid/test%03d.fid");
    expect(withDimCount(three, 2)).toEqual({ ...spec, tauList: null });
    expect(withDimCount({ ...spec, output: "./mine.fid" }, 3).output).toBe("./mine.fid");
  });

  it("makes an axis one of numbered experiments", () => {
    expect(asCount(bruker2dSpec(), 1, "TAU").dims[1]).toEqual({ n: 32, t: 32, mode: "Real", swHz: 32, obsMhz: 1, carPpm: 0, label: "TAU" });
  });

  it("offers the modes of the axis, and the one the data came with", () => {
    expect(axisModes(0, "DQD")).toEqual(["DQD", "Complex", "Real", "Sequential"]);
    expect(axisModes(1, "Complex")).not.toContain("DQD");
    expect(axisModes(1, "DQD")[0]).toBe("DQD");
  });
});

describe("changedFields", () => {
  it("lists dotted paths of edited leaves", () => {
    const a = bruker2dSpec();
    let b = withDim(a, 1, { carPpm: 120 });
    b = withOptions(b, { digitalFilter: null });
    b = { ...b, output: "./x.fid" };
    expect(changedFields(a, b).sort()).toEqual(["dims.1.carPpm", "options.digitalFilter", "output"]);
    expect(changedFields(a, a)).toEqual([]);
    expect(changedFields(null, a)).toEqual([]);
  });
});

describe("converted header expectations", () => {
  it("complex modes halve N", () => {
    expect(isComplexMode("DQD")).toBe(true);
    expect(isComplexMode("TPPI")).toBe(false);
    expect(convertedSize({ ...bruker2dSpec().dims[0]!, mode: "Real" })).toBe(256);
    expect(convertedSize(bruker2dSpec().dims[0]!)).toBe(128);
  });

  it("matches the origins bruk2pipe wrote for the golden directory", () => {
    // NMRPipe 12.6 bruk2pipe on fixtures/golden/bruker_2d with the emitted
    // (3-decimal) values: FDF2ORIG -1732.535, FDF1ORIG 8504.205.
    const round = (d: ReturnType<typeof bruker2dSpec>["dims"][number]) => ({
      ...d,
      swHz: Number(d.swHz.toFixed(3)),
      obsMhz: Number(d.obsMhz.toFixed(3)),
      carPpm: Number(d.carPpm.toFixed(3)),
    });
    const [x, y] = bruker2dSpec().dims.map(round);
    expect(expectedOrigHz(x!)).toBeCloseTo(-1732.535, 1);
    expect(expectedOrigHz(y!)).toBeCloseTo(8504.205, 1);
  });
});
