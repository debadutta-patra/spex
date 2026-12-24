// nmrDraw's mouse modes (P1-26). Each mode gives the three mouse buttons a
// role inside the plot and another on its border ("outside"), and nmrDraw
// names them in its title bar. The texts below were read from nmrDraw 12.6's
// title bar on a hidden display (docs/reference/NMRDRAW_BEHAVIOR.md §4),
// with nmrDraw's spacing tidied to single spaces.
//
// Pure functions only: the PlaneController applies them on the hot path.

import type { KeymapMode } from "../../keymap/bindings";
import type { PhaseAxis } from "../../state/nmrdraw";

/**
 * nmrDraw mouse modes: `h` 1D Horizontal, `v` 1D Vertical, `b` 1D Both,
 * `@` 1D Location, `l` 2D Location, `.` 1D Zoom, `z` 2D Zoom, `%` Peak Edit;
 * `e` Exit Mode gives "none".
 */
export type MouseMode =
  | "none"
  | "sliceH"
  | "sliceV"
  | "sliceBoth"
  | "location1D"
  | "location"
  | "zoom1D"
  | "zoom"
  | "peakEdit";

/** What a button does in a mode, inside the plot or on its border. */
export type ButtonRole =
  | "none"
  | "select"
  | "pan"
  | "zoom"
  | "phasePivot"
  | "scale"
  | "offset"
  | "movePoint1"
  | "moveBoth"
  | "movePoint2"
  | "selectPlane1"
  | "selectPlane2"
  | "saveInfo"
  | "corner"
  | "center"
  | "clickZoom"
  | "exit"
  | "statistics"
  | "full"
  | "insertPeak"
  | "modifyPeak"
  | "deletePeak"
  | "zoomMode"
  | "editMode";

/** Left, middle, right. */
export type ButtonRoles = readonly [ButtonRole, ButtonRole, ButtonRole];

export interface ModeSpec {
  /** nmrDraw's title-bar text for the mode. */
  title: string;
  inside: ButtonRoles;
  outside: ButtonRoles;
  /** The mode needs a 1D slice on screen (nmrDraw: 1D Location). */
  needsSlice?: boolean;
}

const SLICE_ROLES = {
  inside: ["select", "pan", "zoom"],
  outside: ["phasePivot", "scale", "offset"],
} as const satisfies Pick<ModeSpec, "inside" | "outside">;

const SLICE_BUTTONS = "Inside: [Select] [Pan] [Zoom] Outside: [Phase Pivot] [Scale] [Offset] Use 'e' to exit.";

export const MOUSE_MODES: Readonly<Record<MouseMode, ModeSpec>> = {
  none: {
    title: "Mouse Wheel Enabled. Use the Right Mouse Button for Pull-Down Menus. Use 'Q' to quit the program.",
    inside: ["none", "pan", "none"],
    outside: ["none", "none", "none"],
  },
  sliceH: { title: `Horizontal 1D. ${SLICE_BUTTONS}`, ...SLICE_ROLES },
  sliceV: { title: `Vertical 1D. ${SLICE_BUTTONS}`, ...SLICE_ROLES },
  sliceBoth: { title: `Horizontal and Vertical 1D. ${SLICE_BUTTONS}`, ...SLICE_ROLES },
  location1D: {
    title:
      "1D Location and Intensity. Inside: [Move Point 1] [Move Both] [Move Point 2] Outside: [Select Plane 1] [None] [Select Plane 2] Use 'e' to exit.",
    inside: ["movePoint1", "moveBoth", "movePoint2"],
    outside: ["selectPlane1", "none", "selectPlane2"],
    needsSlice: true,
  },
  location: {
    title: "Location and Intensity. [Select] [Select] [Save as Info] Use 'e' to exit.",
    inside: ["select", "select", "saveInfo"],
    outside: ["none", "none", "none"],
  },
  zoom1D: {
    title:
      "1D Zoom. Inside: [Corner/Edge] [Center] [Click to Zoom] Outside: [Exit] [Click for Statistics] [Click for Full 1D] Use 'e' to exit.",
    inside: ["corner", "center", "clickZoom"],
    outside: ["exit", "statistics", "full"],
  },
  zoom: {
    title:
      "2D Zoom. Inside: [Corner/Edge] [Center] [Click to Zoom] Outside: [Exit] [Click for Statistics] [Click for Full 2D] Use 'e' to exit.",
    inside: ["corner", "center", "clickZoom"],
    outside: ["exit", "statistics", "full"],
  },
  peakEdit: {
    title:
      "Peak Editing. Inside: [Insert Peak] [Modify Peak] [Delete Peak] Outside: [Exit] [2D Zoom] [Change Edit Mode] Use 'e' to exit.",
    inside: ["insertPeak", "modifyPeak", "deletePeak"],
    outside: ["exit", "zoomMode", "editMode"],
  },
};

