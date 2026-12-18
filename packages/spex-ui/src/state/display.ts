// The `display` store slice (P1-26): nmrDraw's 2D Settings (`t`, "2D
// Drawing") and 1D Settings (`s`, "1D Drawing") windows, with the defaults
// nmrDraw 12.6 showed (docs/reference/NMRDRAW_BEHAVIOR.md §5). Cold state:
// the windows write here on change, and the engine follows through
// `store.subscribe`.

import type { SpexData } from "./store";

/** nmrDraw's Freeze Zoom / Freeze Levels menus. */
export type FreezeMode = "never" | "sometimes" | "always";

export interface Settings2D {
  /** Re-read the file when it changes on disk. */
  autoRead: boolean;
  autoClear: boolean;
  autoDraw: boolean;
  gridLines: boolean;
  transpose: boolean;
  /** Re-pick First from the noise (Estimate Noise) for every plane read. */
  autoScale: boolean;
  /** Whether a read keeps the zoom: never, for the same data (sometimes), always. */
  freezeZoom: FreezeMode;
  /** Whether a read keeps the contour levels: never, for the same data (sometimes), always. */
  freezeLevels: FreezeMode;
}

/** nmrDraw's twelve 1D colours (1D Settings), in its order. */
export const COLORS_1D = [
  "cursorBar",
  "active1D",
  "zeroLine",
  "xAxis1D",
  "gridLine",
  "yAxis1D",
  "axisLabel",
  "zAxis1D",
  "erase",
  "aAxis1D",
  "peakLabel1D",
  "peakLabel2D",
] as const;
export type Color1D = (typeof COLORS_1D)[number];

export const COLOR_1D_LABEL: Record<Color1D, string> = {
  cursorBar: "Cursor Bar",
  active1D: "Active 1D",
  zeroLine: "Zero Line",
  xAxis1D: "X-Axis 1D",
  gridLine: "Grid Line",
  yAxis1D: "Y-Axis 1D",
  axisLabel: "Axis Label",
  zAxis1D: "Z-Axis 1D",
  erase: "Erase",
  aAxis1D: "A-Axis 1D",
  peakLabel1D: "Peak Label 1D",
  peakLabel2D: "Peak Label 2D",
};

/** The X11 colour names nmrDraw's menus offer, with their RGB. */
export const X11_COLORS: Readonly<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  orange: "#ffa500",
  yellow: "#ffff00",
  green: "#00ff00",
  cyan: "#00ffff",
  blue: "#0000ff",
  magenta: "#ff00ff",
  violet: "#ee82ee",
  pink: "#ffc0cb",
  gold: "#ffd700",
  dimGrey: "#696969",
  grey: "#bebebe",
};

export interface Settings1D {
  vertical1D: boolean;
  relativeScaling: boolean;
  cursorBars: boolean;
  zeroLine: boolean;
  phasePivotBar: boolean;
  compression: boolean;
  /** X11 colour names (keys of {@link X11_COLORS}). */
  colors: Record<Color1D, string>;
}

export interface DisplaySettings {
  settings2D: Settings2D;
  settings1D: Settings1D;
}

export const DEFAULT_SETTINGS_2D: Settings2D = {
  autoRead: true,
  autoClear: true,
  autoDraw: true,
  gridLines: false,
  transpose: false,
  autoScale: false,
  freezeZoom: "sometimes",
  freezeLevels: "sometimes",
};

export const DEFAULT_COLORS_1D: Record<Color1D, string> = {
  cursorBar: "magenta",
  active1D: "yellow",
  zeroLine: "orange",
  xAxis1D: "green",
  gridLine: "dimGrey",
  yAxis1D: "green",
  axisLabel: "yellow",
  zAxis1D: "violet",
  erase: "black",
  aAxis1D: "magenta",
  peakLabel1D: "white",
  peakLabel2D: "white",
};

export const DEFAULT_SETTINGS_1D: Settings1D = {
  vertical1D: true,
  relativeScaling: false,
  cursorBars: true,
  zeroLine: true,
  phasePivotBar: false,
  compression: false,
  colors: { ...DEFAULT_COLORS_1D },
};

export function initialDisplaySettings(): DisplaySettings {
  return {
    settings2D: { ...DEFAULT_SETTINGS_2D },
    settings1D: { ...DEFAULT_SETTINGS_1D, colors: { ...DEFAULT_COLORS_1D } },
  };
}

/** CSS colour of an X11 name (unknown names pass through, so `#rrggbb` works too). */
export function x11Color(name: string): string {
  return X11_COLORS[name] ?? name;
}

/** An X11 name or `#rrggbb` as RGBA in [0, 1]. */
export function colorRgba(name: string, alpha = 1): [number, number, number, number] {
  const hex = x11Color(name);
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) {
    return [1, 1, 1, alpha];
  }
  return [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255, alpha];
}

export function settings2DSet(state: SpexData, patch: Partial<Settings2D>): Partial<SpexData> {
  return { display: { ...state.display, settings2D: { ...state.display.settings2D, ...patch } } };
}

export function settings1DSet(
  state: SpexData,
  patch: Partial<Omit<Settings1D, "colors">> & { colors?: Partial<Record<Color1D, string>> },
): Partial<SpexData> {
  const prev = state.display.settings1D;
  return {
    display: {
      ...state.display,
      settings1D: { ...prev, ...patch, colors: { ...prev.colors, ...(patch.colors ?? {}) } },
    },
  };
}
