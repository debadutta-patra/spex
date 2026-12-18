import { describe, expect, it } from "vitest";

import {
  boxGrip,
  buttonRole,
  defaultMouseMode,
  estimateNoiseLevels,
  modeTitle,
  MOUSE_MODES,
  pivotAxisOf,
  regionOf,
  statistics,
  thresholdStep,
  wheelAction,
  wheelSteps,
} from "./mouse-modes";

const M = { left: 64, right: 16, top: 12, bottom: 44 };

describe("nmrDraw mouse modes", () => {
  it("names the buttons as nmrDraw 12.6's title bar does", () => {
    expect(modeTitle("sliceH", "classic")).toBe(
      "Horizontal 1D. Inside: [Select] [Pan] [Zoom] Outside: [Phase Pivot] [Scale] [Offset] Use 'e' to exit.",
    );
    expect(modeTitle("sliceBoth", "classic")).toMatch(/^Horizontal and Vertical 1D\. /);
    expect(modeTitle("location", "classic")).toBe("Location and Intensity. [Select] [Select] [Save as Info] Use 'e' to exit.");
    expect(modeTitle("zoom", "classic")).toMatch(/Outside: \[Exit\] \[Click for Statistics\] \[Click for Full 2D\]/);
    expect(modeTitle("zoom1D", "classic")).toMatch(/\[Click for Full 1D\]/);
    expect(modeTitle("peakEdit", "classic")).toMatch(/^Peak Editing\. Inside: \[Insert Peak\]/);
    expect(MOUSE_MODES.location1D.needsSlice).toBe(true);
  });

  it("starts with no mode in Classic and 2D Zoom in Modern", () => {
    expect(defaultMouseMode("classic")).toBe("none");
    expect(defaultMouseMode("modern")).toBe("zoom");
  });

  it("gives each button its role inside the plot and on the border", () => {
    expect(buttonRole("none", "inside", 0)).toBe("none");
    expect(buttonRole("sliceH", "inside", 0)).toBe("select");
    expect(buttonRole("sliceV", "bottom", 0)).toBe("phasePivot");
    expect(buttonRole("sliceV", "left", 1)).toBe("scale");
    expect(buttonRole("sliceV", "right", 2)).toBe("offset");
    expect(buttonRole("zoom", "inside", 2)).toBe("clickZoom");
    expect(buttonRole("zoom", "bottom", 0)).toBe("exit");
    expect(buttonRole("zoom", "bottom", 3)).toBe("none");
  });

  it("finds the region of a point and the pivot axis of a border", () => {
    expect(regionOf({ x: 10, y: 10 }, 400, 300, M)).toBe("inside");
    expect(regionOf({ x: 10, y: 320 }, 400, 300, M)).toBe("bottom");
    expect(regionOf({ x: -30, y: 100 }, 400, 300, M)).toBe("left");
    expect(regionOf({ x: 410, y: 100 }, 400, 300, M)).toBe("right");
    expect(regionOf({ x: 10, y: -5 }, 400, 300, M)).toBe("top");
    expect(regionOf({ x: 10, y: 400 }, 400, 300, M)).toBeNull();
    expect(pivotAxisOf("bottom")).toBe(0);
    expect(pivotAxisOf("left")).toBe(1);
    expect(pivotAxisOf("inside")).toBeNull();
  });
});

describe("the wheel", () => {
  it("steps planes over the plot, the threshold over an axis, and zooms with Ctrl (Classic)", () => {
    expect(wheelAction("classic", "inside", false, 8)).toBe("plane");
    expect(wheelAction("classic", "inside", false, 1)).toBe("none");
    expect(wheelAction("classic", "bottom", false, 1)).toBe("threshold");
    expect(wheelAction("classic", "left", false, 8)).toBe("threshold");
    expect(wheelAction("classic", "inside", true, 8)).toBe("zoom");
    expect(wheelAction("modern", "inside", false, 8)).toBe("zoom");
    expect(wheelAction("modern", "bottom", false, 8)).toBe("none");
    expect(wheelAction("classic", null, false, 8)).toBe("none");
  });

  it("counts one step per notch; up is positive", () => {
    // Notches: Chrome 100 or 120, Firefox about 50; a fast spin sends several in one event.
    expect(wheelSteps(0, -100, 0)).toEqual({ steps: 1, carry: 0 });
    expect(wheelSteps(0, 120, 0)).toEqual({ steps: -1, carry: 0 });
    expect(wheelSteps(0, 53, 0)).toEqual({ steps: -1, carry: 0 });
    expect(wheelSteps(0, -360, 0)).toEqual({ steps: 3, carry: 0 });
    // Trackpad deltas add up.
    expect(wheelSteps(0, -20, 0)).toEqual({ steps: 0, carry: 20 });
    expect(wheelSteps(90, -30, 0)).toEqual({ steps: 1, carry: 20 });
    expect(wheelSteps(0, 0, 0)).toEqual({ steps: 0, carry: 0 });
    expect(wheelSteps(0, 3, 1)).toEqual({ steps: -1, carry: 0 });
  });

  it("multiplies First by Factor going up and divides going down (nmrDraw: 1.681e7, 2.1853e7, 2.84089e7)", () => {
    const levels = { fhi: 1.681e7, mult: 1.3, plev: 10, nlev: 10 };
    const up = thresholdStep(levels, 1);
    expect(up.fhi).toBeCloseTo(2.1853e7, -1);
    expect(thresholdStep(up, 1).fhi).toBeCloseTo(2.84089e7, -2);
    expect(thresholdStep(thresholdStep(up, 1), -1).fhi).toBeCloseTo(2.1853e7, -1);
    expect(thresholdStep(levels, 2)).toMatchObject({ mult: 1.3, plev: 10, nlev: 10 });
  });
});

describe("Estimate Noise", () => {
  it("sets only First, to 6 × the noise", () => {
    const levels = { fhi: 1.681e7, mult: 1.3, plev: 10, nlev: 7 };
    expect(estimateNoiseLevels(levels, 381162)).toEqual({ fhi: 6 * 381162, mult: 1.3, plev: 10, nlev: 7 });
    expect(estimateNoiseLevels(levels, 0)).toBeNull();
    expect(estimateNoiseLevels(levels, Number.NaN)).toBeNull();
  });
});

describe("zoom box", () => {
  const box = { x0: 100, y0: 100, x1: 200, y1: 150 };
  it("grabs corners and edges", () => {
    expect(boxGrip(box, { x: 101, y: 99 })).toEqual({ x: "x0", y: "y0" });
    expect(boxGrip(box, { x: 150, y: 151 })).toEqual({ x: null, y: "y1" });
    expect(boxGrip(box, { x: 150, y: 125 })).toBeNull();
    expect(boxGrip(box, { x: 400, y: 400 })).toBeNull();
    expect(boxGrip(null, { x: 100, y: 100 })).toBeNull();
  });

  it("summarises values", () => {
    expect(statistics([1, -1, 3, Number.NaN])).toEqual({ n: 3, min: -1, max: 3, mean: 1, rms: Math.sqrt(11 / 3) });
  });
});