/** The Modern keymap keeps the older bindings: left-drag zooms to a box at once, the wheel zooms. */
export const MODERN_HINT: Partial<Record<MouseMode, string>> = {
  none: "No mouse function. Wheel: zoom. Middle-drag: pan.",
  zoom: "2D Zoom: drag a box. Wheel: zoom. Middle-drag or Shift+drag: pan.",
};

/** The status line text for a mode. */
export function modeTitle(mode: MouseMode, keymap: KeymapMode): string {
  return (keymap === "modern" ? MODERN_HINT[mode] : undefined) ?? MOUSE_MODES[mode].title;
}

/** The mode a keymap starts in: none in Classic (left-drag does nothing, as in nmrDraw), 2D Zoom in Modern. */
export function defaultMouseMode(keymap: KeymapMode): MouseMode {
  return keymap === "modern" ? "zoom" : "none";
}

/** The slice axes a mouse mode picks (0 = X slice through a row, 1 = Y slice through a column). */
export function sliceAxes(mode: MouseMode): PhaseAxis[] {
  return mode === "sliceH" ? [0] : mode === "sliceV" ? [1] : mode === "sliceBoth" ? [0, 1] : [];
}

/** Where a pointer is: in the plot, on one of its borders (the axis strips), or off the view. */
export type Region = "inside" | "bottom" | "left" | "right" | "top";

/**
 * The region of plot-coordinate point `p` for a plot `width` × `height` with
 * the HUD `margins` around it; null when it is off the HUD altogether.
 */
export function regionOf(
  p: { x: number; y: number },
  width: number,
  height: number,
  margins: { left: number; right: number; top: number; bottom: number },
): Region | null {
  if (p.x < -margins.left || p.x > width + margins.right || p.y < -margins.top || p.y > height + margins.bottom) {
    return null;
  }
  if (p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height) {
    return "inside";
  }
  if (p.y > height) {
    return "bottom";
  }
  if (p.y < 0) {
    return "top";
  }
  return p.x < 0 ? "left" : "right";
}

/** The role of mouse `button` (0 left, 1 middle, 2 right) in `mode` at `region`. */
export function buttonRole(mode: MouseMode, region: Region, button: number): ButtonRole {
  const roles = region === "inside" ? MOUSE_MODES[mode].inside : MOUSE_MODES[mode].outside;
  return button >= 0 && button <= 2 ? roles[button]! : "none";
}

/** The pivot axis a border click sets: below/above the plot an X (row) pivot, beside it a Y (column) one. */
export function pivotAxisOf(region: Region): PhaseAxis | null {
  return region === "bottom" || region === "top" ? 0 : region === "left" || region === "right" ? 1 : null;
}

/** What a wheel step does in the Classic keymap (nmrDraw). */
export type WheelAction = "zoom" | "plane" | "threshold" | "none";

/**
 * Classic (nmrDraw): Ctrl+wheel zooms; the wheel over the plot steps Z planes
 * (3D/4D only; 2D data ignores it); over an axis strip it changes First.
 * Modern: the wheel zooms over the plot.
 */
export function wheelAction(keymap: KeymapMode, region: Region | null, ctrl: boolean, planes: number): WheelAction {
  if (region === null) {
    return "none";
  }
  if (keymap === "modern") {
    return region === "inside" ? "zoom" : "none";
  }
  if (ctrl) {
    return region === "inside" ? "zoom" : "none";
  }
  if (region === "inside") {
    return planes > 1 ? "plane" : "none";
  }
  return "threshold";
}

