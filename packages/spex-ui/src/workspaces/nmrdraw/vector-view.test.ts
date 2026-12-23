import type { SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { MENUS } from "../../shell/menu-table";
import {
  heightFraction,
  isVector,
  openingMouseMode,
  phasingStartsOn,
  VECTOR_AMPLITUDE,
  VECTOR_BASELINE,
  VECTOR_ROWS,
  vectorCommandLimit,
  vectorRange,
} from "./vector-view";

const FULL = { y0: -0.5, y1: VECTOR_ROWS - 0.5 };
const meta = (dims: number, domain: "time" | "freq") => ({ dims, axes: [{ domain }] }) as unknown as SpectrumMetadata;

describe("vectorRange", () => {
  // nmrDraw on fixtures/golden/1d_real.ft1: zero line at 15 %, largest value over 65 % of the height.
  const max = 99.8;
  const span = max / VECTOR_AMPLITUDE;

  it("puts zero at 15 % and the largest value at 80 % of the plot", () => {
    const range = vectorRange(FULL, span);
    expect(heightFraction(0, range)).toBeCloseTo(VECTOR_BASELINE, 9);
    expect(heightFraction(max, range)).toBeCloseTo(0.8, 9);
  });

  it("scales about the zero line and offsets by a fraction of the height", () => {
    const range = vectorRange(FULL, span, 2, 0.1);
    expect(heightFraction(0, range)).toBeCloseTo(0.25, 9);
    expect(heightFraction(max / 2, range)).toBeCloseTo(0.25 + 0.65, 9);
  });

  it("fills the plot with the rows of a zoomed view, whatever the scale", () => {
    for (const [gain, offset] of [
      [1, 0],
      [3, -0.05],
    ] as const) {
      const full = vectorRange(FULL, span, gain, offset);
      // The view of a zoom box from 40 % to 60 % of the height.
      const zoomed = vectorRange({ y0: 0.4 * VECTOR_ROWS - 0.5, y1: 0.6 * VECTOR_ROWS - 0.5 }, span, gain, offset);
      expect(heightFraction(zoomed[0], full)).toBeCloseTo(0.4, 9);
      expect(heightFraction(zoomed[1], full)).toBeCloseTo(0.6, 9);
    }
  });
});

describe("a 1D file's defaults", () => {
  it("open in Horizontal 1D with nmrDraw's keys, and in the usual mode otherwise", () => {
    expect(openingMouseMode("classic", true)).toBe("sliceH");
    expect(openingMouseMode("classic", false)).toBe("none");
    expect(openingMouseMode("modern", true)).toBe("zoom");
  });

  it("start with Phasing Off for a 1D FID only", () => {
    expect(phasingStartsOn(meta(1, "time"))).toBe(false);
    expect(phasingStartsOn(meta(1, "freq"))).toBe(true);
    expect(phasingStartsOn(meta(2, "time"))).toBe(true);
    expect(phasingStartsOn(null)).toBe(true);
  });
});

describe("vectorCommandLimit", () => {
  const one = meta(1, "freq");

  it("gives a reason for commands that need a plane, on 1D files only", () => {
    expect(isVector(one)).toBe(true);
    for (const c of ["drawContours", "drawPixmap", "dotPlot", "planeXY", "edgeProjections", "slice1DVertical", "peakPick"] as const) {
      expect(vectorCommandLimit(c, one), c).toMatch(/^This file is 1D: /);
      expect(vectorCommandLimit(c, meta(2, "freq")), c).toBeNull();
      expect(vectorCommandLimit(c, null), c).toBeNull();
    }
  });

  it("leaves what works on a trace: views, 1D modes, phasing, processing, files", () => {
    const allowed = MENUS.flatMap((m) => m.items)
      .map((i) => i.command)
      .filter((c) => vectorCommandLimit(c, one) === null);
    for (const c of [
      "fullView",
      "zoomBack",
      "limits2D",
      "units",
      "append1D",
      "delete1D",
      "slice1DHorizontal",
      "slice1DLocation",
      "mouseLocation2D",
      "slice1DZoom",
      "mouseZoom2D",
      "phaseSettings",
      "autoProcess1D",
      "write",
      "calibrateAxis",
      "hardCopyPlot",
    ] as const) {
      expect(allowed, c).toContain(c);
    }
  });
});
