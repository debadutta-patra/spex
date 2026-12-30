import { ppmToPoint } from "@spex/canvas";
import type { AxisMetadata, GdbTable } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import {
  buildStripSlots,
  defaultStripAxes,
  defaultStripWidth,
  extractStripRows,
  filterAndSortStrips,
  heightRatio,
  notComparable,
  parseStripArgs,
  rootColumns,
  rootPair,
  rowPoint,
  spectrumName,
  type StripSpectrum,
} from "./model";
import { rootTablePath } from "./root-table";

const TABLE: GdbTable = {
  remarks: [],
  data: [],
  vars: ["INDEX", "X_AXIS", "Y_AXIS", "X_PPM", "Y_PPM", "Z_PPM", "ASS"],
  formats: ["%5d", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%s"],
  rows: [
    [1, 33, 17, 10.45, 126.7, 55.2, "G12"],
    [2, 65, 33, 8.95, 119.3, 52.0, "A24"],
    [3, 97, 49, 7.45, 111.9, 60.1, "L47"],
  ],
};

const axis = (label: string, obsMhz: number, size = 64, swHz = 6000): AxisMetadata =>
  ({ label, obsMhz, size, swHz, origHz: 100 * obsMhz, complex: false, domain: "freq" }) as AxisMetadata;
const cube = (...axes: AxisMetadata[]) => ({ dims: 3, axes });
const NOESY = cube(axis("HN", 600.2), axis("15N", 60.8), axis("1H", 600.2));
const spectrum = (key: string, axes: StripSpectrum["axes"] = NOESY.axes): StripSpectrum => ({ key, name: key, axes, ramps: null, color: "red", levelScale: 1 });

describe("strips/model", () => {
  it("sorts by any column and filters by ASS text and numeric ranges", () => {
    const rows = extractStripRows(TABLE);
    expect(rows).toHaveLength(3);

    const byZ = filterAndSortStrips(rows, {
      sortColumn: "Z_PPM",
      sortAsc: true,
      assFilter: "",
      rangeColumn: "",
      rangeMin: null,
      rangeMax: null,
    });
    expect(byZ.map((r) => r.ass)).toEqual(["A24", "G12", "L47"]);

    const onlyA = filterAndSortStrips(rows, {
      sortColumn: "INDEX",
      sortAsc: true,
      assFilter: "a24",
      rangeColumn: "",
      rangeMin: null,
      rangeMax: null,
    });
    expect(onlyA.map((r) => r.ass)).toEqual(["A24"]);

    const inRange = filterAndSortStrips(rows, {
      sortColumn: "INDEX",
      sortAsc: true,
      assFilter: "",
      rangeColumn: "X_PPM",
      rangeMin: 8.0,
      rangeMax: 10.5,
    });
    expect(inRange.map((r) => r.ass)).toEqual(["G12", "A24"]);
  });

  it("puts HN and 15N strips side by side, each with its own ppm", () => {
    const rows = extractStripRows(TABLE).slice(0, 2);
    const views = [
      { xAxis: 0, yAxis: 2, widthPpm: 0.24 },
      { xAxis: 1, yAxis: 2, widthPpm: 4 },
    ];
    const slots = buildStripSlots(rows, { views, spectra: [spectrum("main")] });
    expect(slots.map((s) => [s.meta.label, s.meta.center?.text, s.meta.center?.axis, s.meta.subLabel])).toEqual([
      ["G12", "10.450", "HN", ""],
      ["G12", "126.7", "15N", ""],
      ["A24", "8.950", "HN", ""],
      ["A24", "119.3", "15N", ""],
    ]);
    expect(slots[0]!.meta.group).toBe(slots[1]!.meta.group);
    expect(slots[1]!.meta.group).not.toBe(slots[2]!.meta.group);
    expect(new Set(slots.map((s) => s.meta.key)).size).toBe(4);
    // One view alone names where it lies on the other axes; another table's strips have other keys.
    const one = buildStripSlots(rows, { views: views.slice(0, 1), spectra: [spectrum("main")], generation: 2 });
    expect(one[0]!.meta.subLabel).toBe("15N 126.7");
    expect(one[0]!.meta.key).not.toBe(slots[0]!.meta.key);
  });

  it("shows every spectrum's strips of a peak before the next peak", () => {
    const rows = extractStripRows(TABLE).slice(0, 2);
    const views = [
      { xAxis: 0, yAxis: 2, widthPpm: 0.24 },
      { xAxis: 1, yAxis: 2, widthPpm: 4 },
    ];
    // The same experiment with twice the points along Z, and another scale.
    const fine = [NOESY.axes[0]!, NOESY.axes[1]!, { ...NOESY.axes[2]!, size: 2 * NOESY.axes[2]!.size }];
    const slots = buildStripSlots(rows, { views, spectra: [spectrum("ft"), { ...spectrum("smile", fine), levelScale: 0.5 }] });
    expect(slots.map((s) => `${s.spectrum}:${s.view.xAxis}:${s.meta.label}`)).toEqual(
      ["G12", "A24"].flatMap((p) => [`ft:0:${p}`, `ft:1:${p}`, `smile:0:${p}`, `smile:1:${p}`]),
    );
    expect(slots.slice(0, 4).map((s) => [s.meta.spectrum?.name, s.meta.levelScale, s.meta.yAxis?.size])).toEqual([
      ["ft", 1, fine[2]!.size / 2],
      ["ft", 1, fine[2]!.size / 2],
      ["smile", 0.5, fine[2]!.size],
      ["smile", 0.5, fine[2]!.size],
    ]);
    expect(new Set(slots.map((s) => s.meta.key)).size).toBe(8);
    expect(new Set(slots.map((s) => s.meta.group)).size).toBe(2);
  });

  it("names a version by its folder, or by its own name", () => {
    expect(spectrumName("57/smile/test%03d.ft3")).toBe("smile");
    expect(spectrumName("57/ist_nonuszf/spec%04d.ft3")).toBe("ist_nonuszf");
    expect(spectrumName("103/cnoesy/cnoesy%03d.ft3")).toBe("cnoesy");
    expect(spectrumName("test%03d.ft3")).toBe("test");
  });

  it("compares only spectra with the same axes", () => {
    expect(notComparable(NOESY, NOESY)).toBeNull();
    expect(notComparable(NOESY, { dims: 2, axes: NOESY.axes.slice(0, 2) })).toBe("it is 2D");
    expect(notComparable(NOESY, { dims: 3, axes: [NOESY.axes[0]!, NOESY.axes[2]!, NOESY.axes[1]!] })).toBe("its Y axis is of another nucleus");
  });

  it("scales the levels of a version by the strips that both have", () => {
    const ft = new Map([["0:1", 10], ["0:2", 20], ["0:3", 40], ["0:4", 0]]);
    // One strip with an artefact does not decide.
    expect(heightRatio(ft, new Map([["0:1", 1], ["0:2", 2], ["0:3", 400], ["0:4", 7], ["0:9", 7]]))).toBeCloseTo(0.1);
    expect(heightRatio(ft, new Map([["0:9", 7]]))).toBeNull();
  });

  it("reads scroll.tcl's options", () => {
    expect(parseStripArgs("-ns 128 -dx 0.35 -pair")).toEqual({ widthPpm: 0.35, views: "both" });
    expect(parseStripArgs("-view1 -view2")).toEqual({ views: "both" });
    expect(parseStripArgs("-view2 -xw 0.12ppm -yw .8")).toEqual({ views: "second", widthPpm: 0.24, secondWidthPpm: 1.6 });
    expect(parseStripArgs("-ns 128")).toEqual({});
  });

  it("runs a strip along the axis that is not bound to the detected proton", () => {
    expect(defaultStripAxes(NOESY)).toBe("XZ+YZ");
    expect(rootPair(NOESY, "XZ+YZ")).toEqual({ pair: "XY", names: "HN/15N" });
    // 13C on Z, the second proton on Y.
    const hc = cube(axis("1H", 600.2), axis("1Hy", 600.2), axis("13C", 150.9));
    expect(defaultStripAxes(hc)).toBe("XY+ZY");
    expect(rootPair(hc, "XY+ZY")).toEqual({ pair: "XZ", names: "1H/13C" });
    // HNCA, either way round; HCCH.
    expect(defaultStripAxes(cube(axis("HN", 600.2), axis("N", 60.8), axis("CA", 150.9)))).toBe("XZ+YZ");
    expect(defaultStripAxes(cube(axis("HN", 600.2), axis("CA", 150.9), axis("N", 60.8)))).toBe("XY+ZY");
    expect(defaultStripAxes(cube(axis("H", 600.2), axis("C", 150.9), axis("C", 150.9)))).toBe("XZ+YZ");
    expect(defaultStripAxes({ dims: 2, axes: NOESY.axes.slice(0, 2) })).toBe("XY");
  });

  it("makes a strip wide enough for a coarse axis", () => {
    expect(defaultStripWidth(axis("HN", 600, 1000, 6000), NOESY.axes)).toBe(0.24);
    // 27.5 ppm in 64 points.
    expect(defaultStripWidth(axis("15N", 60.8, 64, 1672), NOESY.axes)).toBeCloseTo(3.87, 2);
    expect(defaultStripWidth(axis("15N", 60.8, 512, 1672), NOESY.axes)).toBe(1.6);
  });

  it("takes a 2D table's Y for the spectrum's Z where Y runs up the strips", () => {
    const flat: GdbTable = { remarks: [], data: [], vars: ["INDEX", "X_PPM", "Y_PPM", "ASS"], formats: [], rows: [[1, 8, 120, "None"]] };
    expect(rootColumns(flat, 3, "XZ+YZ")).toEqual({});
    expect(rootColumns(flat, 3, "XY+ZY")).toEqual({ zColumn: "Y_PPM" });
    expect(rootColumns(TABLE, 3, "XY+ZY")).toEqual({});
    const axes = [axis("HN", 600), axis("1H", 600), axis("15N", 60.8, 64, 1672)];
    const [row] = extractStripRows(flat);
    expect(rowPoint(row!, 2, axes, { zColumn: "Y_PPM" })).toBeCloseTo(ppmToPoint(120, axes[2]!), 9);
    expect(rowPoint(row!, 2, axes)).toBeNull();
  });

  it("puts the table where nmrDraw does: beside the script", () => {
    expect(rootTablePath("/d/57/ft/test%03d.ft3")).toBe("/d/57/hn.proj.tab");
    expect(rootTablePath("ft/test%03d.ft3")).toBe("hn.proj.tab");
    expect(rootTablePath("57/ist_nonuszf/test%03d.ft3")).toBe("57/hn.proj.tab");
    expect(rootTablePath("cube3d/test%03d.ft3")).toBe("cube3d/hn.proj.tab");
  });
});
