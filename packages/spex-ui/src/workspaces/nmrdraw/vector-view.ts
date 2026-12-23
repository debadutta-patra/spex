// 1D files in the plane view: a FID or spectrum with only an X axis is one
// trace over the whole plot, as nmrDraw shows it (docs/reference/
// NMRDRAW_BEHAVIOR.md §1a). Pure functions; the PlaneController and the
// SliceOverlay apply them.
//
// The camera has no Y axis to show, so its rows stand for the plot's height:
// VECTOR_ROWS rows from the bottom to the top of the full view. A zoom box,
// a pan, the zoom history and the settled view of the store then work on the
// trace's intensities as they do on a plane's Y.

import type { AxisCalibration, ViewRect } from "@spex/canvas";
import type { SpectrumMetadata } from "@spex/protocol";

import type { KeymapMode } from "../../keymap/bindings";
import type { MenuCommand } from "../../shell/menu-table";
import { defaultMouseMode, type MouseMode } from "./mouse-modes";

/** Camera rows over the plot's height; a zoom can go down to two of them. */
export const VECTOR_ROWS = 1000;

/** nmrDraw draws a 1D file's zero line at 15 % of the plot's height … */
export const VECTOR_BASELINE = 0.15;

/** … and the largest |value| of its real part over 65 % of it. */
export const VECTOR_AMPLITUDE = 0.65;

/** The camera's Y axis for a 1D file: rows, without a chemical shift. It is never shown. */
export const VECTOR_ROW_AXIS: AxisCalibration = { size: VECTOR_ROWS, swHz: VECTOR_ROWS, origHz: 0, obsMhz: 1 };

/** Whether `meta` is a 1D file. */
export function isVector(meta: Pick<SpectrumMetadata, "dims"> | null | undefined): boolean {
  return meta?.dims === 1;
}

/**
 * The values at the bottom and top of the plot. `span` is the value extent of
 * the full view at gain 1; `gain` and `offset` are the 1D modes' Scale and
 * Offset (a fraction of the full height).
 */
export function vectorRange(view: Pick<ViewRect, "y0" | "y1">, span: number, gain = 1, offset = 0): [number, number] {
  const full = span / gain;
  const value = (row: number) => ((row + 0.5) / VECTOR_ROWS - VECTOR_BASELINE - offset) * full;
  return [value(view.y0), value(view.y1)];
}

/** The fraction of the plot's height a value is drawn at, from the bottom. */
export function heightFraction(value: number, [bottom, top]: readonly [number, number]): number {
  return top === bottom ? 0 : (value - bottom) / (top - bottom);
}

/** The mouse mode a file opens in: nmrDraw is in Horizontal 1D as soon as it shows a 1D file. */
export function openingMouseMode(keymap: KeymapMode, vector: boolean): MouseMode {
  return vector && keymap === "classic" ? "sliceH" : defaultMouseMode(keymap);
}

/** Whether the phasing row starts On: nmrDraw starts a 1D FID with Phasing Off, everything else On. */
export function phasingStartsOn(meta: Pick<SpectrumMetadata, "dims" | "axes"> | null | undefined): boolean {
  return !(isVector(meta) && meta?.axes[0]?.domain === "time");
}

export const NEEDS_PLANE = "This file is 1D: it has no plane to draw";
const NEEDS_Y = "This file is 1D: it has no Y axis";
const NEEDS_PLANES = "This file is 1D: it has no Z or A axis";
const NEEDS_PLANE_FOR_PEAKS = "This file is 1D: peaks are picked and shown on 2D planes";
const NEEDS_PLANE_FOR_EXPORT = "This file is 1D: Print/Export draws 2D planes";

/** Commands that act on a plane, and why a 1D file does not have them. */
const PLANE_COMMANDS: Partial<Record<MenuCommand, string>> = {
  drawContours: NEEDS_PLANE,
  drawPixmap: NEEDS_PLANE,
  drawBoth: NEEDS_PLANE,
  dotPlot: NEEDS_PLANE,
  drawAllPlanes: NEEDS_PLANES,
  contourUp: NEEDS_PLANE,
  contourDown: NEEDS_PLANE,
  estimateNoise: NEEDS_PLANE,
  colors2D: NEEDS_PLANE,
  toggleAspectLock: NEEDS_Y,
  edgeProjections: NEEDS_PLANE,
  slice1DVertical: NEEDS_Y,
  slice1DBoth: NEEDS_Y,
  planeXY: NEEDS_Y,
  planeXZ: NEEDS_PLANES,
  planeYZ: NEEDS_PLANES,
  planeNextZ: NEEDS_PLANES,
  planePrevZ: NEEDS_PLANES,
  planeNextA: NEEDS_PLANES,
  planePrevA: NEEDS_PLANES,
  slice1DZ: NEEDS_PLANES,
  slice1DA: NEEDS_PLANES,
  extract2DH: NEEDS_PLANES,
  extract2DV: NEEDS_PLANES,
  extract2DHA: NEEDS_PLANES,
  extract2DVA: NEEDS_PLANES,
  extract2DZA: NEEDS_PLANES,
  peakDetection: NEEDS_PLANE_FOR_PEAKS,
  peakEdit: NEEDS_PLANE_FOR_PEAKS,
  peakPick: NEEDS_PLANE_FOR_PEAKS,
  peakMarks: NEEDS_PLANE_FOR_PEAKS,
  drawLabels: NEEDS_PLANE_FOR_PEAKS,
  eraseLabels: NEEDS_PLANE_FOR_PEAKS,
  hardCopyPlot: NEEDS_PLANE_FOR_EXPORT,
};

/** Why `command` cannot run on the open file, or null: a 1D file has no plane. */
export function vectorCommandLimit(command: MenuCommand, meta: Pick<SpectrumMetadata, "dims"> | null | undefined): string | null {
  return isVector(meta) ? (PLANE_COMMANDS[command] ?? null) : null;
}