/** Wheel delta per step: one notch of a mouse wheel (trackpads add up smaller deltas). */
export const WHEEL_STEP = 100;

/** Pixel deltas at least this big come from a wheel notch (Chrome 100–120, Firefox ≈ 50), not a trackpad. */
const NOTCH_MIN = 40;

/**
 * Turns a wheel event into whole steps, as nmrDraw counts them: one per
 * notch (wheel up is positive). A notch's delta varies by browser and
 * platform, so a large delta is rounded to notches of 120 px with at least
 * one step; small trackpad deltas add up in `carry` to a step every
 * `WHEEL_STEP` px. `deltaMode` lines and pages count one step per event.
 */
export function wheelSteps(carry: number, deltaY: number, deltaMode: number): { steps: number; carry: number } {
  if (deltaY === 0) {
    return { steps: 0, carry };
  }
  const sign = deltaY < 0 ? 1 : -1;
  if (deltaMode !== 0) {
    return { steps: sign, carry: 0 };
  }
  if (Math.abs(deltaY) >= NOTCH_MIN) {
    return { steps: sign * Math.max(1, Math.round(Math.abs(deltaY) / 120)), carry: 0 };
  }
  const total = carry - deltaY;
  const steps = Math.trunc(total / WHEEL_STEP);
  return { steps, carry: total - steps * WHEEL_STEP };
}

/**
 * nmrDraw's wheel over an axis: up multiplies First by Factor, down divides
 * it; Plus, Minus and Factor are unchanged.
 */
export function thresholdStep<T extends { fhi: number; mult: number }>(levels: T, steps: number): T {
  return { ...levels, fhi: levels.fhi * levels.mult ** steps };
}

/** Estimate Noise (`T`): First = 6 × the noise estimate, nothing else changes. */
export const NOISE_FIRST_MULTIPLE = 6;

export function estimateNoiseLevels<T extends { fhi: number }>(levels: T, noise: number): T | null {
  return noise > 0 && Number.isFinite(noise) ? { ...levels, fhi: NOISE_FIRST_MULTIPLE * noise } : null;
}

/** A zoom box in plot coordinates. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Which part of a box a press grabs: a corner, an edge, or nothing (a new box). */
export type BoxGrip = { x: "x0" | "x1" | null; y: "y0" | "y1" | null } | null;

/** The corner or edge of `box` within `tol` px of `p` (2D Zoom's left button). */
export function boxGrip(box: Box | null, p: { x: number; y: number }, tol = 8): BoxGrip {
  if (!box) {
    return null;
  }
  const [xl, xh] = box.x0 <= box.x1 ? (["x0", "x1"] as const) : (["x1", "x0"] as const);
  const [yl, yh] = box.y0 <= box.y1 ? (["y0", "y1"] as const) : (["y1", "y0"] as const);
  const inX = p.x >= box[xl] - tol && p.x <= box[xh] + tol;
  const inY = p.y >= box[yl] - tol && p.y <= box[yh] + tol;
  if (!inX || !inY) {
    return null;
  }
  const x = Math.abs(p.x - box[xl]) <= tol ? xl : Math.abs(p.x - box[xh]) <= tol ? xh : null;
  const y = Math.abs(p.y - box[yl]) <= tol ? yl : Math.abs(p.y - box[yh]) <= tol ? yh : null;
  return x || y ? { x, y } : null;
}

/** Summary statistics of `values` (2D/1D Zoom's "Click for Statistics"). */
export function statistics(values: Iterable<number>): { n: number; min: number; max: number; mean: number; rms: number } {
  let n = 0;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let sum2 = 0;
  for (const v of values) {
    if (!Number.isFinite(v)) {
      continue;
    }
    n++;
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
    sum2 += v * v;
  }
  return n ? { n, min, max, mean: sum / n, rms: Math.sqrt(sum2 / n) } : { n: 0, min: 0, max: 0, mean: 0, rms: 0 };
}

/** The mode's name alone: a title up to its first full stop or colon. */
export function modeName(title: string): string {
  return title.split(/[.:]/, 1)[0]!;
}
