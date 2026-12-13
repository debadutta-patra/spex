import { describe, expect, it } from "vitest";

import { createSpexStore } from "../../state/store";
import { bruker2dSpec } from "./fixtures.test-util";
import {
  conversionInspected,
  conversionSpecEdited,
  initialConversionState,
  MAX_RECENT_CONVERSION_DIRS,
} from "./slice";
import { withDim } from "./spec-edit";

describe("conversion reducers", () => {
  it("a scan replaces both specs and records the directory", () => {
    const s = initialConversionState({ recentDirs: ["b", "a"] });
    const spec = bruker2dSpec();
    expect(conversionInspected(s, " a ", spec)).toEqual({ dir: "a", inspected: spec, spec, recentDirs: ["a", "b"] });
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
