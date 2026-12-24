import { describe, expect, it } from "vitest";

import { classicLut, fadedRamp, hsvLut, hsvToRgb, levelColor, levelOpacity, rampColor, rgbToHsv } from "./color";
import { paneToDevice } from "./context-manager";
import { formatTick } from "./hud";
import {
  contourLevelCoordinate,
  contourLevelHeights,
  contourLevelIndex,
  type ContourLevels,
  defaultContourLevels,
  levelsToReach,
  respaceContourLevels,
  stepContourLevels,
} from "./levels";
import { planTileSpans, TILE_OVERLAP } from "./texture-pool";
import { resolveAlong, traceOrientation, type TraceSpec } from "./trace-renderer";

const LEVELS: ContourLevels = { fhi: 10, mult: 2, plev: 4, nlev: 2 };

describe("contour level math", () => {
  it("places level k at fhi * mult^k for each sign", () => {
    const { positive, negative } = contourLevelHeights(LEVELS);
    expect(positive).toEqual([10, 20, 40, 80]);
    expect(negative).toEqual([-10, -20]);
  });

  it("puts each level height exactly on an integer level coordinate", () => {
    const { positive } = contourLevelHeights({ fhi: 3.7, mult: 1.3, plev: 12, nlev: 0 });
    positive.forEach((h, k) => {
      expect(contourLevelCoordinate(h, { fhi: 3.7, mult: 1.3 })).toBeCloseTo(k, 9);
      expect(contourLevelCoordinate(-h, { fhi: 3.7, mult: 1.3 })).toBeCloseTo(k, 9);
    });
  });

  it("computes L(v) = floor(ln(|v|/fhi)/ln(mult)), signed and 1-based", () => {
    expect(contourLevelIndex(9.99, LEVELS)).toBe(0); // below fhi
    expect(contourLevelIndex(10, LEVELS)).toBe(1);
    expect(contourLevelIndex(19.9, LEVELS)).toBe(1);
    expect(contourLevelIndex(20, LEVELS)).toBe(2);
    expect(contourLevelIndex(159, LEVELS)).toBe(4);
    expect(contourLevelIndex(160, LEVELS)).toBe(0); // beyond plev
    expect(contourLevelIndex(-15, LEVELS)).toBe(-1);
    expect(contourLevelIndex(-25, LEVELS)).toBe(-2);
    expect(contourLevelIndex(-45, LEVELS)).toBe(0); // beyond nlev
    expect(contourLevelIndex(Number.NaN, LEVELS)).toBe(0);
    expect(contourLevelIndex(50, { ...LEVELS, mult: 1 })).toBe(0); // invalid levels
  });

  it("hides a sign with zero levels", () => {
    expect(contourLevelHeights({ ...LEVELS, nlev: 0 }).negative).toEqual([]);
    expect(contourLevelIndex(-15, { ...LEVELS, nlev: 0 })).toBe(0);
  });

  it("counts levels needed to reach a maximum", () => {
    expect(levelsToReach(10, 2, 9)).toBe(0);
    expect(levelsToReach(10, 2, 10)).toBe(1);
    expect(levelsToReach(10, 2, 79)).toBe(3);
    expect(levelsToReach(10, 2, 80)).toBe(4);
  });

  it("picks default levels from the noise and each sign's extreme", () => {
    const data = new Float32Array([0.1, 300, -45, 2, Number.NaN]);
    const levels = defaultContourLevels({ data, noiseMad: 2 }, 2);
    expect(levels).toEqual({ fhi: 10, mult: 2, plev: 5, nlev: 3 });
    const none = defaultContourLevels({ data: new Float32Array([0, 0]), noiseMad: null });
    expect(none.fhi).toBeGreaterThan(0);
    expect(none.plev).toBe(0);
  });

  it("steps the lowest level by whole multiples (nmrDraw +/-)", () => {
    expect(stepContourLevels(LEVELS, 1).fhi).toBeCloseTo(20, 12);
    expect(stepContourLevels(LEVELS, -2).fhi).toBeCloseTo(2.5, 12);
    expect(stepContourLevels(LEVELS, 1).plev).toBe(4);
  });

  it("fits another number of levels into the same range", () => {
    const from = { fhi: 10, mult: 1.3, plev: 16, nlev: 5 };
    const top = (l: typeof from) => l.fhi * l.mult ** (l.plev - 1);
    for (const n of [2, 6, 31, 64]) {
      const to = respaceContourLevels(from, n);
      expect(to).toMatchObject({ fhi: 10, plev: n });
      expect(top(to) / top(from)).toBeCloseTo(1, 9);
    }
    expect(respaceContourLevels(from, 31).nlev).toBe(9);
    expect(respaceContourLevels({ ...from, nlev: 0 }, 31).nlev).toBe(0);
    expect(respaceContourLevels(from, 1000).plev).toBe(64);
    // No range to divide: the levels are added on top.
    expect(respaceContourLevels({ ...from, plev: 1, nlev: 0 }, 4)).toEqual({ ...from, plev: 4, nlev: 0 });
    expect(respaceContourLevels({ ...from, plev: 0, nlev: 0 }, 4)).toEqual({ ...from, plev: 4, nlev: 4 });
  });
});

