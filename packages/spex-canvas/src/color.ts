// Colour ramps and lookup tables for contour and pixmap rendering.
//
// Hue, saturation and value are all in [0, 1]. `hsvToRgb` here and `hsv2rgb`
// in shaders.ts are the same formula, so the unit tests pin the GPU colours.

export type Rgb = [number, number, number];
export type Rgba = [number, number, number, number];

/**
 * HSV ramp across contour levels: level 0 gets (`hueStart`, `saturation`,
 * `value`), the last level (`hueEnd`, `saturationEnd`, `valueEnd`). The end
 * saturation and value default to the start ones.
 */
export interface HsvRamp {
  hueStart: number;
  hueEnd: number;
  saturation: number;
  value: number;
  saturationEnd?: number;
  valueEnd?: number;
}

/**
 * nmrDraw's 2D Colors window gives each ramp an origin and an endpoint as
 * hue, saturation and value on a 0–100 scale. This converts one to an HsvRamp.
 */
export function nmrDrawRamp(origin: [number, number, number], endpoint: [number, number, number]): HsvRamp {
  return {
    hueStart: origin[0] / 100,
    saturation: origin[1] / 100,
    value: origin[2] / 100,
    hueEnd: endpoint[0] / 100,
    saturationEnd: endpoint[1] / 100,
    valueEnd: endpoint[2] / 100,
  };
}

/** nmrDraw 12.6's positive levels: origin H 50 S 100 V 80, endpoint H 69 S 100 V 100 (cyan to blue). */
export const NMRDRAW_POSITIVE_RAMP: HsvRamp = nmrDrawRamp([50, 100, 80], [69, 100, 100]);
/** nmrDraw 12.6's negative levels: origin H 0 S 100 V 80, endpoint H 20 S 100 V 100 (red to yellow). */
export const NMRDRAW_NEGATIVE_RAMP: HsvRamp = nmrDrawRamp([0, 100, 80], [20, 100, 100]);

/** Warm ramp for positive levels: red through yellow. */
export const DEFAULT_POSITIVE_RAMP: HsvRamp = { hueStart: 0.0, hueEnd: 0.16, saturation: 0.85, value: 1 };
/** Cool ramp for negative levels: blue through cyan. */
export const DEFAULT_NEGATIVE_RAMP: HsvRamp = { hueStart: 0.66, hueEnd: 0.5, saturation: 0.85, value: 1 };

/** Default pane background (matches the Phase 0 plane view). */
export const DEFAULT_BACKGROUND: Rgba = [0.043, 0.055, 0.078, 1];

/** HSV to RGB; hue wraps, so 1.0 is red again. */
export function hsvToRgb(h: number, s: number, v: number): Rgb {
  const hue = h - Math.floor(h);
  const f = (n: number) => {
    const k = (n + hue * 6) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

/** Colour of ramp position t in [0, 1]. */
export function rampColor(ramp: HsvRamp, t: number): Rgb {
  const u = Math.min(1, Math.max(0, t));
  const mix = (a: number, b: number) => a + (b - a) * u;
  return hsvToRgb(
    mix(ramp.hueStart, ramp.hueEnd),
    mix(ramp.saturation, ramp.saturationEnd ?? ramp.saturation),
    mix(ramp.value, ramp.valueEnd ?? ramp.value),
  );
}

/** Colour of contour level k (0-based) out of `count` levels of one sign. */
export function levelColor(ramp: HsvRamp, k: number, count: number): Rgb {
  return rampColor(ramp, count > 1 ? k / (count - 1) : 0);
}

/**
 * A pixmap lookup table: `size` RGBA8 entries for positive intensities (row 0)
 * then `size` for negative ones (row 1). Entry 0 is the threshold, entry
 * `size - 1` the maximum. Uploaded as a `size x 2` texture.
 */
export interface ColorLut {
  size: number;
  /** `size * 2 * 4` bytes: row 0 positive, row 1 negative. */
  rgba: Uint8Array;
}

/** Builds a LUT from two colour functions of t in [0, 1]. */
export function buildLut(positive: (t: number) => Rgb, negative: (t: number) => Rgb, size = 256): ColorLut {
  const rgba = new Uint8Array(size * 2 * 4);
  const put = (row: number, fn: (t: number) => Rgb) => {
    for (let i = 0; i < size; i++) {
      const [r, g, b] = fn(size > 1 ? i / (size - 1) : 0);
      const o = (row * size + i) * 4;
      rgba[o] = Math.round(clamp01(r) * 255);
      rgba[o + 1] = Math.round(clamp01(g) * 255);
      rgba[o + 2] = Math.round(clamp01(b) * 255);
      rgba[o + 3] = 255;
    }
  };
  put(0, positive);
  put(1, negative);
  return { size, rgba };
}

/** HSV ramps as a pixmap LUT. */
export function hsvLut(
  positive: HsvRamp = DEFAULT_POSITIVE_RAMP,
  negative: HsvRamp = DEFAULT_NEGATIVE_RAMP,
  size = 256,
): ColorLut {
  return buildLut((t) => rampColor(positive, t), (t) => rampColor(negative, t), size);
}

/** Linear blends from `lo` to `hi` per sign. */
export function gradientLut(posLo: Rgb, posHi: Rgb, negLo: Rgb, negHi: Rgb, size = 256): ColorLut {
  return buildLut((t) => mixRgb(posLo, posHi, t), (t) => mixRgb(negLo, negHi, t), size);
}

/** Diverging map: both signs fade from the background to a saturated end colour. */
export function divergingLut(
  posEnd: Rgb = [0.85, 0.2, 0.15],
  negEnd: Rgb = [0.15, 0.4, 0.9],
  background: Rgb = [DEFAULT_BACKGROUND[0], DEFAULT_BACKGROUND[1], DEFAULT_BACKGROUND[2]],
  size = 256,
): ColorLut {
  return gradientLut(background, posEnd, background, negEnd, size);
}

/** Grey ramp for both signs. */
export function grayscaleLut(size = 256): ColorLut {
  return gradientLut([0.15, 0.15, 0.15], [1, 1, 1], [0.15, 0.15, 0.15], [1, 1, 1], size);
}

/** The Phase 0 two-colour pixmap: dark red to gold positive, navy to cyan negative. */
export function classicLut(size = 256): ColorLut {
  return gradientLut([0.55, 0.1, 0.1], [1.0, 0.85, 0.35], [0.08, 0.2, 0.55], [0.45, 0.9, 1.0], size);
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
