import { describe, expect, it } from "vitest";

import { bruker2dSpec, brukerSeriesSpec } from "./fixtures.test-util";
import {
  canRun,
  changedFields,
  conversionMessages,
  convertedSize,
  expectedOrigHz,
  isComplexMode,
  parseTauList,
  seriesAxis,
  withDim,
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

  it("needs one value per plane to run", () => {
    expect(conversionMessages(brukerSeriesSpec())).toEqual([]);
    const msgs = conversionMessages({ ...brukerSeriesSpec(), tauList: [1, 2, 3] });
    expect(msgs[0]!.text).toMatch(/3 values for 4 planes/);
    expect(canRun(msgs)).toBe(false);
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

describe("conversionMessages", () => {
  it("is empty for the golden Bruker 2D spec", () => {
    expect(conversionMessages(bruker2dSpec())).toEqual([]);
  });

  it("says NUS data is expanded into ser_full before conversion", () => {
    const msgs = conversionMessages({ ...bruker2dSpec(), input: "./ser_full", nus: { rows: [[0], [3], [5]] } });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.level).toBe("info");
    expect(msgs[0]!.text).toMatch(/NUS.*3 sampled.*expands ser into ser_full/);
    expect(canRun(msgs)).toBe(true);
  });

  it("warns when NUS data is converted unexpanded", () => {
    const msgs = conversionMessages({ ...bruker2dSpec(), nus: { rows: [[0], [3], [5]] } });
    expect(msgs[0]!.level).toBe("warning");
    expect(msgs[0]!.text).toMatch(/NUS.*3 sampled.*unexpanded/);
  });

  it("labels JEOL Delta conversion unverified", () => {
    const spec = { ...bruker2dSpec(), vendor: "delta" as const, options: { vendor: "delta" as const, digitalFilter: true } };
    expect(conversionMessages(spec).map((m) => m.text)).toEqual([expect.stringMatching(/Delta.*unverified.*delta2pipe/)]);
  });

  it("passes parser notes through as info", () => {
    const msgs = conversionMessages({ ...bruker2dSpec(), notes: ["BF1 missing; used SFO1 - O1"] });
    expect(msgs).toEqual([{ level: "info", text: "BF1 missing; used SFO1 - O1" }]);
  });

  it("blocks running on invalid fields", () => {
    let spec = withDim(bruker2dSpec(), 0, { n: 0, swHz: -1, label: "two words" });
    spec = { ...spec, output: "" };
    const msgs = conversionMessages(spec);
    expect(msgs.filter((m) => m.level === "error").map((m) => m.text)).toEqual([
      "X N must be a positive integer.",
      "X SW must be positive.",
      "X LAB must be one word.",
      "Output must be one path without spaces.",
    ]);
    expect(canRun(msgs)).toBe(false);
  });

  it("warns when T exceeds N and when a 3D output is not a template", () => {
    const base = bruker2dSpec();
    const spec = { ...withDim(base, 1, { t: 64 }), dims: [...withDim(base, 1, { t: 64 }).dims, base.dims[1]!] };
    const texts = conversionMessages(spec).map((m) => `${m.level}: ${m.text}`);
    expect(texts).toContain("warning: Y T (64) exceeds N (32).");
    expect(texts.some((t) => t.startsWith("warning: 3D/4D output"))).toBe(true);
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