describe("colour ramps", () => {
  it("converts HSV primaries", () => {
    expect(hsvToRgb(0, 1, 1)).toEqual([1, 0, 0]);
    expect(hsvToRgb(1 / 3, 1, 1).map((c) => Number(c.toFixed(9)))).toEqual([0, 1, 0]);
    expect(hsvToRgb(2 / 3, 1, 1).map((c) => Number(c.toFixed(9)))).toEqual([0, 0, 1]);
    expect(hsvToRgb(1, 1, 1)).toEqual([1, 0, 0]); // hue wraps
    expect(hsvToRgb(0.3, 0, 0.5)).toEqual([0.5, 0.5, 0.5]); // no saturation is grey
  });

  it("spreads levels evenly across a ramp", () => {
    const ramp = { hueStart: 0, hueEnd: 2 / 3, saturation: 1, value: 1 };
    expect(levelColor(ramp, 0, 3)).toEqual(rampColor(ramp, 0));
    expect(levelColor(ramp, 2, 3)).toEqual(rampColor(ramp, 1));
    expect(levelColor(ramp, 0, 1)).toEqual(rampColor(ramp, 0));
    expect(rampColor(ramp, 5)).toEqual(rampColor(ramp, 1)); // clamped
  });

  it("converts RGB back to HSV", () => {
    for (const rgb of [[1, 0, 0], [0.2, 0.7, 0.4], [0.1, 0.3, 0.9], [0.9, 0.1, 0.5], [0.5, 0.5, 0.5], [0, 0, 0]] as [number, number, number][]) {
      hsvToRgb(...rgbToHsv(rgb)).forEach((v, i) => expect(v).toBeCloseTo(rgb[i]!, 9));
    }
  });

  it("fades one colour from the first level to the last; a single level is solid", () => {
    const ramp = fadedRamp("#0072B2", 0.6);
    expect(levelColor(ramp, 0, 5)).toEqual(levelColor(ramp, 4, 5));
    expect([0, 1, 2].map((k) => levelOpacity(ramp, k, 3))).toEqual([0.6, 0.8, 1]);
    expect(levelOpacity(ramp, 0, 1)).toBe(1);
    expect(levelOpacity({ hueStart: 0, hueEnd: 1, saturation: 1, value: 1 }, 0, 3)).toBe(1);
  });

  it("lets a fading ramp come out of the background in a LUT", () => {
    const { rgba } = hsvLut(fadedRamp("#0072B2", 0.6), undefined, 16, [1, 1, 1, 1]);
    expect(Array.from(rgba.slice(0, 3))).toEqual([255, 255, 255]);
    expect(Array.from(rgba.slice(15 * 4, 15 * 4 + 3))).toEqual([0, 0x72, 0xb2]);
  });

  it("builds two-row RGBA8 LUTs", () => {
    const lut = hsvLut(undefined, undefined, 16);
    expect(lut.size).toBe(16);
    expect(lut.rgba.length).toBe(16 * 2 * 4);
    expect(lut.rgba[3]).toBe(255);
    const classic = classicLut(256);
    // Row 0 starts dark red and ends gold; row 1 starts navy.
    expect(Array.from(classic.rgba.slice(0, 3))).toEqual([140, 26, 26]);
    expect(Array.from(classic.rgba.slice(255 * 4, 255 * 4 + 3))).toEqual([255, 217, 89]);
    expect(Array.from(classic.rgba.slice(256 * 4, 256 * 4 + 3))).toEqual([20, 51, 140]);
  });
});

