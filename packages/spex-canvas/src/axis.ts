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

/** Round tick values (1, 2 or 5 times a power of ten) spanning the axis. */
export function axisTicks(axis: AxisCalibration, approxCount = 6): AxisTick[] {
  const first = pointToPpm(-0.5, axis);
  const last = pointToPpm(axis.size - 0.5, axis);
  const [lo, hi] = first < last ? [first, last] : [last, first];
  const span = hi - lo;
  if (!(span > 0) || !Number.isFinite(span) || approxCount < 1) {
    return [];
  }
  const raw = span / approxCount;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * magnitude >= raw) ?? 10) * magnitude;
  const ticks: AxisTick[] = [];
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) {
    const ppm = Number((k * step).toPrecision(12));
    ticks.push({ ppm, fraction: (ppmToPoint(ppm, axis) + 0.5) / axis.size });
  }
  return ticks;
}
