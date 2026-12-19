import { describe, expect, it } from "vitest";

import { type AxisCalibration, pointToPpm, ppmToPoint } from "./axis";
import { checkNucleiCompatibility, CrosshairBus, mapPpmViewToLayer } from "./overlay-compositor";

describe("overlay-compositor ppm mapping", () => {
  const baseCal: [AxisCalibration, AxisCalibration] = [
    { size: 128, swHz: 4800, origHz: 4800.78, obsMhz: 800.13 },
    { size: 64, swHz: 2400, origHz: 8513.4, obsMhz: 81.08 },
  ];
  const otherCal: [AxisCalibration, AxisCalibration] = [
    { size: 96, swHz: 4000, origHz: 5200.84, obsMhz: 800.13 },
    { size: 48, swHz: 2000, origHz: 8756.64, obsMhz: 81.08 },
  ];

  it("maps heterogeneous SW/ORIG/sizes so identical ppm lands at identical screen fraction", () => {
    const baseView = { x0: 10, x1: 110, y0: 5, y1: 55 };
    const mapped = mapPpmViewToLayer(baseView, baseCal, otherCal);

    // Pick a known chemical shift (peak G12 at base point (32, 16))
    const xPpm = pointToPpm(32, baseCal[0]);
    const yPpm = pointToPpm(16, baseCal[1]);

    // Fractional position in base view
    const baseFx = (32 - baseView.x0) / (baseView.x1 - baseView.x0);
    const baseFy = (16 - baseView.y0) / (baseView.y1 - baseView.y0);

    // Fractional position in other layer's mapped view
    const otherX = ppmToPoint(xPpm, otherCal[0]);
    const otherY = ppmToPoint(yPpm, otherCal[1]);
    const otherFx = (otherX - mapped.x0) / (mapped.x1 - mapped.x0);
    const otherFy = (otherY - mapped.y0) / (mapped.y1 - mapped.y0);

    expect(otherFx).toBeCloseTo(baseFx, 10);
    expect(otherFy).toBeCloseTo(baseFy, 10);

    // Round-trip back to ppm matches original view edges
    expect(pointToPpm(mapped.x0, otherCal[0])).toBeCloseTo(pointToPpm(baseView.x0, baseCal[0]), 9);
    expect(pointToPpm(mapped.x1, otherCal[0])).toBeCloseTo(pointToPpm(baseView.x1, baseCal[0]), 9);
    expect(pointToPpm(mapped.y0, otherCal[1])).toBeCloseTo(pointToPpm(baseView.y0, baseCal[1]), 9);
    expect(pointToPpm(mapped.y1, otherCal[1])).toBeCloseTo(pointToPpm(baseView.y1, baseCal[1]), 9);
  });

  it("rejects mismatched nuclei and accepts matching case-insensitive labels", () => {
    expect(checkNucleiCompatibility(["HN", "N15"], ["hn", "n15"])).toBeNull();
    expect(checkNucleiCompatibility(["HN", "N15"], ["HN", "C13"])).toMatch(/Y-axis nucleus mismatch/);
    expect(checkNucleiCompatibility(["1H", "15N"], ["13C", "15N"])).toMatch(/X-axis nucleus mismatch/);
  });

  it("broadcasts crosshairs imperatively on CrosshairBus", () => {
    const bus = new CrosshairBus();
    const seen: ({ x: number; y: number } | null)[] = [];
    const off = bus.subscribe((p) => seen.push(p));
    bus.emit({ x: 8.5, y: 120.2 });
    bus.emit(null);
    off();
    bus.emit({ x: 7.0, y: 110.0 });
    expect(seen).toEqual([{ x: 8.5, y: 120.2 }, null]);
  });
});
