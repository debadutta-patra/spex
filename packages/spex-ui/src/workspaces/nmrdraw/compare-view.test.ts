import type { AxisMetadata, SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { DEFAULT_PLANE } from "../../state/store";
import { matchPlane, matchPlaneIndex } from "./compare-view";

const axis = (size: number, ppmLeft: number, ppmRight: number, domain: AxisMetadata["domain"] = "freq"): AxisMetadata => {
  // ppm(i) = (orig + sw/N (N-1-i)) / obs: ppm(0) = ppmLeft, ppm(N) = ppmRight.
  const obsMhz = 60.8;
  const swHz = (ppmLeft - ppmRight) * obsMhz;
  return { label: "N", size, swHz, origHz: ppmRight * obsMhz + swHz / size, obsMhz, complex: false, domain } as AxisMetadata;
};
const meta = (axes: AxisMetadata[]): SpectrumMetadata => ({ id: "m", path: "m", dims: axes.length, axes }) as unknown as SpectrumMetadata;

describe("compare pane planes", () => {
  it("matches a Z plane by ppm, the nearest plane inside the compared data", () => {
    const main = axis(128, 135, 100);
    expect(matchPlaneIndex(10, main, main)).toBe(10);
    // The same ppm range at half the points: plane 10 of 128 is plane 5 of 64.
    expect(matchPlaneIndex(10, main, axis(64, 135, 100))).toBe(5);
    // Outside the compared range: clamped to its edge planes.
    expect(matchPlaneIndex(0, main, axis(64, 120, 110))).toBe(0);
    expect(matchPlaneIndex(127, main, axis(64, 120, 110))).toBe(63);
  });

  it("falls back to the same index for time-domain axes, and to 0 without the axis", () => {
    const time = axis(32, 135, 100, "time");
    expect(matchPlaneIndex(7, axis(128, 135, 100), time)).toBe(7);
    expect(matchPlaneIndex(40, time, time)).toBe(31);
    expect(matchPlaneIndex(7, undefined, axis(16, 135, 100))).toBe(7);
    expect(matchPlaneIndex(7, axis(128, 135, 100), undefined)).toBe(0);
  });

  it("matches Z and A of a 3D/4D selection", () => {
    const x = axis(256, 10, 6);
    const y = axis(128, 130, 105);
    const z = axis(64, 180, 170);
    expect(matchPlane({ ...DEFAULT_PLANE, z: 20, a: 3 }, meta([x, y, z]), meta([x, y, z]))).toEqual({ ...DEFAULT_PLANE, z: 20 });
    expect(matchPlane({ ...DEFAULT_PLANE, z: 20 }, null, meta([x, y, z]))).toEqual({ ...DEFAULT_PLANE, z: 20 });
    // An XZ plane is compared with an XZ plane, at the same Y by ppm; 2D data has only its own plane.
    const xz = { ...DEFAULT_PLANE, yAxis: 2, y: 10 };
    expect(matchPlane(xz, meta([x, y, z]), meta([x, axis(64, 130, 105), z]))).toMatchObject({ xAxis: 0, yAxis: 2, y: 5 });
    expect(matchPlane(xz, meta([x, y, z]), meta([x, y]))).toEqual(DEFAULT_PLANE);
  });
});
