import type { ConversionSpec } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { loadPersistedState, persistSpexStore, SPEX_STORAGE_KEY } from "../../state/persist";
import { createSpexStore } from "../../state/store";
import { checkConversion } from "./check";
import { bruker2dSpec } from "./fixtures.test-util";
import {
  type Interleave,
  MAX_INTERLEAVE_CHOICES,
  parseCoefficients,
  planeCoefficients,
  readInterleaveChoices,
  rowSequence,
  withExperiments,
  withInterleave,
  withInterleaveOutput,
} from "./interleave";
import {
  conversionDimCountSet,
  conversionDraftSet,
  conversionInspected,
  conversionInterleaved,
  conversionInterleaveRemembered,
  conversionSpecEdited,
  conversionSpecReset,
  type ConversionState,
  initialConversionState,
  interleaveIsOpen,
  startingSpec,
} from "./slice";
import { changedFields } from "./spec-edit";

const NOE: Interleave = { names: ["NONOE", "NOE"], order: "inner", rows: 32, output: "separate", coefficients: [], tau: null };

/** The spec of data whose pulse program has interleaved loops, as the backend sends it. */
function foundSpec(certain: boolean, key = "iu0 x 2 | igrad EA x 2"): ConversionSpec {
  const spec = { ...bruker2dSpec(), interleaveFound: { proposal: NOE, certain, evidence: "x2 loop changes l0.", key } };
  return certain ? { ...spec, interleave: NOE, output: "./fid/test%03d.fid" } : spec;
}

const read = (spec: ConversionSpec, from = initialConversionState()): ConversionState => ({ ...from, ...conversionInspected(from, "d", spec) });
const then = (s: ConversionState, patch: Partial<ConversionState>): ConversionState => ({ ...s, ...patch });

describe("editing", () => {
  it("proposes a series of files, and goes back to one", () => {
    const on = withInterleave(bruker2dSpec(), NOE);
    expect(on.output).toBe("./fid/test%03d.fid");
    expect(withInterleave(on, null)).toEqual({ ...bruker2dSpec(), interleave: null });
    expect(withInterleave({ ...bruker2dSpec(), output: "./mine%03d.fid" }, NOE).output).toBe("./mine%03d.fid");
  });

  it("keeps names and whole groups of rows for another number of experiments", () => {
    const three = withExperiments({ ...NOE, output: "sumDifference", coefficients: [[1, 2]] }, 3, 32);
    expect(three).toMatchObject({ names: ["NONOE", "NOE", "Exp3"], rows: 30, output: "separate", coefficients: [[1, 2, 0]] });
    expect(withExperiments(three, 2, 32)).toMatchObject({ names: ["NONOE", "NOE"], rows: 32 });
  });

  it("starts custom coefficients with those of the output before", () => {
    expect(withInterleaveOutput({ ...NOE, output: "sumDifference" }, "custom").coefficients).toEqual([
      [1, 1],
      [1, -1],
    ]);
    expect(planeCoefficients(NOE)).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(parseCoefficients("1 0\n 0.5, -2.5\n\n")).toEqual([
      [1, 0],
      [0.5, -2.5],
    ]);
    expect(parseCoefficients("1 x")).toBeNull();
  });

  it("draws the order of the rows", () => {
    const text = (order: Interleave["order"], names = ["A", "B"]) =>
      rowSequence({ names, order })
        .map((g) => g.join(" "))
        .join(" | ");
    expect(text("inner")).toBe("A 1 B 1 A 2 B 2");
    expect(text("middle")).toBe("A 1 A 2 B 1 B 2");
    expect(text("outer")).toBe("A 1 A 2 … | B 1 B 2 …");
    expect(text("inner", ["A", "B", "C", "D", "E"])).toBe("A 1 B 1 C 1 … A 2 B 2 C 2 …");
  });
});

describe("what the pulse program leaves open", () => {
  it("is split without a question only when it is certain", () => {
    const certain = read(foundSpec(true));
    expect(interleaveIsOpen(certain)).toBe(false);
    expect(certain.spec!.interleave).toEqual(NOE);
    const open = read(foundSpec(false));
    expect(interleaveIsOpen(open)).toBe(true);
    expect(open.spec!.interleave ?? null).toBeNull();
    expect(checkConversion(open.spec!, { unansweredInterleave: true })[0]).toMatchObject({ level: "error", entry: "interleave" });
  });

  it("is settled by either answer, and open again after Reset", () => {
    const open = read(foundSpec(false));
    const one = then(open, conversionInterleaved(open, false));
    expect([interleaveIsOpen(one), one.spec!.output]).toEqual([false, "./test.fid"]);
    const split = then(open, conversionInterleaved(open, true));
    expect([interleaveIsOpen(split), split.spec!.interleave]).toEqual([false, NOE]);
    expect(interleaveIsOpen(then(split, conversionSpecReset(split)))).toBe(true);
  });

  it("can be switched on by hand where nothing was found", () => {
    const s = read(bruker2dSpec());
    expect(interleaveIsOpen(s)).toBe(false);
    expect(then(s, conversionInterleaved(s, true)).spec!.interleave).toMatchObject({ names: ["Exp1", "Exp2"], rows: 32 });
  });
});

