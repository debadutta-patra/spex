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
