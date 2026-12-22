import type { HsqcTrosyRow, PeakCoord } from "@spex/dsp-wasm";
import { describe, expect, it } from "vitest";

import { choosePeak, expectedAt, nearby, type Peaks, toGdb, toRows } from "./hsqc-trosy";
import { gdbToPeaks, parseJRange, parsePercent, shortList, strongHeight, withoutWeak } from "./peaks";

const OBS = 60;
const peak = (index: number, xPpm: number, yPpm: number, height = 1): PeakCoord => ({
  index,
  xPpm,
  yPpm,
  height,
  assignment: "None",
  yErrPpm: 0.003,
});
const peaks: Peaks = {
  isotropic: { hsqc: [peak(1, 8, 110)], trosy: [peak(1, 7.92, 110.75)] },
  aligned: { hsqc: [peak(1, 8, 110)], trosy: [peak(1, 7.92, 110.85), peak(2, 7.93, 110.65), peak(3, 9, 120)] },
};
const splitting = (trosy: PeakCoord, jHz: number, uncertain: boolean) => ({
  hsqcIndex: 1,
  hsqcXPpm: 8,
  hsqcYPpm: 110,
  trosyIndex: trosy.index,
  trosyXPpm: trosy.xPpm,
  trosyYPpm: trosy.yPpm,
  jHz,
  djHz: 0.5,
  uncertain,
});
const found: HsqcTrosyRow = {
  id: 7,
  assignment: "A7",
  isotropic: splitting(peaks.isotropic.trosy[0]!, 90, false),
  aligned: splitting(peaks.aligned.trosy[0]!, 102, true),
};

describe("HSQC/TROSY table", () => {
  it("gives RDCs, and new ones for a partner chosen by hand", () => {
    const [row] = toRows([found], peaks);
    expect(row!.rdcHz).toBeCloseTo(12, 9);
    expect(row!.aligned.uncertain).toBe(true);
    const chosen = choosePeak(row!, "aligned", "trosy", peaks.aligned.trosy[1]!, OBS, 1);
    expect(chosen.aligned).toMatchObject({ manual: true, uncertain: false });
    expect(chosen.aligned.jHz).toBeCloseTo(78, 6);
    expect(chosen.rdcHz).toBeCloseTo(-12, 6);
    expect(row!.rdcHz).toBeCloseTo(12, 9);
    const none = choosePeak(chosen, "isotropic", "trosy", null, OBS, 1);
    expect([none.isotropic.jHz, none.rdcHz, none.drdcHz]).toEqual([null, null, null]);
  });

  it("lets a residue without a match be completed by hand", () => {
    let [row] = toRows([{ ...found, aligned: null }], peaks);
    expect(row!.rdcHz).toBeNull();
    row = choosePeak(row!, "aligned", "hsqc", peaks.aligned.hsqc[0]!, OBS, 1);
    expect(row.rdcHz).toBeNull();
    row = choosePeak(row, "aligned", "trosy", peaks.aligned.trosy[0]!, OBS, 1);
    expect(row.rdcHz).toBeCloseTo(12, 6);
  });

  it("offers the peaks around the expected place", () => {
    const [row] = toRows([{ ...found, aligned: null }], peaks);
    const result = { isotropicShift: [0, 0] as [number, number], alignedShift: [0.01, -1] as [number, number], xWay: -1, yWay: 1 };
    const at = expectedAt(row!, "aligned", "trosy", peak(7, 7.99, 111), result, [600, OBS], 90);
    expect(at[0]).toBeCloseTo(7.925, 9);
    expect(at[1]).toBeCloseTo(110.75, 9);
    expect(nearby(peaks.aligned.trosy, at, null).map((p) => p.index).sort()).toEqual([1, 2]);
    // The chosen peak stays on offer wherever it is.
    expect(nearby(peaks.aligned.trosy, at, peaks.aligned.trosy[2]!)).toHaveLength(3);
  });

  it("exports values, gaps and doubts", () => {
    const rows = toRows([found, { id: 8, assignment: "A8" }], peaks);
    const table = toGdb(rows);
    expect(table.rows.every((r) => r.length === table.vars.length && r.length === table.formats.length)).toBe(true);
    expect(table.rows[0]![table.vars.indexOf("RDC")]).toBeCloseTo(12, 9);
    expect(table.rows[0]![table.vars.indexOf("UNCERTAIN")]).toBe(1);
    expect(table.rows[1]![table.vars.indexOf("RDC")]).toBeNull();
  });
});

describe("peak lists", () => {
  it("leaves out picks far below the tenth strongest", () => {
    // One huge peak must not decide.
    const list = [1000, ...Array.from({ length: 9 }, () => 100), 6, 4].map((h, i) => peak(i, 8, 110, h));
    expect(strongHeight(list)).toBe(100);
    expect(withoutWeak(list, 5).map((p) => p.height).slice(-1)).toEqual([6]);
    expect(withoutWeak(list, 0)).toHaveLength(12);
    expect(withoutWeak([], 5)).toEqual([]);
    // Few peaks: the noise among them is not the measure.
    expect(withoutWeak([100, 90, 80, 0.1, 0.1].map((h, i) => peak(i, 8, 110, h)), 5)).toHaveLength(3);
  });

  it("does not make up heights", () => {
    const table = { vars: ["X_PPM", "Y_PPM"], formats: ["%f", "%f"], remarks: [], data: [], rows: [[8, 110]] };
    expect(gdbToPeaks(table)[0]).toMatchObject({ height: 0, assignment: "None", index: 1 });
  });

  it("checks what is typed", () => {
    expect(parseJRange("60", "130", "40")).toEqual({ jMinHz: 60, jMaxHz: 130, maxRdcHz: 40 });
    expect(() => parseJRange("130", "60", "40")).toThrow("low then high");
    expect(() => parseJRange("60", "130", "x")).toThrow("largest RDC");
    expect(() => parsePercent("200")).toThrow("0 to 100");
    expect(shortList(["a", "b", "c"], 2)).toBe("a, b and 1 more");
  });
});
