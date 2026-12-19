import { describe, expect, it } from "vitest";

import {
  defaultPaletteForIndex,
  hexToHsvRamp,
  type OverlayLayerConfig,
  parseOverlaySession,
  reorderList,
  serializeOverlaySession,
} from "./model";

describe("overlay/model", () => {
  it("converts hex colors to valid HSV ramps and cycles palette defaults", () => {
    const r = hexToHsvRamp("#38bdf8");
    expect(r.hueStart).toBeGreaterThan(180);
    expect(r.hueStart).toBeLessThan(220);
    expect(defaultPaletteForIndex(0).pos).not.toBe(defaultPaletteForIndex(1).pos);
  });

  it("reorders layers and round-trips JSON sessions without spectral data", () => {
    const layers: OverlayLayerConfig[] = [
      {
        id: "l1",
        path: "2d_real.ft2",
        color: "#38bdf8",
        negColor: "#f87171",
        levels: { fhi: 5, mult: 1.4, plev: 12, nlev: 12 },
        thresholdMultiplier: 1.0,
        opacity: 1,
        visible: true,
        drawMode: "contour",
        z: 0,
        a: 0,
      },
      {
        id: "l2",
        path: "2d_overlay_shift.ft2",
        color: "#4ade80",
        negColor: "#fb923c",
        levels: null,
        thresholdMultiplier: 1.5,
        opacity: 0.85,
        visible: true,
        drawMode: "contour",
        z: 0,
        a: 0,
      },
    ];
    const reordered = reorderList(layers, 0, 1);
    expect(reordered.map((l) => l.id)).toEqual(["l2", "l1"]);

    const json = serializeOverlaySession(reordered, "independent", true);
    const parsed = parseOverlaySession(json);
    expect(parsed.zoomMode).toBe("independent");
    expect(parsed.layers.map((l) => l.path)).toEqual(["2d_overlay_shift.ft2", "2d_real.ft2"]);
    expect(parsed.layers[0]!.thresholdMultiplier).toBe(1.5);
  });
});
