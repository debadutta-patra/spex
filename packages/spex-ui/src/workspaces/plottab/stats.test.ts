import type { GdbTable } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import {
  cellToNumber,
  computeColumnStats,
  guessErrorColumn,
  inferColumnKind,
  parseGdbCellInput,
} from "./stats";

const SAMPLE_TABLE: GdbTable = {
  remarks: ["REMARK unit test table"],
  data: [],
  vars: ["INDEX", "VAL", "NOTE"],
  formats: ["%5d", "%8.3f", "%s"],
  rows: [
    [1, 2.0, "ok"],
    [2, 4.0, "ok"],
    [3, 4.0, null],
    [4, 4.0, "None"],
    [5, 5.0, "ok"],
    [6, 5.0, "ok"],
    [7, 7.0, "ok"],
    [8, 9.0, "ok"],
    [9, null, "None"],
    [10, "None", "None"],
  ],
};

describe("P3-01 GDB column stats & typing", () => {
  it("computes exact count, mean, sample SD, min, max, median, and MAD while skipping None/null/NaN", () => {
    // Valid values: [2, 4, 4, 4, 5, 5, 7, 9] (count = 8, missing = 2)
    // mean = 40 / 8 = 5.0
    // sum((x - 5)^2) = 9 + 1 + 1 + 1 + 0 + 0 + 4 + 16 = 32 -> sample SD = sqrt(32 / 7)
    // median = (4 + 5) / 2 = 4.5
    // |x - 4.5| sorted = [0.5, 0.5, 0.5, 0.5, 0.5, 2.5, 2.5, 4.5] -> mad = 0.5
    const s = computeColumnStats(SAMPLE_TABLE, 1);
    expect(s.count).toBe(8);
    expect(s.missingCount).toBe(2);
    expect(s.mean).toBeCloseTo(5.0, 10);
    expect(s.sd).toBeCloseTo(Math.sqrt(32 / 7), 10);
    expect(s.min).toBe(2.0);
    expect(s.max).toBe(9.0);
    expect(s.median).toBeCloseTo(4.5, 10);
    expect(s.mad).toBeCloseTo(0.5, 10);
    expect(s.madSigma).toBeCloseTo(1.4826 * 0.5, 10);
  });

  it("restricts statistics to selected row subsets and handles single-row / empty columns", () => {
    const subset = computeColumnStats(SAMPLE_TABLE, 1, new Set([0, 6, 7])); // [2, 7, 9]
    expect(subset.count).toBe(3);
    expect(subset.mean).toBeCloseTo(6.0, 10);
    expect(subset.median).toBe(7.0);
    expect(subset.mad).toBe(2.0);

    const single = computeColumnStats(SAMPLE_TABLE, 1, new Set([0]));
    expect(single.count).toBe(1);
    expect(single.sd).toBe(0);
    expect(single.mad).toBe(0);

    const textCol = computeColumnStats(SAMPLE_TABLE, 2);
    expect(textCol.count).toBe(0);
    expect(textCol.missingCount).toBe(10);
    expect(textCol.mean).toBeNull();
    expect(textCol.median).toBeNull();
  });

  it("infers column kinds, parses typed inputs, and guesses error columns", () => {
    expect(inferColumnKind("%5d")).toBe("int");
    expect(inferColumnKind("%+12.4e")).toBe("float");
    expect(inferColumnKind("%-10s")).toBe("string");

    expect(Number.isNaN(cellToNumber(null))).toBe(true);
    expect(Number.isNaN(cellToNumber("None"))).toBe(true);
    expect(cellToNumber(42.5)).toBe(42.5);

    expect(parseGdbCellInput("42", "int")).toEqual({ ok: true, value: 42 });
    expect(parseGdbCellInput("4.2", "int").ok).toBe(false);
    expect(parseGdbCellInput("None", "float")).toEqual({ ok: true, value: null });
    expect(parseGdbCellInput("3.14", "float")).toEqual({ ok: true, value: 3.14 });
    expect(parseGdbCellInput("G12", "string")).toEqual({ ok: true, value: "G12" });

    expect(guessErrorColumn(["DELAY_MS", "INTENSITY_G12", "DINT_G12"], "INTENSITY_G12")).toBe("DINT_G12");
    expect(guessErrorColumn(["HEIGHT", "DHEIGHT"], "HEIGHT")).toBe("DHEIGHT");
  });
});
