import { describe, expect, it } from "vitest";

import { canvasToData, dataToCanvas, type RoiViewport } from "./roi-layer";

describe("roi-layer coordinate mapping", () => {
  const vp: RoiViewport = {
    left: 50,
    top: 20,
    width: 400,
    height: 300,
    // Canonical NMR inverted ppm orientation (high ppm left & bottom).
    xLeft: 10.0,
    xRight: 6.0,
    yBottom: 130.0,
    yTop: 110.0,
  };

  it("round-trips data <-> canvas coordinates with inverted NMR axes", () => {
    const [px, py] = dataToCanvas(vp, 8.0, 120.0);
    expect(px).toBeCloseTo(250, 6);
    expect(py).toBeCloseTo(170, 6);
    const [x, y] = canvasToData(vp, px, py);
    expect(x).toBeCloseTo(8.0, 6);
    expect(y).toBeCloseTo(120.0, 6);
  });

  it("maps high ppm to left and bottom edges", () => {
    const [pxLeft, pyBottom] = dataToCanvas(vp, 10.0, 130.0);
    expect(pxLeft).toBeCloseTo(50, 6);
    expect(pyBottom).toBeCloseTo(320, 6);
  });
});
