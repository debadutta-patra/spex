import { pointToPpm } from "@spex/canvas";
import type { CenteredPeak, GdbTable, SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { DEFAULT_PLANE } from "../../../state/store";
import {
  addPeakToTable,
  commitPeakEdit,
  createEmptyPeakTable,
  deletePeakFromTable,
  initialPeakSession,
  movePeakInTable,
  parsePeakRows,
  type PeakSession,
  peaksForPlane,
  redoPeaks,
  relabelPeakInTable,
  undoPeaks,
} from "./model";

const META: SpectrumMetadata = {
  id: "s1",
  path: "2d_real.ft2",
  dims: 2,
  axes: [
    { label: "HN", size: 128, swHz: 4800, origHz: 4800.78, obsMhz: 800.13, complex: false, domain: "freq" },
    { label: "N15", size: 64, swHz: 2400, origHz: 8513.4, obsMhz: 81.08, complex: false, domain: "freq" },
  ],
  fileTemplate: null,
  dataRange: null,
  noiseMad: 0.5,
};

const CENTERED: CenteredPeak = {
  dims: 2,
  axis: [33.0, 17.0, 1, 1],
  delta: [0.01, -0.02, 0, 0],
  ppm: [10.452, 126.738, 0, 0],
  widthPts: [4.0, 3.5, 0, 0],
  widthHz: [150, 130, 0, 0],
  height: 119.65,
  dheight: 0.5,
  volume: 3500,
};

describe("peaks/model", () => {
  it("adds, moves, relabels, deletes, and undoes/redoes while preserving unknown columns", () => {
    const base: GdbTable = {
      remarks: ["REMARK custom"],
      data: ["DATA X_AXIS HN 1 128 11.952ppm 6.000ppm"],
      vars: ["INDEX", "X_AXIS", "Y_AXIS", "X_PPM", "Y_PPM", "HEIGHT", "ASS", "EXTRA"],
      formats: ["%5d", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%+e", "%s", "%d"],
      rows: [[1, 65, 33, 8.953, 119.338, 94.5, "A24", 42]],
    };
    let s: PeakSession = { ...initialPeakSession(), table: base };
    s = commitPeakEdit(s, addPeakToTable(s.table!, CENTERED, "G12"), 1);
    expect(s.table!.rows).toHaveLength(2);
    expect(s.dirty).toBe(true);

    // Move row 0 keeps EXTRA column intact!
    s = commitPeakEdit(s, movePeakInTable(s.table!, 0, { ...CENTERED, ppm: [9.0, 120.0, 0, 0] }), 0);
    expect(s.table!.rows[0]![7]).toBe(42);
    expect(s.table!.rows[0]![3]).toBe(9.0);

    // Relabel row 1
    s = commitPeakEdit(s, relabelPeakInTable(s.table!, 1, "G12_new"), 1);
    expect(parsePeakRows(s.table, META)[1]!.ass).toBe("G12_new");

    // Delete row 0
    s = commitPeakEdit(s, deletePeakFromTable(s.table!, 0), 0);
    expect(s.table!.rows).toHaveLength(1);

    // Undo restores deleted row; redo removes it again.
    s = undoPeaks(s);
    expect(s.table!.rows).toHaveLength(2);
    s = redoPeaks(s);
    expect(s.table!.rows).toHaveLength(1);
  });

  it("builds a canonical empty table and projects typed arrays for PeakLayer", () => {
    const empty = createEmptyPeakTable(META);
    const withOne = addPeakToTable(empty, { ...CENTERED, height: -75.0 }, "L47");
    const rows = parsePeakRows(withOne, META);
    const buf = peaksForPlane(rows, 0);
    expect(buf.xyPpm[0]).toBeCloseTo(10.452, 3);
    expect(buf.xyPpm[1]).toBeCloseTo(126.738, 3);
    expect(buf.flags[0]! & 1).toBe(1); // negative
    expect(buf.flags[0]! & 2).toBe(2); // selected
    expect(buf.labels).toEqual(["L47"]);
  });

  it("shows the peaks near an XZ or YZ plane, at their places on the axes shown", () => {
    const meta: SpectrumMetadata = { ...META, dims: 3, axes: [...META.axes, { ...META.axes[1]!, label: "C13", size: 32, obsMhz: 200 }] };
    const table: GdbTable = {
      remarks: [],
      data: [],
      vars: ["INDEX", "X_AXIS", "Y_AXIS", "Z_AXIS", "HEIGHT", "ASS"],
      formats: ["%5d", "%8.3f", "%8.3f", "%8.3f", "%+e", "%s"],
      rows: [
        [1, 11, 21, 5, 1, "A"],
        [2, 60, 40, 9, 1, "B"],
      ],
    };
    const rows = parsePeakRows(table, meta);
    const show = (sel: Partial<typeof DEFAULT_PLANE>) => peaksForPlane(rows, -1, { ...DEFAULT_PLANE, ...sel, dims: 3 });
    expect(show({ z: 4 }).labels).toEqual(["A"]);
    const xz = show({ yAxis: 2, y: 40 });
    expect(xz.labels).toEqual(["B"]);
    expect(xz.xyPpm[0]).toBeCloseTo(pointToPpm(59, meta.axes[0]!), 3);
    expect(xz.xyPpm[1]).toBeCloseTo(pointToPpm(8, meta.axes[2]!), 3);
    const yz = show({ xAxis: 1, yAxis: 2, x: 10 });
    expect(yz.labels).toEqual(["A"]);
    expect(yz.xyPpm[0]).toBeCloseTo(pointToPpm(20, meta.axes[1]!), 3);
  });
});
