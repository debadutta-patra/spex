// OverlayWorkspace data model, palette presets, and JSON session serialization (P2-02).
// Sessions store paths and view settings only (never spectral float arrays).

import {
  type ContourLevels,
  type HsvRamp,
  type PlaneDrawMode,
  stepContourLevels,
  type ThemeName,
} from "@spex/canvas";

import { type ContourSigns, drawnLevels } from "../../state/contour";

export type OverlayZoomMode = "linked" | "independent";

export interface OverlayLayerConfig {
  id: string;
  path: string;
  /** Positive contour hex colour (drives HSV ramp). */
  color: string;
  /** Negative contour hex colour. */
  negColor: string;
  levels: ContourLevels | null;
  /** Which contours of the layer are drawn. */
  signs: ContourSigns;
  thresholdMultiplier: number;
  opacity: number;
  visible: boolean;
  drawMode: PlaneDrawMode;
  z: number;
  a: number;
}

export interface OverlaySessionJson {
  version: 1;
  zoomMode: OverlayZoomMode;
  linkCrosshair: boolean;
  layers: Array<{
    path: string;
    color: string;
    negColor: string;
    thresholdMultiplier: number;
    opacity: number;
    visible: boolean;
    drawMode: PlaneDrawMode;
    z: number;
    a: number;
    levels?: ContourLevels | null;
    signs?: ContourSigns;
  }>;
}

/** Distinct default colours for successive overlay layers (cyan, emerald, amber, magenta, sky, coral). */
export const OVERLAY_PALETTE: readonly { pos: string; neg: string }[] = [
  { pos: "#38bdf8", neg: "#f87171" },
  { pos: "#4ade80", neg: "#fb923c" },
  { pos: "#fbbf24", neg: "#c084fc" },
  { pos: "#f472b6", neg: "#60a5fa" },
  { pos: "#a78bfa", neg: "#34d399" },
  { pos: "#fb7185", neg: "#facc15" },
];

/** The same colours on a light page, where the palette's own are too pale. */
const ON_LIGHT: Readonly<Record<string, string>> = {
  "#38bdf8": "#0369a1",
  "#f87171": "#b91c1c",
  "#4ade80": "#15803d",
  "#fb923c": "#c2410c",
  "#fbbf24": "#a16207",
  "#c084fc": "#7e22ce",
  "#f472b6": "#be185d",
  "#60a5fa": "#1d4ed8",
  "#a78bfa": "#6d28d9",
  "#34d399": "#047857",
  "#fb7185": "#be123c",
  "#facc15": "#854d0e",
};

/** A layer's colour as drawn: the palette's follow the theme, any other is the user's choice. */
export function shownColor(hex: string, theme: ThemeName): string {
  return theme === "light" ? (ON_LIGHT[hex.toLowerCase()] ?? hex) : hex;
}

export function defaultPaletteForIndex(index: number): { pos: string; neg: string } {
  return OVERLAY_PALETTE[index % OVERLAY_PALETTE.length]!;
}

/** Converts `#rrggbb` hex colour to a clean constant-hue HSV ramp for `Contour2DShader`. */
export function hexToHsvRamp(hex: string): HsvRamp {
  const clean = hex.replace(/^#/, "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return { hueStart: 200 / 360, hueEnd: 215 / 360, saturation: 0.85, value: 0.95 };
  }
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) {
      h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      h = ((b - r) / d + 2) * 60;
    } else {
      h = ((r - g) / d + 4) * 60;
    }
  }
  const s = max > 1e-6 ? d / max : 0;
  return {
    hueStart: h / 360,
    hueEnd: (h + 14) / 360,
    saturation: Math.max(0.2, s),
    value: Math.max(0.35, max),
    saturationEnd: Math.min(1, s + 0.1),
    valueEnd: Math.max(0.55, Math.min(1, max + 0.1)),
  };
}

export function reorderList<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function stepLayerLevels(layer: OverlayLayerConfig, steps: number): OverlayLayerConfig {
  if (!layer.levels) {
    return layer;
  }
  return { ...layer, levels: stepContourLevels(layer.levels, steps) };
}

/** The levels of a layer as drawn, before its multiplier: null while it has none. */
export function layerLevels(layer: Pick<OverlayLayerConfig, "levels" | "signs">): ContourLevels | null {
  return layer.levels && drawnLevels(layer.levels, layer.signs);
}

/** `levels` with First multiplied by a layer's multiplier. */
export function scaledLevels(levels: ContourLevels, multiplier: number): ContourLevels {
  return { ...levels, fhi: levels.fhi * multiplier };
}

export function serializeOverlaySession(
  layers: readonly OverlayLayerConfig[],
  zoomMode: OverlayZoomMode,
  linkCrosshair: boolean,
): string {
  const doc: OverlaySessionJson = {
    version: 1,
    zoomMode,
    linkCrosshair,
    layers: layers.map((l) => ({
      path: l.path,
      color: l.color,
      negColor: l.negColor,
      thresholdMultiplier: l.thresholdMultiplier,
      opacity: l.opacity,
      visible: l.visible,
      drawMode: l.drawMode,
      z: l.z,
      a: l.a,
      levels: l.levels,
      signs: l.signs,
    })),
  };
  return JSON.stringify(doc, null, 2);
}

export function parseOverlaySession(text: string): OverlaySessionJson {
  const raw = JSON.parse(text) as Partial<OverlaySessionJson>;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.layers)) {
    throw new Error("Invalid overlay session JSON (expected version 1 with layers[])");
  }
  return {
    version: 1,
    zoomMode: raw.zoomMode === "independent" ? "independent" : "linked",
    linkCrosshair: raw.linkCrosshair !== false,
    layers: raw.layers.map((l, i) => {
      const pal = defaultPaletteForIndex(i);
      return {
        path: String(l.path ?? ""),
        color: typeof l.color === "string" ? l.color : pal.pos,
        negColor: typeof l.negColor === "string" ? l.negColor : pal.neg,
        thresholdMultiplier: typeof l.thresholdMultiplier === "number" && l.thresholdMultiplier > 0 ? l.thresholdMultiplier : 1,
        opacity: typeof l.opacity === "number" ? Math.min(1, Math.max(0.05, l.opacity)) : 1,
        visible: l.visible !== false,
        drawMode: l.drawMode === "pixmap" || l.drawMode === "both" ? l.drawMode : "contour",
        z: typeof l.z === "number" ? Math.max(0, Math.trunc(l.z)) : 0,
        a: typeof l.a === "number" ? Math.max(0, Math.trunc(l.a)) : 0,
        levels: l.levels ?? null,
        signs: { positive: l.signs?.positive !== false, negative: l.signs?.negative !== false },
      };
    }),
  };
}
