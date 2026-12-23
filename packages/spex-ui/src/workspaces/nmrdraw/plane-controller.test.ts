import { contourLevelIndex } from "@spex/canvas";
import { describe, expect, it } from "vitest";

import { PIXMAP_FID_FLOOR, timeDomainContourLevels } from "./plane-controller";

const frame = (...values: number[]) => ({ data: new Float32Array(values), noiseMad: 2 });

describe("levels a FID opens with", () => {
  it("are nmrDraw's: ten of each sign, First = the largest point / 1.3^10", () => {
    // The first plane of a T1 series in nmrDraw 13.0: largest point -133393, First 9676.08.
    const levels = timeDomainContourLevels(frame(0, 95304, -133393, 3));
    expect(levels).toMatchObject({ mult: 1.3, plev: 10, nlev: 10 });
    expect(levels.fhi).toBeCloseTo(9676.08, 2);
    // The largest point lies above the tenth level, whatever the noise.
    expect(contourLevelIndex(-133393 * 0.999, levels)).toBe(-10);
    expect(timeDomainContourLevels({ ...frame(-133393), noiseMad: null }).fhi).toBe(levels.fhi);
  });

  it("still show the whole decay in the grey PixMap, from a thousandth of the largest point", () => {
    const { fhi } = timeDomainContourLevels(frame(50000, -20));
    expect(fhi * PIXMAP_FID_FLOOR).toBeCloseTo(50, 6);
  });

  it("are valid for a plane without signal, and skip values that are not numbers", () => {
    expect(timeDomainContourLevels(frame(0, 0)).fhi).toBeGreaterThan(0);
    expect(timeDomainContourLevels(frame(NaN, Infinity, 100)).fhi).toBeCloseTo(100 / 1.3 ** 10, 9);
  });
});
