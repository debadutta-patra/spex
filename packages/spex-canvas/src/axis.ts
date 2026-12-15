// Axis math and screen geometry (NMRPIPE_FORMAT_SPEC.md §3, AGENTS.md invariant 3).
//
// Point index 0 is the highest ppm. The plane is drawn with index 0 at the
// left of X and the bottom of Y, so ppm falls to the right and upwards.

export interface AxisCalibration {
  size: number;
  swHz: number;
  origHz: number;
  obsMhz: number;
}

/** `ppm(i) = (ORIG + SW/N * (N - 1 - i)) / OBS`, for fractional `i` too. */
export function pointToPpm(index: number, axis: AxisCalibration): number {
  const hz = axis.origHz + (axis.swHz / axis.size) * (axis.size - 1 - index);
  return hz / axis.obsMhz;
}

/** Inverse of {@link pointToPpm}. */
export function ppmToPoint(ppm: number, axis: AxisCalibration): number {
  return axis.size - 1 - ((ppm * axis.obsMhz - axis.origHz) * axis.size) / axis.swHz;
}

/**
 * Point indices under a position inside a viewport that shows the whole plane.
 * `(px, py)` are CSS pixels from the viewport's top-left corner. Each point
 * fills one cell, so point centers sit at `(i + 0.5) / size` of the extent.
 */
export function viewportToPoint(
  px: number,
  py: number,
  viewportWidth: number,
  viewportHeight: number,
  planeWidth: number,
  planeHeight: number,
): { x: number; y: number } {
  return {
    x: (px / viewportWidth) * planeWidth - 0.5,
    y: ((viewportHeight - py) / viewportHeight) * planeHeight - 0.5,
  };
}

/**
 * Units an axis can be labelled in. `pts` are 1-based point numbers, as
 * nmrDraw shows them: point index `i` reads `i + 1`, in the same orientation
 * as ppm (index 0 at the left of X and the bottom of Y). `hz` and `ppm`
 * follow invariant 3.
 */
export type AxisUnit = "pts" | "hz" | "ppm";

export const AXIS_UNITS: readonly AxisUnit[] = ["pts", "hz", "ppm"];

/** How a unit is written after a number or in an axis title. */
export function unitText(unit: AxisUnit): string {
  return unit === "hz" ? "Hz" : unit;
}

/** `Hz(i) = ORIG + SW/N * (N - 1 - i)`, for fractional `i` too. */
export function pointToHz(index: number, axis: AxisCalibration): number {
  return axis.origHz + (axis.swHz / axis.size) * (axis.size - 1 - index);
}

/** Inverse of {@link pointToHz}. */
export function hzToPoint(hz: number, axis: AxisCalibration): number {
  return axis.size - 1 - ((hz - axis.origHz) * axis.size) / axis.swHz;
}

/** The value of fractional point index `index` in `unit`. */
export function pointToUnit(index: number, axis: AxisCalibration, unit: AxisUnit): number {
  switch (unit) {
    case "pts":
      return index + 1;
    case "hz":
      return pointToHz(index, axis);
    default:
      return pointToPpm(index, axis);
  }
}

/** Inverse of {@link pointToUnit}. */
export function unitToPoint(value: number, axis: AxisCalibration, unit: AxisUnit): number {
  switch (unit) {
    case "pts":
      return value - 1;
    case "hz":
      return hzToPoint(value, axis);
    default:
      return ppmToPoint(value, axis);
  }
}

/** Whether `axis` can be shown in Hz or ppm (a sweep width and, for ppm, an observe frequency). */
export function hasCalibration(axis: Partial<AxisCalibration> | null | undefined, unit: AxisUnit): boolean {
  if (unit === "pts") {
    return true;
  }
  const ok = (v: number | null | undefined) => typeof v === "number" && Number.isFinite(v);
  const sw = axis?.swHz;
  const base = ok(sw) && (sw as number) !== 0 && ok(axis?.origHz) && ok(axis?.size) && (axis?.size ?? 0) > 0;
  return unit === "hz" ? base : base && ok(axis?.obsMhz) && axis?.obsMhz !== 0;
}

export interface AxisTick {
  /** The tick's value in the axis unit (ppm unless another unit was asked for). */
  value: number;
  /** Position along the axis extent, 0..1, measured from point 0's edge
   * (the left of X, the bottom of Y). */
  fraction: number;
}

/** Round tick spacing (1, 2 or 5 times a power of ten) for about `approxCount` steps over `span`. */
export function niceTickStep(span: number, approxCount: number): number {
  if (!(span > 0) || !Number.isFinite(span) || !(approxCount >= 1)) {
    return 0;
  }
  const raw = span / approxCount;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].find((m) => m * magnitude >= raw) ?? 10) * magnitude;
}

/** Decimal places that print every multiple of `step` exactly. */
export function tickDecimals(step: number): number {
  if (!(step > 0) || !Number.isFinite(step)) {
    return 0;
  }
  return Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
}

/**
 * Round ticks over the point range `[p0, p1]` (fractional point coordinates;
 * a whole axis is `[-0.5, size - 0.5]`), in `unit` (ppm by default). Point
 * ticks are whole numbers. `fraction` is measured from `p0`'s edge. Sorted by
 * ascending value.
 */
export function axisTicksInRange(
  axis: AxisCalibration,
  p0: number,
  p1: number,
  approxCount = 6,
  unit: AxisUnit = "ppm",
): AxisTick[] {
  const a = pointToUnit(p0, axis, unit);
  const b = pointToUnit(p1, axis, unit);
  const [lo, hi] = a < b ? [a, b] : [b, a];
  let step = niceTickStep(hi - lo, approxCount);
  if (unit === "pts" && step > 0) {
    step = Math.max(1, step);
  }
  if (!(step > 0) || p1 === p0) {
    return [];
  }
  const ticks: AxisTick[] = [];
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) {
    const value = Number((k * step).toPrecision(12));
    ticks.push({ value, fraction: (unitToPoint(value, axis, unit) - p0) / (p1 - p0) });
  }
  return ticks;
}

/** Round tick values (1, 2 or 5 times a power of ten) spanning the whole axis. */
export function axisTicks(axis: AxisCalibration, approxCount = 6, unit: AxisUnit = "ppm"): AxisTick[] {
  return axisTicksInRange(axis, -0.5, axis.size - 0.5, approxCount, unit);
}
