// Linear and log10 axis scales, auto-domain calculation, and tick generation
// for the shared WebGL2 XYPlot engine (P3-01).

import { niceTickStep, tickDecimals } from "../axis";

export type XyScaleMode = "linear" | "log";

export interface XyDomain {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface XyTick {
  value: number;
  /** Position in `[0, 1]` along the axis (0 = min edge, 1 = max edge). */
  norm: number;
  label: string;
}

export interface XySeriesBoundsInput {
  x: Float32Array;
  y: Float32Array;
  yError?: Float32Array | undefined;
  visible?: boolean | undefined;
}

/** Maps a data value onto `[0, 1]` for `[min, max]`, or `NaN` if invalid for the scale. */
export function dataToNorm(value: number, min: number, max: number, mode: XyScaleMode): number {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) {
    return Number.NaN;
  }
  if (mode === "log") {
    if (value <= 0 || min <= 0 || max <= 0) {
      return Number.NaN;
    }
    const lo = Math.log10(min);
    const hi = Math.log10(max);
    if (hi === lo) {
      return 0.5;
    }
    return (Math.log10(value) - lo) / (hi - lo);
  }
  if (max === min) {
    return 0.5;
  }
  return (value - min) / (max - min);
}

/** Inverse of {@link dataToNorm}: maps `[0, 1]` back to data coordinates. */
export function normToData(norm: number, min: number, max: number, mode: XyScaleMode): number {
  if (!Number.isFinite(norm) || !Number.isFinite(min) || !Number.isFinite(max)) {
    return Number.NaN;
  }
  if (mode === "log") {
    if (min <= 0 || max <= 0) {
      return Number.NaN;
    }
    const lo = Math.log10(min);
    const hi = Math.log10(max);
    return 10 ** (lo + norm * (hi - lo));
  }
  return min + norm * (max - min);
}

function padRange(lo: number, hi: number, mode: XyScaleMode, padFraction: number): [number, number] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return mode === "log" ? [0.1, 10] : [0, 1];
  }
  if (mode === "log") {
    const safeLo = lo > 0 ? lo : 1e-6;
    const safeHi = hi > 0 ? hi : safeLo * 10;
    const logLo = Math.log10(safeLo);
    const logHi = Math.log10(safeHi);
    const span = Math.max(logHi - logLo, 0.5);
    const pad = span * padFraction;
    return [10 ** (logLo - pad), 10 ** (logHi + pad)];
  }
  if (lo === hi) {
    const delta = Math.abs(lo) > 0 ? Math.abs(lo) * 0.1 : 1;
    return [lo - delta, hi + delta];
  }
  const pad = (hi - lo) * padFraction;
  return [lo - pad, hi + pad];
}

/**
 * Computes a padded data domain covering all visible series and their error
 * bars, skipping non-finite values and (in log mode) non-positive values.
 */
export function autoDomain(
  series: readonly XySeriesBoundsInput[],
  xMode: XyScaleMode,
  yMode: XyScaleMode,
  padFraction = 0.07,
): XyDomain {
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;

  for (const s of series) {
    if (s.visible === false) {
      continue;
    }
    const n = Math.min(s.x.length, s.y.length);
    for (let i = 0; i < n; i++) {
      const xv = s.x[i]!;
      const yv = s.y[i]!;
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) {
        continue;
      }
      if (xMode === "log" && xv <= 0) {
        continue;
      }
      if (yMode === "log" && yv <= 0) {
        continue;
      }
      if (xv < xMin) xMin = xv;
      if (xv > xMax) xMax = xv;

      const err = s.yError && i < s.yError.length ? s.yError[i]! : 0;
      const e = Number.isFinite(err) && err > 0 ? err : 0;
      const yLo = yv - e;
      const yHi = yv + e;
      if (yMode === "log") {
        const clampedLo = yLo > 0 ? yLo : yv;
        if (clampedLo < yMin) yMin = clampedLo;
      } else {
        if (yLo < yMin) yMin = yLo;
      }
      if (yHi > yMax) yMax = yHi;
    }
  }

  const [pxMin, pxMax] = padRange(xMin, xMax, xMode, padFraction);
  const [pyMin, pyMax] = padRange(yMin, yMax, yMode, padFraction);
  return { xMin: pxMin, xMax: pxMax, yMin: pyMin, yMax: pyMax };
}

/** Formats a tick label cleanly for linear or log axes. */
export function formatXyTick(value: number, step: number): string {
  if (!Number.isFinite(value)) {
    return "";
  }
  const abs = Math.abs(value);
  if (abs === 0) {
    return "0";
  }
  if (abs >= 1e5 || abs < 1e-3) {
    return value.toExponential(1);
  }
  const decimals = Math.min(6, tickDecimals(step));
  return Number(value.toFixed(decimals)).toString();
}

/** Generates round axis ticks in linear or base-10 log space. */
export function xyTicks(min: number, max: number, mode: XyScaleMode, approxCount = 6): XyTick[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return [];
  }
  if (mode === "log") {
    if (min <= 0 || max <= 0) {
      return [];
    }
    const logLo = Math.log10(min);
    const logHi = Math.log10(max);
    const decades = logHi - logLo;
    const minExp = Math.floor(logLo);
    const maxExp = Math.ceil(logHi);
    const mults = decades <= 2.5 ? [1, 2, 5] : [1];
    const ticks: XyTick[] = [];
    for (let e = minExp; e <= maxExp; e++) {
      const base = 10 ** e;
      for (const m of mults) {
        const value = Number((m * base).toPrecision(10));
        if (value < min * (1 - 1e-9) || value > max * (1 + 1e-9)) {
          continue;
        }
        const norm = dataToNorm(value, min, max, "log");
        if (norm >= -1e-6 && norm <= 1 + 1e-6) {
          const label = e >= -2 && e <= 4 ? String(value) : value.toExponential(0);
          ticks.push({ value, norm: Math.max(0, Math.min(1, norm)), label });
        }
      }
    }
    return ticks;
  }

  const step = niceTickStep(max - min, approxCount);
  if (!(step > 0)) {
    return [];
  }
  const ticks: XyTick[] = [];
  const kStart = Math.ceil((min - step * 1e-9) / step);
  const kEnd = Math.floor((max + step * 1e-9) / step);
  for (let k = kStart; k <= kEnd; k++) {
    const value = Number((k * step).toPrecision(12));
    const norm = dataToNorm(value, min, max, "linear");
    if (norm >= -1e-6 && norm <= 1 + 1e-6) {
      ticks.push({
        value: Math.abs(value) < step * 1e-12 ? 0 : value,
        norm: Math.max(0, Math.min(1, norm)),
        label: formatXyTick(Math.abs(value) < step * 1e-12 ? 0 : value, step),
      });
    }
  }
  return ticks;
}
