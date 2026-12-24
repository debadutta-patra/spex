import { rampColor } from "@spex/canvas";
import { describe, expect, it } from "vitest";

import {
  defaultPaletteForIndex,
  hexToHsvRamp,
  type OverlayLayerConfig,
  parseOverlaySession,
  reorderList,
  serializeOverlaySession,
  shownColor,
} from "./model";

describe("overlay/model", () => {
  it("converts hex colors to valid HSV ramps and cycles palette defaults", () => {
    // The lowest contour has the chosen colour, and the ramp stays near its hue.
    for (const hex of ["#38bdf8", "#f87171", "#4ade80", "#fbbf24"]) {
      const ramp = hexToHsvRamp(hex);
      const got = rampColor(ramp, 0).map((v) => Math.round(v * 255));
      expect(got).toEqual([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
      expect(ramp.hueEnd - ramp.hueStart).toBeCloseTo(14 / 360, 9);
    }
    // On a light page the palette's colours are darker; the user's own stay.
    expect(shownColor("#38bdf8", "dark")).toBe("#38bdf8");
    expect(shownColor("#38bdf8", "light")).not.toBe("#38bdf8");
    expect(shownColor("#123456", "light")).toBe("#123456");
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
        signs: { positive: true, negative: false },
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
        signs: { positive: true, negative: true },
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
    expect(parsed.layers.map((l) => l.signs)).toEqual([layers[1]!.signs, layers[0]!.signs]);
    // A session saved before there were switches for the signs shows both.
    expect(parseOverlaySession(json.replace(/"signs"/g, "\"other\"")).layers[1]!.signs).toEqual({ positive: true, negative: true });
  });
});
