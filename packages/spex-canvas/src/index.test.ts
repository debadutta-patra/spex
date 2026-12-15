import { describe, expect, it } from "vitest";

import manifest from "../../../fixtures/golden/manifest.json";
import {
  type AxisCalibration,
  axisTicks,
  defaultLevels,
  pointToPpm,
  ppmToPoint,
  viewportToPoint,
} from "./index";

interface ManifestAxis {
  size: number;
  sw_hz: number;
  obs_mhz: number;
  orig_hz: number;
}

function calibration(axis: ManifestAxis): AxisCalibration {
  return { size: axis.size, swHz: axis.sw_hz, origHz: axis.orig_hz, obsMhz: axis.obs_mhz };
}

const plane = manifest.fixtures["2d_real"];
const [xAxis, yAxis] = plane.nmrpipe.axes.map(calibration) as [AxisCalibration, AxisCalibration];

describe("pointToPpm (AGENTS.md invariant 3)", () => {
  it("puts the highest ppm at index 0, the left of X and the bottom of Y", () => {
    for (const axis of [xAxis, yAxis]) {
      const first = pointToPpm(0, axis);
      const last = pointToPpm(axis.size - 1, axis);
      expect(first).toBeGreaterThan(last);
      for (let i = 1; i < axis.size; i++) {
        expect(pointToPpm(i, axis)).toBeLessThan(pointToPpm(i - 1, axis));
      }
    }
  });

  it("puts ORIG at the last point", () => {
    expect(pointToPpm(xAxis.size - 1, xAxis) * xAxis.obsMhz).toBeCloseTo(xAxis.origHz, 6);
  });

  it("matches the golden fixture's ppm bounds", () => {
    const [xHi, xLo] = plane.x_ppm_bounds as [number, number];
    const [yHi, yLo] = plane.y_ppm_bounds as [number, number];
    expect(pointToPpm(0, xAxis)).toBeCloseTo(xHi, 9);
    expect(pointToPpm(xAxis.size - 1, xAxis)).toBeCloseTo(xLo, 9);
    expect(pointToPpm(0, yAxis)).toBeCloseTo(yHi, 9);
    expect(pointToPpm(yAxis.size - 1, yAxis)).toBeCloseTo(yLo, 9);
  });
});

describe("ppmToPoint", () => {
  it("inverts pointToPpm", () => {
    for (const axis of [xAxis, yAxis]) {
      for (const i of [0, 10.5, axis.size - 1]) {
        expect(ppmToPoint(pointToPpm(i, axis), axis)).toBeCloseTo(i, 9);
      }
    }
  });
});

describe("viewportToPoint (high ppm at the left of X and the bottom of Y)", () => {
  const [w, h] = [400, 200];
  const [nx, ny] = [xAxis.size, yAxis.size];

  it("maps the bottom-left corner to point (0, 0): the highest ppm on both axes", () => {
    const p = viewportToPoint(0, h, w, h, nx, ny);
    expect(p).toEqual({ x: -0.5, y: -0.5 });
    const leftPpm = pointToPpm(viewportToPoint(0, h / 2, w, h, nx, ny).x, xAxis);
    const rightPpm = pointToPpm(viewportToPoint(w, h / 2, w, h, nx, ny).x, xAxis);
    expect(leftPpm).toBeGreaterThan(rightPpm);
    const bottomPpm = pointToPpm(viewportToPoint(w / 2, h, w, h, nx, ny).y, yAxis);
    const topPpm = pointToPpm(viewportToPoint(w / 2, 0, w, h, nx, ny).y, yAxis);
    expect(bottomPpm).toBeGreaterThan(topPpm);
  });

  it("puts point centers at the middle of their cells", () => {
    const cellW = w / nx;
    const cellH = h / ny;
    expect(viewportToPoint(cellW * 0.5, h - cellH * 0.5, w, h, nx, ny)).toEqual({ x: 0, y: 0 });
    const last = viewportToPoint(w - cellW * 0.5, cellH * 0.5, w, h, nx, ny);
    expect(last.x).toBeCloseTo(nx - 1, 9);
    expect(last.y).toBeCloseTo(ny - 1, 9);
  });
});

describe("defaultLevels", () => {
  it("sets the threshold at 5x noise and the maximum at the largest magnitude", () => {
    const data = new Float32Array([0.1, -0.2, 120, -75, Number.NaN]);
    expect(defaultLevels({ data, noiseMad: 0.4 })).toEqual({ threshold: 2, maxAbs: 120 });
  });

  it("falls back to 2% of the maximum without a noise estimate", () => {
    const data = new Float32Array([1, -50]);
    expect(defaultLevels({ data, noiseMad: null })).toEqual({ threshold: 1, maxAbs: 50 });
    expect(defaultLevels({ data, noiseMad: 0 })).toEqual({ threshold: 1, maxAbs: 50 });
  });
});

describe("axisTicks", () => {
  it("gives round ppm values, high ppm nearest point 0's edge", () => {
    const ticks = axisTicks(yAxis, 6);
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    for (const t of ticks) {
      expect(t.fraction).toBeGreaterThanOrEqual(0);
      expect(t.fraction).toBeLessThanOrEqual(1);
      expect(Number.isInteger(t.value / 5)).toBe(true);
    }
    // Sorted by ascending ppm, so fractions descend: high ppm sits at the bottom.
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]!.fraction).toBeLessThan(ticks[i - 1]!.fraction);
    }
  });

  it("returns nothing for a degenerate axis", () => {
    expect(axisTicks({ ...xAxis, swHz: 0 })).toEqual([]);
  });
});