describe("the entries of the section", () => {
  it("go with it, and so do their drafts", () => {
    let s = read(foundSpec(true));
    s = then(s, conversionDraftSet(s, "interleave.rows", "x"));
    s = then(s, conversionInterleaved(s, false));
    expect(s.drafts).toEqual({});
    s = then(s, conversionInterleaved(s, true));
    s = then(s, conversionDimCountSet(s, 3));
    expect(s.spec).toMatchObject({ interleave: null, output: "./fid/test%03d.fid" });
  });

  it("are checked against the data file", () => {
    const spec = foundSpec(true);
    const row = 256 * 4;
    expect(checkConversion(spec, { inputBytes: 32 * row })).toEqual([]);
    // TopSpin 4: TD, 32, is half of what is there.
    const all = { ...spec, interleave: { ...NOE, rows: 64 } };
    expect(checkConversion(all, { inputBytes: 64 * row })).toEqual([]);
    expect(checkConversion(all, { inputBytes: 32 * row })[0]).toMatchObject({ level: "error", entry: "interleave.rows" });
  });
});

describe("Remember this choice", () => {
  const edited = (s: ConversionState, patch: Partial<Interleave>) =>
    then(s, conversionSpecEdited(s, (spec) => ({ ...spec, interleave: { ...spec.interleave!, ...patch } })));

  it("answers for data with the same loops, with the rows of those data", () => {
    let s = read(foundSpec(false));
    s = then(s, conversionInterleaved(s, true));
    s = then(s, conversionInterleaveRemembered(s, true));
    // It follows what is changed afterwards.
    s = edited(s, { names: ["IP", "AP"], output: "sumDifference" });
    const other = foundSpec(false, " iu0  x 2 |\tigrad EA x 2");
    other.interleaveFound!.proposal = { ...NOE, rows: 62 };
    const next = read(other, s);
    expect(interleaveIsOpen(next)).toBe(false);
    expect(next.spec!.interleave).toMatchObject({ names: ["IP", "AP"], output: "sumDifference", rows: 60 });
    // Nothing on the page counts as changed by hand.
    expect(changedFields(startingSpec(next.inspected!, next.interleaveChoices), next.spec)).toEqual([]);
    expect(interleaveIsOpen(read(foundSpec(false, "ivd x 2"), s))).toBe(true);
    // Data that split made come without anything found.
    expect(read(bruker2dSpec(), s).spec!.interleave ?? null).toBeNull();
  });

  it("is what Reset goes back to, and once forgotten the question is open again", () => {
    let s = read(foundSpec(false));
    s = then(s, conversionInterleaved(s, true));
    s = then(s, conversionInterleaveRemembered(s, true));
    s = then(s, conversionSpecReset(s));
    expect([interleaveIsOpen(s), s.spec!.interleave]).toEqual([false, NOE]);
    s = then(read(foundSpec(false), s), conversionInterleaveRemembered(s, false));
    s = then(s, conversionSpecReset(s));
    expect([interleaveIsOpen(s), s.spec!.interleave ?? null]).toEqual([true, null]);
  });

  it("holds for not splitting, too, and can be forgotten", () => {
    let s = read(foundSpec(true));
    s = then(s, conversionInterleaved(s, false));
    s = then(s, conversionInterleaveRemembered(s, true));
    expect(read(foundSpec(true), s).spec).toMatchObject({ interleave: null, output: "./test.fid" });
    s = then(s, conversionInterleaveRemembered(s, false));
    expect(s.interleaveChoices).toEqual([]);
    expect(read(foundSpec(true), s).spec!.interleave).toEqual(NOE);
  });

  it("is kept between sessions, without what is malformed", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const store = createSpexStore();
    const stop = persistSpexStore(store, storage);
    store.getState().actions.conversion.inspected("d", foundSpec(true));
    store.getState().actions.conversion.rememberInterleave(true);
    stop();
    const again = createSpexStore();
    persistSpexStore(again, storage)();
    expect(again.getState().conversion.interleaveChoices).toHaveLength(1);
    expect(again.getState().conversion.interleaveChoices).toEqual(store.getState().conversion.interleaveChoices);

    const good = { key: "a", interleave: null };
    const bad = [null, {}, { key: "" }, { key: "b" }, { key: "c", interleave: { names: ["A"], order: "inner", output: "separate", coefficients: [] } }];
    kept.set(SPEX_STORAGE_KEY, JSON.stringify({ interleave: [good, ...bad] }));
    expect(loadPersistedState(storage).interleave).toEqual([good]);
    const many = Array.from({ length: 60 }, (_, i) => ({ key: `k${i}`, interleave: null }));
    expect(readInterleaveChoices(many)).toHaveLength(MAX_INTERLEAVE_CHOICES);
  });
});
