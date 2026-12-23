// Axis units (P1-14): what the ticks, the cursor readout and the X/Y fields
// are shown in. A time-domain axis (`AxisMetadata.domain`) reads in points,
// as nmrDraw shows a FID; a frequency axis in ppm. Draw ▸ Units overrides
// the unit per physical axis until another spectrum is opened.

import { type AxisUnit, hasCalibration } from "@spex/canvas";
import type { AxisMetadata, SpectrumMetadata } from "@spex/protocol";

import type { DrawMode, PlaneSelection, SpexData } from "./store";

/** Per physical axis (0 = X): the chosen unit, or null for the default. */
export type AxisUnitOverrides = readonly (AxisUnit | null)[];

function calibrated(axis: AxisMetadata | undefined, unit: AxisUnit): boolean {
  return hasCalibration(axis ?? null, unit);
}

/** The unit an axis opens in: points in the time domain, ppm (or Hz, or points, as calibration allows) otherwise. */
export function defaultAxisUnit(axis: AxisMetadata | undefined): AxisUnit {
  if (!axis || axis.domain === "time") {
    return "pts";
  }
  return calibrated(axis, "ppm") ? "ppm" : calibrated(axis, "hz") ? "hz" : "pts";
}

/** The unit `axis` is shown in: the override when the axis can show it, the default otherwise. */
export function resolveAxisUnit(axis: AxisMetadata | undefined, override: AxisUnit | null | undefined): AxisUnit {
  return override && calibrated(axis, override) ? override : defaultAxisUnit(axis);
}

/** Units of the shown plane's X and Y. */
export function planeUnits(
  meta: SpectrumMetadata | null,
  plane: PlaneSelection,
  overrides: AxisUnitOverrides,
): [AxisUnit, AxisUnit] {
  return [
    resolveAxisUnit(meta?.axes[plane.xAxis], overrides[plane.xAxis]),
    resolveAxisUnit(meta?.axes[plane.yAxis], overrides[plane.yAxis]),
  ];
}

/** Units an axis can be switched to. */
export function availableUnits(axis: AxisMetadata | undefined): AxisUnit[] {
  return (["pts", "hz", "ppm"] as const).filter((u) => calibrated(axis, u));
}

/** Whether either axis of the plane holds time-domain data (a FID or a partly processed file). */
export function isTimeDomainPlane(meta: SpectrumMetadata | null | undefined, plane: Pick<PlaneSelection, "xAxis" | "yAxis">): boolean {
  return !!meta && (meta.axes[plane.xAxis]?.domain === "time" || meta.axes[plane.yAxis]?.domain === "time");
}

/**
 * How nmrDraw opens a plane: a FID as a Dot Plot, a half-processed one (one
 * axis transformed, the other not) as a PixMap, a spectrum as contours.
 */
export function openingDrawMode(meta: SpectrumMetadata | null | undefined, plane: Pick<PlaneSelection, "xAxis" | "yAxis">): DrawMode {
  const time = [plane.xAxis, plane.yAxis].flatMap((i) => (meta?.axes[i] ? [meta.axes[i].domain === "time"] : []));
  return !time.includes(true) ? "contour" : time.includes(false) ? "pixmap" : "dot";
}

/** PixMap settings of a FID: |v| in grey, down to far below First (`PIXMAP_FID_FLOOR`). */
export const TIME_DOMAIN_PIXMAP = { lut: "grayscale", log: true, abs: true } as const;
/** What any other plane after a FID goes back to: the contours' colours. */
export const FREQUENCY_DOMAIN_PIXMAP = { lut: "hsv", log: true, abs: false } as const;

/** Draw ▸ Units: sets (or, with null, resets) the unit of physical axis `axis`. */
export function axisUnitSet(state: SpexData, axis: number, unit: AxisUnit | null): Partial<SpexData> {
  if (!Number.isInteger(axis) || axis < 0 || axis > 3) {
    return {};
  }
  const next = [...state.axisUnits];
  while (next.length <= axis) {
    next.push(null);
  }
  next[axis] = unit;
  return { axisUnits: next };
}

/**
 * Display defaults when `meta` replaces the active spectrum. Going from one
 * kind of data to another takes the kind's draw mode (`openingDrawMode`) and
 * PixMap colours: |v| in grey on a log scale for a FID. Between two of a kind
 * the user's choice stays. Units return to each axis's default.
 */
export function domainDefaults(state: SpexData, meta: SpectrumMetadata, plane: PlaneSelection): Partial<SpexData> {
  const prev = state.activeId ? state.spectra[state.activeId] : undefined;
  const mode = openingDrawMode(meta, plane);
  const out: Partial<SpexData> = { axisUnits: [] };
  if (mode !== openingDrawMode(prev, state.plane)) {
    out.drawMode = mode;
    out.pixmap = { ...state.pixmap, ...(mode === "dot" ? TIME_DOMAIN_PIXMAP : FREQUENCY_DOMAIN_PIXMAP) };
  }
  return out;
}

/** The unit after `unit` among those `axis` can show (pts → Hz → ppm → pts). */
export function nextAxisUnit(axis: AxisMetadata | undefined, unit: AxisUnit): AxisUnit {
  const order: AxisUnit[] = ["pts", "hz", "ppm"];
  const ok = availableUnits(axis);
  for (let i = 1; i <= order.length; i++) {
    const next = order[(order.indexOf(unit) + i) % order.length]!;
    if (ok.includes(next)) {
      return next;
    }
  }
  return unit;
}

/** Draw ▸ Units: moves the shown X and Y each to their next unit. */
export function axisUnitsCycled(state: SpexData): Partial<SpexData> {
  const meta = state.activeId ? (state.spectra[state.activeId] ?? null) : null;
  if (!meta) {
    return {};
  }
  const [ux, uy] = planeUnits(meta, state.plane, state.axisUnits);
  const withX = { ...state, ...axisUnitSet(state, state.plane.xAxis, nextAxisUnit(meta.axes[state.plane.xAxis], ux)) };
  return axisUnitSet(withX, state.plane.yAxis, nextAxisUnit(meta.axes[state.plane.yAxis], uy));
}
