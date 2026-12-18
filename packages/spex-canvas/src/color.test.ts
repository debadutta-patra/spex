import { describe, expect, it } from "vitest";

import { NMRDRAW_NEGATIVE_RAMP, NMRDRAW_POSITIVE_RAMP, nmrDrawRamp, rampColor } from "./color";

describe("nmrDraw 2D colours", () => {
  it("reads H, S, V on nmrDraw's 0–100 scale", () => {
    expect(nmrDrawRamp([50, 100, 80], [69, 100, 100])).toEqual(NMRDRAW_POSITIVE_RAMP);
    expect(NMRDRAW_NEGATIVE_RAMP).toMatchObject({ hueStart: 0, hueEnd: 0.2, value: 0.8, valueEnd: 1 });
  });

  it("blends saturation and value from origin to endpoint", () => {
    // Positive origin: H 50 (cyan) at V 80; endpoint H 69 (blue) at V 100.
    const [r0, g0, b0] = rampColor(NMRDRAW_POSITIVE_RAMP, 0);
    expect([r0, g0, b0].map((v) => Number(v.toFixed(3)))).toEqual([0, 0.8, 0.8]);
    const [, , b1] = rampColor(NMRDRAW_POSITIVE_RAMP, 1);
    expect(b1).toBeCloseTo(1, 6);
    // Without end values the ramp keeps one saturation and value.
    expect(rampColor({ hueStart: 0, hueEnd: 0, saturation: 1, value: 0.5 }, 1)).toEqual([0.5, 0, 0]);
  });
});