describe("planTileSpans (tiling above MAX_TEXTURE_SIZE)", () => {
  it("uses one tile when the axis fits", () => {
    expect(planTileSpans(512, 512)).toEqual([{ start: 0, size: 512, ownLo: -0.5, ownHi: 511.5 }]);
  });

  for (const [n, max] of [
    [513, 512],
    [1000, 64],
    [130, 8],
    [4097, 4096],
  ] as const) {
    it(`covers ${n} points with tiles of at most ${max}`, () => {
      const spans = planTileSpans(n, max);
      expect(spans.length).toBeGreaterThan(1);
      expect(spans[0]!.ownLo).toBe(-0.5);
      expect(spans.at(-1)!.ownHi).toBe(n - 0.5);
      for (let i = 0; i < spans.length; i++) {
        const s = spans[i]!;
        expect(s.size).toBeLessThanOrEqual(max);
        expect(s.start + s.size).toBeLessThanOrEqual(n);
        // Owned ranges abut exactly.
        if (i > 0) {
          expect(s.ownLo).toBe(spans[i - 1]!.ownHi);
          expect(s.start).toBe(spans[i - 1]!.start + max - TILE_OVERLAP);
        }
        // Every owned point has both bilinear neighbours plus one margin texel inside the tile.
        const lastNeeded = Math.min(Math.floor(s.ownHi) + 1, n - 1);
        expect(lastNeeded).toBeLessThan(s.start + s.size);
        expect(Math.max(Math.floor(s.ownLo), 0)).toBeGreaterThanOrEqual(s.start);
      }
    });
  }

  it("rejects tiles too small to overlap", () => {
    expect(() => planTileSpans(100, 3)).toThrow();
    expect(() => planTileSpans(0, 64)).toThrow();
  });
});

describe("paneToDevice", () => {
  it("flips to GL's bottom-left origin and scales by devicePixelRatio", () => {
    expect(paneToDevice({ x: 10, y: 20, width: 100, height: 50 }, 400, 2)).toEqual({
      x: 20,
      y: 400 - 140,
      width: 200,
      height: 100,
    });
  });

  it("rounds edges so adjacent panes neither overlap nor leave gaps", () => {
    const a = paneToDevice({ x: 0, y: 0, width: 33.3, height: 10 }, 100, 1.5);
    const b = paneToDevice({ x: 33.3, y: 0, width: 33.3, height: 10 }, 100, 1.5);
    expect(a.x + a.width).toBe(b.x);
  });
});

describe("Trace1DRenderer geometry", () => {
  const spec: TraceSpec = {
    axis: "x",
    data: new Float32Array(8),
    color: [1, 1, 1, 1],
    valueRange: [0, 1],
  };

  it("orients Y slices vertically and others horizontally", () => {
    expect(traceOrientation(spec)).toBe("horizontal");
    expect(traceOrientation({ ...spec, axis: "y" })).toBe("vertical");
    expect(traceOrientation({ ...spec, axis: "z" })).toBe("horizontal");
    expect(traceOrientation({ ...spec, axis: "a", orientation: "vertical" })).toBe("vertical");
  });

  it("follows the camera for X/Y slices and spans the data otherwise", () => {
    const camera = { view: { x0: 2, x1: 5, y0: 1, y1: 3 } } as unknown as Parameters<typeof resolveAlong>[1];
    expect(resolveAlong(spec, camera)).toEqual([2, 5]);
    expect(resolveAlong({ ...spec, axis: "y" }, camera)).toEqual([1, 3]);
    expect(resolveAlong({ ...spec, axis: "z" }, camera)).toEqual([-0.5, 7.5]);
    expect(resolveAlong({ ...spec, axis: "z", firstIndex: 4 }, null)).toEqual([3.5, 11.5]);
    expect(resolveAlong({ ...spec, along: [0, 1] }, camera)).toEqual([0, 1]);
  });
});

describe("formatTick", () => {
  it("prints just enough decimals for the tick step", () => {
    expect(formatTick(120, 5)).toBe("120");
    expect(formatTick(8.5, 0.5)).toBe("8.5");
    expect(formatTick(8.25, 0.05)).toBe("8.25");
  });
});
