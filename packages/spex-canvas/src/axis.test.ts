import { describe, expect, it } from "vitest";

import {
  type AxisCalibration,
  axisTicks,
  axisTicksInRange,
  hasCalibration,
  hzToPoint,
  pointToHz,
  pointToPpm,
  pointToUnit,
  unitText,
  unitToPoint,
} from "./axis";

// 1H-like axis: 512 points over 4800 Hz at 800 MHz.
const axis: AxisCalibration = { size: 512, swHz: 4800, origHz: 1200, obsMhz: 800 };

describe("point and Hz mapping", () => {
  it("follows invariant 3: Hz falls with the point index", () => {
    expect(pointToHz(axis.size - 1, axis)).toBeCloseTo(axis.origHz, 9);
    expect(pointToHz(0, axis)).toBeCloseTo(axis.origHz + (axis.swHz / axis.size) * (axis.size - 1), 9);
    expect(pointToHz(10, axis) / axis.obsMhz).toBeCloseTo(pointToPpm(10, axis), 12);
  });

  it("round-trips every unit", () => {
    for (const unit of ["pts", "hz", "ppm"] as const) {
      for (const i of [-0.5, 0, 17.25, 511, 511.5]) {
        expect(unitToPoint(pointToUnit(i, axis, unit), axis, unit)).toBeCloseTo(i, 9);
      }
    }
    expect(hzToPoint(pointToHz(3, axis), axis)).toBeCloseTo(3, 9);
  });

  it("numbers points from 1, as nmrDraw does", () => {
    expect(pointToUnit(0, axis, "pts")).toBe(1);
    expect(pointToUnit(511, axis, "pts")).toBe(512);
    expect(unitToPoint(1, axis, "pts")).toBe(0);
  });

  it("names units", () => {
    expect(unitText("pts")).toBe("pts");
    expect(unitText("hz")).toBe("Hz");
    expect(unitText("ppm")).toBe("ppm");
  });

  it("knows when an axis can be shown in Hz or ppm", () => {
    expect(hasCalibration(axis, "ppm")).toBe(true);
    expect(hasCalibration({ ...axis, obsMhz: 0 }, "ppm")).toBe(false);
    expect(hasCalibration({ ...axis, obsMhz: 0 }, "hz")).toBe(true);
    expect(hasCalibration({ size: 64, swHz: null as unknown as number }, "hz")).toBe(false);
    expect(hasCalibration(null, "pts")).toBe(true);
  });
});

describe("point ticks", () => {
  it("are whole, round point numbers increasing from the left", () => {
    const ticks = axisTicks(axis, 6, "pts");
    expect(ticks.map((t) => t.value)).toEqual([100, 200, 300, 400, 500]);
    for (let i = 1; i < ticks.length; i++) {
      // Point numbers grow with the index: away from point 0's edge.
      expect(ticks[i]!.fraction).toBeGreaterThan(ticks[i - 1]!.fraction);
    }
    // Point 100 is index 99, whose centre is at (99 + 0.5) / 512 of the extent.
    expect(ticks[0]!.fraction).toBeCloseTo(99.5 / 512, 12);
  });

  it("never step by less than one point", () => {
    const ticks = axisTicksInRange(axis, 9.5, 12.5, 6, "pts");
    expect(ticks.map((t) => t.value)).toEqual([11, 12, 13]);
  });

  it("cover a small time-domain axis", () => {
    const fid: AxisCalibration = { size: 22, swHz: 2000, origHz: 0, obsMhz: 80 };
    const values = axisTicks(fid, 6, "pts").map((t) => t.value);
    expect(values[0]).toBeGreaterThanOrEqual(1);
    expect(values.at(-1)).toBeLessThanOrEqual(22);
    expect(values.every((v) => Number.isInteger(v))).toBe(true);
  });
});

describe("Hz ticks", () => {
  it("are round Hz values, high Hz nearest point 0's edge", () => {
    const ticks = axisTicks(axis, 6, "hz");
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    for (const t of ticks) {
      expect(Number.isInteger(t.value / 1000)).toBe(true);
      expect(t.fraction).toBeGreaterThanOrEqual(0);
      expect(t.fraction).toBeLessThanOrEqual(1);
      expect(pointToHz(-0.5 + t.fraction * axis.size, axis)).toBeCloseTo(t.value, 6);
    }
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]!.fraction).toBeLessThan(ticks[i - 1]!.fraction);
    }
  });

  it("match the ppm ticks' positions scaled by the observe frequency", () => {
    const hz = axisTicks({ ...axis, obsMhz: 1 }, 6, "hz");
    const ppm = axisTicks({ ...axis, obsMhz: 1 }, 6, "ppm");
    expect(hz).toEqual(ppm);
  });
});
