// The colours of everything drawn on a canvas, for a dark and a light page.
// A ContextManager holds the theme and its panes read it as they draw, so a
// change of theme is one `setTheme` and one frame. What the user chose
// (contour ramps, 1D colours, a layer's colour) is not in here.

import { type HsvRamp, NMRDRAW_NEGATIVE_RAMP, NMRDRAW_POSITIVE_RAMP, nmrDrawRamp, type Rgba } from "./color";

export type ThemeName = "dark" | "light";

export interface CanvasTheme {
  name: ThemeName;
  /** Behind a spectrum. */
  background: Rgba;
  /** Behind an XY plot: the page's own background. */
  plotBackground: Rgba;
  /** Tick labels and axis titles. */
  text: string;
  /** Ticks and secondary labels. */
  muted: string;
  /** Labels on the data: peaks, strips, markers. */
  strong: string;
  frame: string;
  gridLine: string;
  crosshair: string;
  pivot: string;
  rubberBandFill: string;
  accent: string;
  accentFill: string;
  /** Behind text that lies over data (legends, readouts). */
  panel: string;
  panelBorder: string;
  /** The line across strips at the cursor. */
  matchLine: string;
  /** The second strip of a pair. */
  paired: string;
  selectedLabel: string;
  peaks: { positiveColor: Rgba; negativeColor: Rgba; selectedColor: Rgba; hoveredColor: Rgba };
  /** The Dot Plot: nmrDraw's blue and grey, in shades that can be read on the background. */
  dots: { positive: Rgba; negative: Rgba };
  /** nmrDraw's contour colours, in shades for this background. */
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
  /** The second strip of a pair: green and orange. */
  pairedPositiveRamp: HsvRamp;
  pairedNegativeRamp: HsvRamp;
  /** The projections along a spectrum's edges. */
  projection: Rgba;
  /** The 1D trial's result. */
  trial: Rgba;
}

export const CANVAS_THEMES: Readonly<Record<ThemeName, CanvasTheme>> = {
  dark: {
    name: "dark",
    background: [0.043, 0.055, 0.078, 1],
    plotBackground: [0.067, 0.082, 0.11, 1],
    text: "#c9d1d9",
    muted: "#8b949e",
    strong: "#f0f6fc",
    frame: "#5b6573",
    gridLine: "rgba(148, 163, 184, 0.14)",
    crosshair: "rgba(230, 237, 243, 0.75)",
    pivot: "#3fb950",
    rubberBandFill: "rgba(230, 237, 243, 0.08)",
    accent: "#58a6ff",
    accentFill: "rgba(88, 166, 255, 0.18)",
    panel: "rgba(17, 21, 28, 0.88)",
    panelBorder: "#30363d",
    matchLine: "#fbbf24",
    paired: "#4ade80",
    selectedLabel: "#52f285",
    peaks: {
      positiveColor: [0.95, 0.84, 0.28, 0.95],
      negativeColor: [0.98, 0.45, 0.55, 0.95],
      selectedColor: [0.32, 0.95, 0.52, 1],
      hoveredColor: [1, 1, 1, 1],
    },
    dots: { positive: [0.29, 0.47, 1, 1], negative: [0.5, 0.52, 0.56, 1] },
    positiveRamp: NMRDRAW_POSITIVE_RAMP,
    negativeRamp: NMRDRAW_NEGATIVE_RAMP,
    pairedPositiveRamp: nmrDrawRamp([33, 85, 95], [40, 85, 95]),
    pairedNegativeRamp: nmrDrawRamp([8, 90, 95], [12, 90, 95]),
    projection: [0.38, 0.72, 0.98, 0.9],
    trial: [1, 0.45, 0.75, 0.95],
  },
  light: {
    name: "light",
    background: [1, 1, 1, 1],
    plotBackground: [1, 1, 1, 1],
    text: "#3d444d",
    muted: "#6e7781",
    strong: "#1f2328",
    frame: "#8c959f",
    gridLine: "rgba(31, 35, 40, 0.1)",
    crosshair: "rgba(31, 35, 40, 0.7)",
    pivot: "#1a7f37",
    rubberBandFill: "rgba(31, 35, 40, 0.08)",
    accent: "#0969da",
    accentFill: "rgba(9, 105, 218, 0.14)",
    panel: "rgba(255, 255, 255, 0.9)",
    panelBorder: "#d0d7de",
    matchLine: "#9a6700",
    paired: "#1a7f37",
    selectedLabel: "#116329",
    peaks: {
      positiveColor: [0.55, 0.33, 0, 0.95],
      negativeColor: [0.72, 0.08, 0.36, 0.95],
      selectedColor: [0.08, 0.55, 0.22, 1],
      hoveredColor: [0, 0, 0, 1],
    },
    dots: { positive: [0, 0.2, 0.95, 1], negative: [0.45, 0.47, 0.5, 1] },
    // nmrDraw's hues, darker: its cyan and yellow disappear on white.
    positiveRamp: nmrDrawRamp([50, 100, 58], [67, 100, 82]),
    negativeRamp: nmrDrawRamp([0, 100, 72], [9, 100, 80]),
    pairedPositiveRamp: nmrDrawRamp([33, 100, 48], [40, 100, 50]),
    pairedNegativeRamp: nmrDrawRamp([6, 100, 75], [10, 100, 65]),
    projection: [0.02, 0.41, 0.73, 0.95],
    trial: [0.75, 0.09, 0.36, 0.95],
  },
};
