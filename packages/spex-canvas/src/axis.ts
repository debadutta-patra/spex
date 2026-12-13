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

export interface AxisTick {
  ppm: number;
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
 * Round ppm ticks over the point range `[p0, p1]` (fractional point
 * coordinates; a whole axis is `[-0.5, size - 0.5]`). `fraction` is measured
 * from `p0`'s edge. Sorted by ascending ppm.
 */
export function axisTicksInRange(
  axis: AxisCalibration,
  p0: number,
  p1: number,
  approxCount = 6,
): AxisTick[] {
  const a = pointToPpm(p0, axis);
  const b = pointToPpm(p1, axis);
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const step = niceTickStep(hi - lo, approxCount);
  if (!(step > 0) || p1 === p0) {
    return [];
  }
  const ticks: AxisTick[] = [];
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) {
    const ppm = Number((k * step).toPrecision(12));
    ticks.push({ ppm, fraction: (ppmToPoint(ppm, axis) - p0) / (p1 - p0) });
  }
  return ticks;
}

/** Round tick values (1, 2 or 5 times a power of ten) spanning the whole axis. */
export function axisTicks(axis: AxisCalibration, approxCount = 6): AxisTick[] {
  return axisTicksInRange(axis, -0.5, axis.size - 0.5, approxCount);
}
