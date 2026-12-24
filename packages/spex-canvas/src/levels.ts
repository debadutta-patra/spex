import type { PlaneFrame } from "@spex/protocol";

/** Intensity mapping: values with `|v| < threshold` are background; `maxAbs` is full colour. */
export interface PlaneLevels {
  threshold: number;
  maxAbs: number;
}

/** Noise multiples below which a point counts as baseline. */
export const DEFAULT_NOISE_MULTIPLE = 5;

/**
 * Starting levels for a plane: the threshold sits at 5x the MAD noise (or 2%
 * of the largest magnitude when the backend sent no usable noise estimate).
 */
export function defaultLevels(plane: Pick<PlaneFrame, "data" | "noiseMad">): PlaneLevels {
  let maxAbs = 0;
  for (const v of plane.data) {
    const a = Math.abs(v);
    if (a > maxAbs && Number.isFinite(a)) {
      maxAbs = a;
    }
  }
  const noise = plane.noiseMad;
  const threshold =
    noise !== null && Number.isFinite(noise) && noise > 0
      ? DEFAULT_NOISE_MULTIPLE * noise
      : 0.02 * maxAbs;
  return { threshold: Math.min(threshold, maxAbs), maxAbs };
}

/**
 * nmrDraw contour levels. Level k (0-based) of each sign sits at
 * `fhi * mult^k`: `fhi` is the lowest contour height, `mult` the ratio
 * between successive levels, `plev`/`nlev` how many positive/negative levels
 * are drawn (0 hides that sign).
 */
export interface ContourLevels {
  fhi: number;
  mult: number;
  plev: number;
  nlev: number;
}

/** nmrDraw's default ratio between successive contour levels. */
export const DEFAULT_CONTOUR_MULT = 1.4;
/** Upper bound on levels per sign that {@link defaultContourLevels} picks. */
export const MAX_DEFAULT_LEVELS = 24;

/**
 * Continuous level coordinate of a value: `ln(|v| / fhi) / ln(mult)`. Level k's
 * iso-line is where this equals k. The GLSL contour shader evaluates exactly
 * this expression per pixel.
 */
export function contourLevelCoordinate(value: number, levels: Pick<ContourLevels, "fhi" | "mult">): number {
  return Math.log(Math.abs(value) / levels.fhi) / Math.log(levels.mult);
}

/**
 * `L(v) = floor(ln(|v| / fhi) / ln(mult))` (SYSTEM_ARCHITECTURE.md §4): the
 * highest level at or below |v|, signed by v (`+k` / `-k` count from 1 so that
 * 0 means "below the lowest level or beyond the drawn levels").
 */
export function contourLevelIndex(value: number, levels: ContourLevels): number {
  if (!validContourLevels(levels) || !Number.isFinite(value)) {
    return 0;
  }
  // Relative tolerance so values printed from levelHeights() land on their own level.
  const k = Math.floor(contourLevelCoordinate(value, levels) + 1e-9);
  const count = value >= 0 ? levels.plev : levels.nlev;
  if (k < 0 || k >= count) {
    return 0;
  }
  return value >= 0 ? k + 1 : -(k + 1);
}

/** Heights of the drawn levels, ascending in magnitude. Negative heights are negative. */
export function contourLevelHeights(levels: ContourLevels): { positive: number[]; negative: number[] } {
  if (!validContourLevels(levels)) {
    return { positive: [], negative: [] };
  }
  const heights = (n: number, sign: number) =>
    Array.from({ length: Math.max(0, Math.floor(n)) }, (_, k) => sign * levels.fhi * levels.mult ** k);
  return { positive: heights(levels.plev, 1), negative: heights(levels.nlev, -1) };
}

export function validContourLevels(levels: ContourLevels): boolean {
  return (
    levels.fhi > 0 &&
    Number.isFinite(levels.fhi) &&
    levels.mult > 1 &&
    Number.isFinite(levels.mult) &&
    levels.plev >= 0 &&
    levels.nlev >= 0
  );
}

/** Levels from `fhi` needed to reach `maxAbs`, inclusive of the level at or below it. */
export function levelsToReach(fhi: number, mult: number, maxAbs: number): number {
  if (!(maxAbs >= fhi) || !(fhi > 0) || !(mult > 1)) {
    return 0;
  }
  return Math.floor(Math.log(maxAbs / fhi) / Math.log(mult) + 1e-9) + 1;
}

/**
 * Starting contour levels for a plane: the lowest level at the
 * {@link defaultLevels} threshold, and enough levels of each sign to reach the
 * plane's largest magnitude (at most {@link MAX_DEFAULT_LEVELS}).
 */
export function defaultContourLevels(
  plane: Pick<PlaneFrame, "data" | "noiseMad">,
  mult = DEFAULT_CONTOUR_MULT,
): ContourLevels {
  const { threshold, maxAbs } = defaultLevels(plane);
  let maxPos = 0;
  let maxNeg = 0;
  for (const v of plane.data) {
    if (v > maxPos && Number.isFinite(v)) {
      maxPos = v;
    } else if (-v > maxNeg && Number.isFinite(v)) {
      maxNeg = -v;
    }
  }
  const fhi = threshold > 0 ? threshold : maxAbs > 0 ? maxAbs : 1;
  return {
    fhi,
    mult,
    plev: Math.min(MAX_DEFAULT_LEVELS, levelsToReach(fhi, mult, maxPos)),
    nlev: Math.min(MAX_DEFAULT_LEVELS, levelsToReach(fhi, mult, maxNeg)),
  };
}

/** nmrDraw `+`/`-`: moves the lowest level up (steps > 0) or down by whole levels. */
export function stepContourLevels(levels: ContourLevels, steps: number): ContourLevels {
  return { ...levels, fhi: levels.fhi * levels.mult ** steps };
}

/** Most levels of one sign. */
export const MAX_LEVELS = 64;

/**
 * The same range of heights with `count` levels: First and the highest level
 * stay, and `mult` changes. `count` is for the sign with more levels; the other
 * one goes on reaching about as high as before. Without a range (at most one
 * level) `mult` stays and the levels are added on top.
 */
export function respaceContourLevels(levels: ContourLevels, count: number): ContourLevels {
  const n = Math.min(MAX_LEVELS, Math.max(2, Math.floor(count)));
  const most = Math.max(levels.plev, levels.nlev);
  if (most < 2) {
    return { ...levels, plev: levels.plev || !most ? n : 0, nlev: levels.nlev || !most ? n : 0 };
  }
  const ratio = (n - 1) / (most - 1);
  const spread = (levelsOfSign: number) => (levelsOfSign > 0 ? Math.round((levelsOfSign - 1) * ratio) + 1 : 0);
  return { ...levels, mult: levels.mult ** (1 / ratio), plev: spread(levels.plev), nlev: spread(levels.nlev) };
}
