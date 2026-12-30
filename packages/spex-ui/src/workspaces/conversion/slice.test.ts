import type { ConversionSpec } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { createSpexStore } from "../../state/store";
import { bruker2dSpec, bruker3d, brukerSeriesSpec } from "./fixtures.test-util";
import {
  conversionCalibrated,
  conversionDimCountSet,
  conversionDraftSet,
  conversionInspected,
  conversionSpecEdited,
  conversionSpecReset,
  type ConversionState,
  initialConversionState,
  inspectedInOrder,
  MAX_RECENT_CONVERSION_DIRS,
} from "./slice";
import { changedFields, swapDims, withDim, withSeries } from "./spec-edit";

describe("conversion reducers", () => {
  it("a scan replaces both specs and records the directory", () => {
    const s = initialConversionState({ recentDirs: ["b", "a"] });
    const spec = bruker2dSpec();
    expect(conversionInspected(s, " a ", spec)).toEqual({
      dir: "a",
      inspected: spec,
      spec,
      drafts: {},
      order: [0, 1],
      interleaveAnswered: false,
      recentDirs: ["a", "b"],
    });
  });

  it("caps recent directories", () => {
    let s = initialConversionState();
    for (let i = 0; i < MAX_RECENT_CONVERSION_DIRS + 3; i++) {
      s = { ...s, ...conversionInspected(s, `d${i}`, bruker2dSpec()) };
    }
    expect(s.recentDirs).toHaveLength(MAX_RECENT_CONVERSION_DIRS);
    expect(s.recentDirs[0]).toBe(`d${MAX_RECENT_CONVERSION_DIRS + 2}`);
  });

  it("edits are no-ops before a scan", () => {
    expect(conversionSpecEdited(initialConversionState(), (x) => x)).toEqual({});
  });
});

/** `spec` read and shown, then the given steps. */
function after(spec: ConversionSpec, ...steps: ((s: ConversionState) => Partial<ConversionState>)[]): ConversionState {
  const read = { ...initialConversionState(), ...conversionInspected(initialConversionState(), "d", spec) };
  return steps.reduce((s, step) => ({ ...s, ...step(s) }), read);
}

describe("entries that are not values", () => {
  it("are kept apart from the spec, and go when the entry is a value, read again or reset", () => {
    const bad = after(bruker2dSpec(), (s) => conversionDraftSet(s, "dims.1.swHz", "24x"), (s) => conversionDraftSet(s, "scale", "a"));
    expect(bad.drafts).toEqual({ "dims.1.swHz": "24x", scale: "a" });
    expect(bad.spec).toBe(bad.inspected);
    expect(conversionDraftSet(bad, "scale", null)).toEqual({ drafts: { "dims.1.swHz": "24x" } });
    expect(conversionSpecReset(bad).drafts).toEqual({});
    expect(conversionInspected(bad, "d", bruker2dSpec()).drafts).toEqual({});
  });

  it("go along when axes change places, and away with their axis", () => {
    const s = after(bruker3d(), (x) => conversionDraftSet(x, "dims.1.swHz", "24x"), (x) => conversionSpecEdited(x, (p) => swapDims(p, 1, 2)));
    expect(s.drafts).toEqual({ "dims.2.swHz": "24x" });
    expect(s.order).toEqual([0, 2, 1]);
    expect(changedFields(inspectedInOrder(s), s.spec)).toEqual([]);
    expect(conversionDimCountSet(s, 2).drafts).toEqual({});
  });

  it("of a tau list go with the series", () => {
    const s = after(brukerSeriesSpec(), (x) => conversionDraftSet(x, "tauList", "1 x"), (x) => conversionSpecEdited(x, (p) => withSeries(p, 0)));
    expect(s.drafts).toEqual({});
  });
});

describe("dimension count", () => {
  it("brings back the axes as they were read", () => {
    const s = after(bruker3d(), (x) => conversionDimCountSet(x, 2));
    expect(s.spec!.dims).toHaveLength(2);
    const back = { ...s, ...conversionDimCountSet(s, 3) };
    expect(back.spec!.dims).toEqual(bruker3d().dims);
    const four = { ...back, ...conversionDimCountSet(back, 4) };
    expect(four.order).toEqual([0, 1, 2, -1]);
    expect(four.spec!.dims[3]!.n).toBe(1);
    expect(conversionDimCountSet(s, 5)).toEqual({});
  });
});

describe("calibration", () => {
  it("replaces the centers of every axis, also of exchanged ones, and nothing else", () => {
    const warmer = bruker3d();
    warmer.temperature = 310;
    warmer.dims = warmer.dims.map((d, i) => ({ ...d, carPpm: 10 + i, swHz: 1 }));
    const s = after(
      bruker3d(),
      (x) => conversionSpecEdited(x, (p) => swapDims(withDim(p, 1, { swHz: 2000 }), 1, 2)),
      (x) => conversionDraftSet(x, "dims.0.carPpm", "4.7x"),
      (x) => conversionCalibrated(x, "h2o", warmer),
    );
    expect(s.spec!.dims.map((d) => d.carPpm)).toEqual([10, 12, 11]);
    expect(s.spec!.dims[2]!.swHz).toBe(2000);
    expect(s.spec!.temperature).toBe(310);
    expect(s.drafts).toEqual({});
    expect(changedFields(inspectedInOrder(s), s.spec)).toEqual(["dims.2.swHz"]);
  });

  it("leaves a temperature that is being typed, unless none is used any more", () => {
    const s = after(bruker3d(), (x) => conversionDraftSet(x, "temperature", "31x"));
    // The menus have the new centers, and this is not a change by the user.
    const choices = { swHz: [], obsMhz: [], carPpm: [{ value: 4.65, source: "(H2O)" }] };
    const menus = conversionCalibrated(s, "h2o", { ...bruker3d(), choices });
    expect([menus.spec!.choices, menus.inspected!.choices]).toEqual([choices, choices]);
    expect(conversionCalibrated(s, "h2o", { ...bruker3d(), temperature: 31 }).drafts).toEqual({ temperature: "31x" });
    expect(conversionCalibrated(s, "o1", { ...bruker3d(), temperature: null })).toMatchObject({ calibration: "o1", drafts: {} });
  });
});

describe("conversion slice in the store", () => {
  it("scans, edits, resets and keeps the rest of the store", () => {
    const store = createSpexStore();
    const { conversion } = store.getState().actions;
    expect(store.getState().conversion).toEqual(initialConversionState());
    conversion.setDir("bruker_2d");
    conversion.inspected("bruker_2d", bruker2dSpec());
    conversion.editSpec((s) => withDim(s, 1, { carPpm: 120 }));
    let c = store.getState().conversion;
    expect(c.spec!.dims[1]!.carPpm).toBe(120);
    expect(c.inspected!.dims[1]!.carPpm).toBeCloseTo(118.005, 3);
    conversion.setScriptName("e2e.com");
    conversion.resetSpec();
    c = store.getState().conversion;
    expect(c.spec).toBe(c.inspected);
    expect(c.scriptName).toBe("e2e.com");
    expect(c.recentDirs).toEqual(["bruker_2d"]);
    expect(store.getState().drawMode).toBe("contour");
  });
});
