// VectorExporter: pure-TS publication vector export (SVG, PDF 1.4, EPS Level 2)
// preserving exact active contour levels, HSV ramps, axis ticks/labels, peaks,
// edge 1D projections, and multi-spectrum overlays (P2-04, decision D2-1).
// A 1D file's plot (`TraceVectorExportScene`) goes through the same writers.

import { type AxisCalibration, type AxisUnit, axisTicksInRange, niceTickStep, unitText } from "../axis";
import type { ViewRect } from "../camera";
import type { HsvRamp, Rgb, Rgba } from "../color";
import { formatTick } from "../hud";
import type { ContourLevels } from "../levels";
import { mapPpmViewToLayer } from "../overlay-compositor";
import type { ExportPeak } from "../peak-layer";
import type { PlaneSource } from "../texture-pool";
import { dataToNorm, type XyDomain, type XyScaleMode, xyTicks } from "../xy/scales";
import type { XyPlotMode } from "../xy/xy-pane";
import { type ContourLevelPolylines, extractContours, type Polyline } from "./marching-squares";
import { type TraceGeometry, traceLines } from "./trace-lines";

export type VectorExportFormat = "svg" | "pdf" | "eps";

export interface VectorExportLayer {
  id: string;
  plane: PlaneSource;
  calibration: [AxisCalibration, AxisCalibration];
  levels: ContourLevels;
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
  opacity?: number;
}

export interface VectorExportMargins {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface VectorExportProjections {
  /** 1D projection along X (`plane.width` samples), drawn above the plot. */
  top?: Float32Array;
  /** 1D projection along Y (`plane.height` samples), drawn to the left of the plot. */
  left?: Float32Array;
  color?: string;
}

export interface VectorExportScene {
  kind?: "plane2d" | undefined;
  widthPt: number;
  heightPt: number;
  margins?: Partial<VectorExportMargins>;
  lineWidth?: number;
  fontSize?: number;
  fontFamily?: string;
  /** Page background hex colour (`"#ffffff"` for publication print, or dark theme). */
  background?: string;
  foreground?: string;
  view: ViewRect;
  calibration: [AxisCalibration, AxisCalibration];
  axisLabels: [string, string];
  axisUnits?: [AxisUnit, AxisUnit];
  layers: readonly VectorExportLayer[];
  peaks?: readonly ExportPeak[];
  includePeaks?: boolean;
  includeLabels?: boolean;
  projections?: VectorExportProjections;
}

/** A line of a 1D plot: a trace, or its zero line (two zeros over the whole width). */
export interface VectorExportTrace extends TraceGeometry {
  id: string;
  color: Rgba;
}

/** The plot of a 1D file: traces over one X axis, without a Y axis. */
export interface TraceVectorExportScene {
  kind: "trace1d";
  widthPt: number;
  heightPt: number;
  margins?: Partial<VectorExportMargins>;
  lineWidth?: number;
  fontSize?: number;
  fontFamily?: string;
  background?: string;
  foreground?: string;
  /** Point range of the X axis at the plot's edges. */
  view: Pick<ViewRect, "x0" | "x1">;
  calibration: AxisCalibration;
  axisLabel: string;
  axisUnit?: AxisUnit;
  /** In drawing order: the last one lies on top. */
  traces: readonly VectorExportTrace[];
}

export interface XyVectorExportSeries {
  id: string;
  label: string;
  x: Float32Array;
  y: Float32Array;
  yError?: Float32Array | undefined;
  mode: XyPlotMode;
  color: string;
  pointRadiusPt?: number | undefined;
  lineWidthPt?: number | undefined;
  selectedMask?: Uint8Array | undefined;
}

export interface XyVectorExportScene {
  kind: "xy";
  widthPt: number;
  heightPt: number;
  margins?: Partial<VectorExportMargins> | undefined;
  lineWidth?: number | undefined;
  fontSize?: number | undefined;
  fontFamily?: string | undefined;
  background?: string | undefined;
  foreground?: string | undefined;
  domain: XyDomain;
  xScale: XyScaleMode;
  yScale: XyScaleMode;
  axisLabels: [string, string];
  title?: string | undefined;
  showLegend?: boolean | undefined;
  series: readonly XyVectorExportSeries[];
}

export type AnyVectorExportScene = VectorExportScene | TraceVectorExportScene | XyVectorExportScene;

function isXyScene(scene: AnyVectorExportScene): scene is XyVectorExportScene {
  return scene.kind === "xy";
}

interface ResolvedPolyline {
  rgb: Rgb;
  opacity: number;
  points: Array<[number, number]>; // Page coordinates (top-down SVG space)
}

interface ResolvedTick {
  pos: number;
  label: string;
}

interface PreparedScene {
  width: number;
  height: number;
  plot: { x: number; y: number; width: number; height: number };
  projTopRect: { x: number; y: number; width: number; height: number } | null;
  projLeftRect: { x: number; y: number; width: number; height: number } | null;
  lineWidth: number;
  fontSize: number;
  fontFamily: string;
  bg: string;
  fg: string;
  xTicks: ResolvedTick[];
  yTicks: ResolvedTick[];
  xTitle: string;
  yTitle: string;
  /** What the polylines are: a plane's contours, or a 1D file's traces. */
  content: "contours" | "traces";
  contourGroups: Array<{ layerId: string; levels: ContourLevelPolylines[]; polylines: ResolvedPolyline[] }>;
  totalPolylines: number;
  topProjLine: Array<[number, number]> | null;
  leftProjLine: Array<[number, number]> | null;
  projColor: string;
  peaks: Array<{ x: number; y: number; negative: boolean; label: string }>;
  includeLabels: boolean;
}

function rgbToHex([r, g, b]: Rgb): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace(/^#/, "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0];
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function escapePsPdf(s: string): string {
  // Keep ASCII printable characters for Helvetica standard Type1 encoding.
  const ascii = s.replace(/[^\x20-\x7e]/g, "?");
  return ascii.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function mapPointToPlot(
  ptX: number,
  ptY: number,
  view: ViewRect,
  plot: { x: number; y: number; width: number; height: number },
): [number, number] {
  const fx = (ptX - view.x0) / (view.x1 - view.x0);
  const fy = (ptY - view.y0) / (view.y1 - view.y0);
  return [plot.x + fx * plot.width, plot.y + (1 - fy) * plot.height];
}

function build1DProjLine(
  samples: Float32Array,
  v0: number,
  v1: number,
  rect: { x: number; y: number; width: number; height: number },
  vertical: boolean,
): Array<[number, number]> {
  const n = samples.length;
  if (n === 0) {
    return [];
  }
  const lo = Math.max(0, Math.floor(Math.min(v0, v1)));
  const hi = Math.min(n - 1, Math.ceil(Math.max(v0, v1)));
  let maxAbs = 0;
  for (let i = lo; i <= hi; i++) {
    const a = Math.abs(samples[i]!);
    if (a > maxAbs && Number.isFinite(a)) {
      maxAbs = a;
    }
  }
  if (maxAbs <= 0) {
    return [];
  }
  const pts: Array<[number, number]> = [];
  for (let i = lo; i <= hi; i++) {
    const f = (i - v0) / (v1 - v0);
    const norm = Math.max(-1, Math.min(1, samples[i]! / maxAbs));
    if (!vertical) {
      const px = rect.x + f * rect.width;
      const py = rect.y + rect.height * (0.85 - 0.8 * Math.max(0, norm));
      pts.push([px, py]);
    } else {
      const py = rect.y + (1 - f) * rect.height;
      const px = rect.x + rect.width * (0.85 - 0.8 * Math.max(0, norm));
      pts.push([px, py]);
    }
  }
  return pts;
}

/** Ticks along the plot's X axis over the points `x0` to `x1`. */
function resolveXTicks(axis: AxisCalibration, { x0, x1 }: Pick<ViewRect, "x0" | "x1">, unit: AxisUnit, plot: { x: number; width: number }): ResolvedTick[] {
  const ticks = axisTicksInRange(axis, x0, x1, 6, unit);
  const step = ticks.length > 1 ? Math.abs(ticks[1]!.value - ticks[0]!.value) : niceTickStep(1, 1);
  return ticks.map((t) => ({ pos: plot.x + t.fraction * plot.width, label: formatTick(t.value, step) }));
}

/** `color` as it looks over `background`: PDF 1.4 and EPS lines are written without transparency. */
function overBackground([r, g, b, a]: Rgba, background: Rgb): Rgb {
  return [r * a + background[0] * (1 - a), g * a + background[1] * (1 - a), b * a + background[2] * (1 - a)];
}

function prepareTraceScene(scene: TraceVectorExportScene): PreparedScene {
  const width = Math.max(100, scene.widthPt);
  const height = Math.max(100, scene.heightPt);
  // No Y axis: the left margin only holds half of the first tick label.
  const margins: VectorExportMargins = { left: 24, right: 24, top: 18, bottom: 46, ...scene.margins };
  const plot = {
    x: margins.left,
    y: margins.top,
    width: Math.max(20, width - margins.left - margins.right),
    height: Math.max(20, height - margins.top - margins.bottom),
  };
  const bg = scene.background ?? "#ffffff";
  const unit = scene.axisUnit ?? "ppm";
  const contourGroups = scene.traces.map((trace) => {
    const rgb = overBackground(trace.color, hexToRgb(bg));
    return { layerId: trace.id, levels: [], polylines: traceLines(trace, plot).map((points) => ({ rgb, opacity: 1, points })) };
  });
  return {
    width,
    height,
    plot,
    projTopRect: null,
    projLeftRect: null,
    lineWidth: scene.lineWidth ?? 0.9,
    fontSize: scene.fontSize ?? 10,
    fontFamily: scene.fontFamily ?? "Helvetica",
    bg,
    fg: scene.foreground ?? "#111827",
    xTicks: resolveXTicks(scene.calibration, scene.view, unit, plot),
    yTicks: [],
    xTitle: `${scene.axisLabel} (${unitText(unit)})`,
    yTitle: "",
    content: "traces",
    contourGroups,
    totalPolylines: contourGroups.reduce((n, g) => n + g.polylines.length, 0),
    topProjLine: null,
    leftProjLine: null,
    projColor: "#2563eb",
    peaks: [],
    includeLabels: false,
  };
}

/** Computes all geometry once so SVG, PDF, and EPS emit bit-consistent vectors. */
export function prepareVectorScene(scene: VectorExportScene | TraceVectorExportScene): PreparedScene {
  if (scene.kind === "trace1d") {
    return prepareTraceScene(scene);
  }
  const width = Math.max(100, scene.widthPt);
  const height = Math.max(100, scene.heightPt);
  const hasTopProj = !!scene.projections?.top && scene.projections.top.length > 0;
  const hasLeftProj = !!scene.projections?.left && scene.projections.left.length > 0;
  const projBand = 42;
  const margins: VectorExportMargins = {
    left: (scene.margins?.left ?? 60) + (hasLeftProj ? projBand : 0),
    right: scene.margins?.right ?? 20,
    top: (scene.margins?.top ?? 18) + (hasTopProj ? projBand : 0),
    bottom: scene.margins?.bottom ?? 46,
  };
  const plot = {
    x: margins.left,
    y: margins.top,
    width: Math.max(20, width - margins.left - margins.right),
    height: Math.max(20, height - margins.top - margins.bottom),
  };
  const projTopRect = hasTopProj ? { x: plot.x, y: margins.top - projBand + 4, width: plot.width, height: projBand - 8 } : null;
  const projLeftRect = hasLeftProj
    ? { x: margins.left - projBand + 4, y: plot.y, width: projBand - 8, height: plot.height }
    : null;

  const units: [AxisUnit, AxisUnit] = scene.axisUnits ?? ["ppm", "ppm"];
  const xTicks = resolveXTicks(scene.calibration[0], scene.view, units[0], plot);

  const yRawTicks = axisTicksInRange(scene.calibration[1], scene.view.y0, scene.view.y1, 6, units[1]);
  const yStep = yRawTicks.length > 1 ? Math.abs(yRawTicks[1]!.value - yRawTicks[0]!.value) : niceTickStep(1, 1);
  const yTicks: ResolvedTick[] = yRawTicks.map((t) => ({
    pos: plot.y + (1 - t.fraction) * plot.height,
    label: formatTick(t.value, yStep),
  }));

  const contourGroups: PreparedScene["contourGroups"] = [];
  let totalPolylines = 0;

  for (let i = 0; i < scene.layers.length; i++) {
    const layer = scene.layers[i]!;
    const layerView = i === 0 ? scene.view : mapPpmViewToLayer(scene.view, scene.calibration, layer.calibration);
    const levels = extractContours(layer.plane, layer.levels, layerView, layer.positiveRamp, layer.negativeRamp);
    const polylines: ResolvedPolyline[] = [];
    const opacity = layer.opacity ?? 1;
    for (const lvl of levels) {
      for (const pl of lvl.polylines) {
        if (pl.length < 2) {
          continue;
        }
        const pts = pl.map(([px, py]) => mapPointToPlot(px, py, layerView, plot));
        polylines.push({ rgb: lvl.rgb, opacity: opacity * lvl.opacity, points: pts });
      }
    }
    totalPolylines += polylines.length;
    contourGroups.push({ layerId: layer.id, levels, polylines });
  }

  const topProjLine =
    hasTopProj && projTopRect && scene.projections?.top
      ? build1DProjLine(scene.projections.top, scene.view.x0, scene.view.x1, projTopRect, false)
      : null;
  const leftProjLine =
    hasLeftProj && projLeftRect && scene.projections?.left
      ? build1DProjLine(scene.projections.left, scene.view.y0, scene.view.y1, projLeftRect, true)
      : null;

  const peaks: PreparedScene["peaks"] = [];
  if (scene.includePeaks && scene.peaks) {
    const minX = Math.min(scene.view.x0, scene.view.x1);
    const maxX = Math.max(scene.view.x0, scene.view.x1);
    const minY = Math.min(scene.view.y0, scene.view.y1);
    const maxY = Math.max(scene.view.y0, scene.view.y1);
    for (const pk of scene.peaks) {
      if (pk.xPoint < minX || pk.xPoint > maxX || pk.yPoint < minY || pk.yPoint > maxY) {
        continue;
      }
      const [x, y] = mapPointToPlot(pk.xPoint, pk.yPoint, scene.view, plot);
      peaks.push({ x, y, negative: pk.negative, label: pk.label });
    }
  }

  return {
    width,
    height,
    plot,
    projTopRect,
    projLeftRect,
    lineWidth: scene.lineWidth ?? 0.9,
    fontSize: scene.fontSize ?? 10,
    fontFamily: scene.fontFamily ?? "Helvetica",
    bg: scene.background ?? "#ffffff",
    fg: scene.foreground ?? "#111827",
    xTicks,
    yTicks,
    xTitle: `${scene.axisLabels[0]} (${unitText(units[0])})`,
    yTitle: `${scene.axisLabels[1]} (${unitText(units[1])})`,
    content: "contours",
    contourGroups,
    totalPolylines,
    topProjLine,
    leftProjLine,
    projColor: scene.projections?.color ?? "#2563eb",
    peaks,
    includeLabels: scene.includeLabels !== false,
  };
}

/** Exports the scene (2D spectrum, 1D plot or XY plot) as clean, selectable-text publication SVG. */
export function exportSvg(scene: AnyVectorExportScene): string {
  if (isXyScene(scene)) {
    return exportXySvg(scene);
  }
  const s = prepareVectorScene(scene);
  const f = (n: number) => n.toFixed(2);
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f(s.width)}" height="${f(s.height)}" viewBox="0 0 ${f(s.width)} ${f(s.height)}">`,
    `  <defs>`,
    `    <clipPath id="spex-plot-clip"><rect x="${f(s.plot.x)}" y="${f(s.plot.y)}" width="${f(s.plot.width)}" height="${f(s.plot.height)}" /></clipPath>`,
    `  </defs>`,
    `  <rect x="0" y="0" width="${f(s.width)}" height="${f(s.height)}" fill="${s.bg}" />`,
  ];

  // Contours, or a 1D file's traces
  lines.push(`  <g id="${s.content}" clip-path="url(#spex-plot-clip)" fill="none" stroke-width="${s.lineWidth}" stroke-linejoin="round" stroke-linecap="round">`);
  for (const grp of s.contourGroups) {
    lines.push(`    <g data-layer="${escapeXml(grp.layerId)}">`);
    for (const pl of grp.polylines) {
      const pts = pl.points.map(([x, y]) => `${f(x)},${f(y)}`).join(" ");
      const op = pl.opacity < 0.999 ? ` stroke-opacity="${pl.opacity.toFixed(2)}"` : "";
      lines.push(`      <polyline stroke="${rgbToHex(pl.rgb)}"${op} points="${pts}" />`);
    }
    lines.push(`    </g>`);
  }
  lines.push(`  </g>`);

  // Edge projections
  if (s.topProjLine || s.leftProjLine) {
    lines.push(`  <g id="projections" fill="none" stroke="${s.projColor}" stroke-width="${s.lineWidth}">`);
    if (s.topProjLine && s.topProjLine.length >= 2) {
      lines.push(`    <polyline data-projection="top" points="${s.topProjLine.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}" />`);
    }
    if (s.leftProjLine && s.leftProjLine.length >= 2) {
      lines.push(`    <polyline data-projection="left" points="${s.leftProjLine.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}" />`);
    }
    lines.push(`  </g>`);
  }

  // Peaks
  if (s.peaks.length > 0) {
    lines.push(`  <g id="peaks" font-family="${escapeXml(s.fontFamily)}" font-size="${s.fontSize}">`);
    for (const pk of s.peaks) {
      const col = pk.negative ? "#dc2626" : "#d97706";
      if (pk.negative) {
        lines.push(`    <circle cx="${f(pk.x)}" cy="${f(pk.y)}" r="3.5" fill="none" stroke="${col}" stroke-width="1" />`);
      } else {
        lines.push(`    <path d="M ${f(pk.x - 4)} ${f(pk.y)} L ${f(pk.x + 4)} ${f(pk.y)} M ${f(pk.x)} ${f(pk.y - 4)} L ${f(pk.x)} ${f(pk.y + 4)}" stroke="${col}" stroke-width="1" />`);
      }
      if (s.includeLabels && pk.label && pk.label !== "None") {
        lines.push(`    <text x="${f(pk.x + 5)}" y="${f(pk.y - 4)}" fill="${s.fg}">${escapeXml(pk.label)}</text>`);
      }
    }
    lines.push(`  </g>`);
  }

  // Axes & Ticks
  const bottom = s.plot.y + s.plot.height;
  lines.push(`  <g id="axes" font-family="${escapeXml(s.fontFamily)}" font-size="${s.fontSize}" fill="${s.fg}" stroke="${s.fg}">`);
  lines.push(`    <rect x="${f(s.plot.x)}" y="${f(s.plot.y)}" width="${f(s.plot.width)}" height="${f(s.plot.height)}" fill="none" stroke-width="1" />`);
  for (const t of s.xTicks) {
    lines.push(`    <line x1="${f(t.pos)}" y1="${f(bottom)}" x2="${f(t.pos)}" y2="${f(bottom + 5)}" stroke-width="0.8" />`);
    lines.push(`    <text data-axis="x" x="${f(t.pos)}" y="${f(bottom + 6 + s.fontSize)}" stroke="none" text-anchor="middle">${escapeXml(t.label)}</text>`);
  }
  for (const t of s.yTicks) {
    lines.push(`    <line x1="${f(s.plot.x)}" y1="${f(t.pos)}" x2="${f(s.plot.x - 5)}" y2="${f(t.pos)}" stroke-width="0.8" />`);
    lines.push(`    <text data-axis="y" x="${f(s.plot.x - 7)}" y="${f(t.pos + s.fontSize * 0.35)}" stroke="none" text-anchor="end">${escapeXml(t.label)}</text>`);
  }
  lines.push(`    <text x="${f(s.plot.x + s.plot.width / 2)}" y="${f(s.height - 6)}" stroke="none" text-anchor="middle">${escapeXml(s.xTitle)}</text>`);
  if (s.yTitle) {
    lines.push(
      `    <text transform="translate(14,${f(s.plot.y + s.plot.height / 2)}) rotate(-90)" stroke="none" text-anchor="middle">${escapeXml(s.yTitle)}</text>`,
    );
  }
  lines.push(`  </g>`);
  lines.push(`</svg>`);
  return lines.join("\n") + "\n";
}

/**
 * Exports the scene (2D spectrum, 1D plot or XY plot) as a standalone PDF 1.4 document
 * using vector paths and the standard Type1 Helvetica font (decision D2-1, zero dependencies).
 */
export function exportPdf(scene: AnyVectorExportScene): Uint8Array {
  if (isXyScene(scene)) {
    return exportXyPdf(scene);
  }
  const s = prepareVectorScene(scene);
  const f = (n: number) => n.toFixed(2);
  // PDF coordinate space has Y=0 at bottom.
  const py = (svgY: number) => s.height - svgY;
  const [bgr, bgg, bgb] = hexToRgb(s.bg);
  const [fgr, fgg, fgb] = hexToRgb(s.fg);

  const stream: string[] = [];
  stream.push(`${f(bgr)} ${f(bgg)} ${f(bgb)} rg 0 0 ${f(s.width)} ${f(s.height)} re f`);
  stream.push("1 J 1 j");

  // Clipped contours
  stream.push("q");
  stream.push(`${f(s.plot.x)} ${f(py(s.plot.y + s.plot.height))} ${f(s.plot.width)} ${f(s.plot.height)} re W n`);
  stream.push(`${f(s.lineWidth)} w`);
  for (const grp of s.contourGroups) {
    for (const pl of grp.polylines) {
      const [r, g, b] = overBackground([...pl.rgb, pl.opacity], hexToRgb(s.bg));
      stream.push(`${f(r)} ${f(g)} ${f(b)} RG`);
      const [x0, y0] = pl.points[0]!;
      let cmd = `${f(x0)} ${f(py(y0))} m`;
      for (let i = 1; i < pl.points.length; i++) {
        const [xi, yi] = pl.points[i]!;
        cmd += ` ${f(xi)} ${f(py(yi))} l`;
      }
      stream.push(`${cmd} S`);
    }
  }
  stream.push("Q");

  // Edge projections
  const [pr, pg, pb] = hexToRgb(s.projColor);
  for (const line of [s.topProjLine, s.leftProjLine]) {
    if (line && line.length >= 2) {
      stream.push(`${f(s.lineWidth)} w ${f(pr)} ${f(pg)} ${f(pb)} RG`);
      const [x0, y0] = line[0]!;
      let cmd = `${f(x0)} ${f(py(y0))} m`;
      for (let i = 1; i < line.length; i++) {
        cmd += ` ${f(line[i]![0])} ${f(py(line[i]![1]))} l`;
      }
      stream.push(`${cmd} S`);
    }
  }

  // Peaks
  for (const pk of s.peaks) {
    const cx = pk.x;
    const cy = py(pk.y);
    if (pk.negative) {
      stream.push(`0.86 0.15 0.15 RG 1.00 w ${f(cx - 3)} ${f(cy - 3)} 6.00 6.00 re S`);
    } else {
      stream.push(`0.85 0.47 0.02 RG 1.00 w ${f(cx - 4)} ${f(cy)} m ${f(cx + 4)} ${f(cy)} l S ${f(cx)} ${f(cy - 4)} m ${f(cx)} ${f(cy + 4)} l S`);
    }
    if (s.includeLabels && pk.label && pk.label !== "None") {
      stream.push(`BT /F1 ${f(s.fontSize)} Tf ${f(fgr)} ${f(fgg)} ${f(fgb)} rg ${f(cx + 5)} ${f(cy + 4)} Td (${escapePsPdf(pk.label)}) Tj ET`);
    }
  }

  // Axes & ticks
  const bottomPdf = py(s.plot.y + s.plot.height);
  stream.push(`1.00 w ${f(fgr)} ${f(fgg)} ${f(fgb)} RG ${f(fgr)} ${f(fgg)} ${f(fgb)} rg`);
  stream.push(`${f(s.plot.x)} ${f(bottomPdf)} ${f(s.plot.width)} ${f(s.plot.height)} re S`);

  for (const t of s.xTicks) {
    stream.push(`0.80 w ${f(t.pos)} ${f(bottomPdf)} m ${f(t.pos)} ${f(bottomPdf - 5)} l S`);
    stream.push(`BT /F1 ${f(s.fontSize)} Tf ${f(t.pos - t.label.length * s.fontSize * 0.27)} ${f(bottomPdf - 6 - s.fontSize)} Td (${escapePsPdf(t.label)}) Tj ET`);
  }
  for (const t of s.yTicks) {
    const ty = py(t.pos);
    stream.push(`0.80 w ${f(s.plot.x)} ${f(ty)} m ${f(s.plot.x - 5)} ${f(ty)} l S`);
    stream.push(`BT /F1 ${f(s.fontSize)} Tf ${f(s.plot.x - 8 - t.label.length * s.fontSize * 0.55)} ${f(ty - s.fontSize * 0.35)} Td (${escapePsPdf(t.label)}) Tj ET`);
  }
  // Axis titles
  stream.push(
    `BT /F1 ${f(s.fontSize)} Tf ${f(s.plot.x + s.plot.width / 2 - s.xTitle.length * s.fontSize * 0.27)} 6.00 Td (${escapePsPdf(s.xTitle)}) Tj ET`,
  );
  if (s.yTitle) {
    stream.push(
      `BT /F1 ${f(s.fontSize)} Tf 0 1 -1 0 14.00 ${f(py(s.plot.y + s.plot.height / 2) - s.yTitle.length * s.fontSize * 0.27)} Tm (${escapePsPdf(s.yTitle)}) Tj ET`,
    );
  }

  const content = stream.join("\n") + "\n";
  const enc = new TextEncoder();
  const contentBytes = enc.encode(content);

  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(s.width)} ${f(s.height)}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n${content}endstream\nendobj\n`,
  ];

  const chunks: Uint8Array[] = [];
  const header = enc.encode("%PDF-1.4\n%\xff\xff\xff\xff\n");
  chunks.push(header);
  let offset = header.length;
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(offset);
    const bytes = enc.encode(obj);
    chunks.push(bytes);
    offset += bytes.length;
  }

  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(enc.encode(xref));

  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/** Exports the scene (2D spectrum, 1D plot or XY plot) as PostScript EPS Level 2 (`%%BoundingBox: 0 0 W H`). */
export function exportEps(scene: AnyVectorExportScene): string {
  if (isXyScene(scene)) {
    return exportXyEps(scene);
  }
  const s = prepareVectorScene(scene);
  const f = (n: number) => n.toFixed(2);
  const py = (svgY: number) => s.height - svgY;
  const [bgr, bgg, bgb] = hexToRgb(s.bg);
  const [fgr, fgg, fgb] = hexToRgb(s.fg);

  const lines: string[] = [
    "%!PS-Adobe-3.0 EPSF-3.0",
    `%%BoundingBox: 0 0 ${Math.round(s.width)} ${Math.round(s.height)}`,
    "%%Creator: spex VectorExporter",
    "%%Pages: 1",
    "%%EndComments",
    "1 setlinecap 1 setlinejoin",
    `${f(bgr)} ${f(bgg)} ${f(bgb)} setrgbcolor 0 0 ${f(s.width)} ${f(s.height)} rectfill`,
    "gsave",
    `${f(s.plot.x)} ${f(py(s.plot.y + s.plot.height))} ${f(s.plot.width)} ${f(s.plot.height)} rectclip`,
    `${f(s.lineWidth)} setlinewidth`,
  ];

  for (const grp of s.contourGroups) {
    for (const pl of grp.polylines) {
      const [r, g, b] = overBackground([...pl.rgb, pl.opacity], hexToRgb(s.bg));
      lines.push(`${f(r)} ${f(g)} ${f(b)} setrgbcolor`);
      const [x0, y0] = pl.points[0]!;
      const parts = [`newpath ${f(x0)} ${f(py(y0))} moveto`];
      for (let i = 1; i < pl.points.length; i++) {
        parts.push(`${f(pl.points[i]![0])} ${f(py(pl.points[i]![1]))} lineto`);
      }
      parts.push("stroke");
      lines.push(parts.join(" "));
    }
  }
  lines.push("grestore");

  // Projections
  const [pr, pg, pb] = hexToRgb(s.projColor);
  for (const line of [s.topProjLine, s.leftProjLine]) {
    if (line && line.length >= 2) {
      lines.push(`${f(pr)} ${f(pg)} ${f(pb)} setrgbcolor ${f(s.lineWidth)} setlinewidth`);
      const parts = [`newpath ${f(line[0]![0])} ${f(py(line[0]![1]))} moveto`];
      for (let i = 1; i < line.length; i++) {
        parts.push(`${f(line[i]![0])} ${f(py(line[i]![1]))} lineto`);
      }
      parts.push("stroke");
      lines.push(parts.join(" "));
    }
  }

  // Peaks
  lines.push(`/Helvetica findfont ${f(s.fontSize)} scalefont setfont`);
  for (const pk of s.peaks) {
    const cx = pk.x;
    const cy = py(pk.y);
    if (pk.negative) {
      lines.push(`0.86 0.15 0.15 setrgbcolor 1 setlinewidth newpath ${f(cx)} ${f(cy)} 3.5 0 360 arc stroke`);
    } else {
      lines.push(`0.85 0.47 0.02 setrgbcolor 1 setlinewidth newpath ${f(cx - 4)} ${f(cy)} moveto ${f(cx + 4)} ${f(cy)} lineto ${f(cx)} ${f(cy - 4)} moveto ${f(cx)} ${f(cy + 4)} lineto stroke`);
    }
    if (s.includeLabels && pk.label && pk.label !== "None") {
      lines.push(`${f(fgr)} ${f(fgg)} ${f(fgb)} setrgbcolor ${f(cx + 5)} ${f(cy + 4)} moveto (${escapePsPdf(pk.label)}) show`);
    }
  }

  // Axes & ticks
  const bottomPs = py(s.plot.y + s.plot.height);
  lines.push(`${f(fgr)} ${f(fgg)} ${f(fgb)} setrgbcolor 1 setlinewidth`);
  lines.push(`${f(s.plot.x)} ${f(bottomPs)} ${f(s.plot.width)} ${f(s.plot.height)} rectstroke`);
  for (const t of s.xTicks) {
    lines.push(`newpath ${f(t.pos)} ${f(bottomPs)} moveto ${f(t.pos)} ${f(bottomPs - 5)} lineto stroke`);
    lines.push(`${f(t.pos - t.label.length * s.fontSize * 0.27)} ${f(bottomPs - 6 - s.fontSize)} moveto (${escapePsPdf(t.label)}) show`);
  }
  for (const t of s.yTicks) {
    const ty = py(t.pos);
    lines.push(`newpath ${f(s.plot.x)} ${f(ty)} moveto ${f(s.plot.x - 5)} ${f(ty)} lineto stroke`);
    lines.push(`${f(s.plot.x - 8 - t.label.length * s.fontSize * 0.55)} ${f(ty - s.fontSize * 0.35)} moveto (${escapePsPdf(t.label)}) show`);
  }
  lines.push(`${f(s.plot.x + s.plot.width / 2 - s.xTitle.length * s.fontSize * 0.27)} 6 moveto (${escapePsPdf(s.xTitle)}) show`);
  if (s.yTitle) {
    lines.push(`gsave 14 ${f(py(s.plot.y + s.plot.height / 2) - s.yTitle.length * s.fontSize * 0.27)} translate 90 rotate 0 0 moveto (${escapePsPdf(s.yTitle)}) show grestore`);
  }
  lines.push("showpage");
  lines.push("%%EOF");
  return lines.join("\n") + "\n";
}

export function exportVector(scene: AnyVectorExportScene, format: VectorExportFormat): string | Uint8Array {
  switch (format) {
    case "svg":
      return exportSvg(scene);
    case "pdf":
      return exportPdf(scene);
    case "eps":
      return exportEps(scene);
  }
}

// ---- XY Plot Scene Export (P3-01) -------------------------------------------

interface PreparedXySeries {
  id: string;
  label: string;
  mode: XyPlotMode;
  color: string;
  rgb: Rgb;
  lineWidth: number;
  pointRadius: number;
  /** Contiguous polyline runs in page coordinates. */
  polylines: Array<Array<[number, number]>>;
  points: Array<{ x: number; y: number; selected: boolean }>;
  errorBars: Array<{ x: number; yLo: number; yHi: number }>;
}

interface PreparedXyScene {
  width: number;
  height: number;
  plot: { x: number; y: number; width: number; height: number };
  fontSize: number;
  fontFamily: string;
  bg: string;
  fg: string;
  xTicks: ResolvedTick[];
  yTicks: ResolvedTick[];
  xTitle: string;
  yTitle: string;
  title: string;
  showLegend: boolean;
  series: PreparedXySeries[];
  totalErrorBars: number;
  totalPoints: number;
  totalPolylines: number;
}

export function prepareXyVectorScene(scene: XyVectorExportScene): PreparedXyScene {
  const width = Math.max(120, scene.widthPt);
  const height = Math.max(120, scene.heightPt);
  const margins: VectorExportMargins = {
    left: scene.margins?.left ?? 56,
    right: scene.margins?.right ?? 20,
    top: scene.margins?.top ?? (scene.title ? 30 : 18),
    bottom: scene.margins?.bottom ?? 42,
  };
  const plot = {
    x: margins.left,
    y: margins.top,
    width: Math.max(20, width - margins.left - margins.right),
    height: Math.max(20, height - margins.top - margins.bottom),
  };

  const rawXTicks = xyTicks(scene.domain.xMin, scene.domain.xMax, scene.xScale, 6);
  const rawYTicks = xyTicks(scene.domain.yMin, scene.domain.yMax, scene.yScale, 5);
  const xTicks: ResolvedTick[] = rawXTicks.map((t) => ({ pos: plot.x + t.norm * plot.width, label: t.label }));
  const yTicks: ResolvedTick[] = rawYTicks.map((t) => ({ pos: plot.y + (1 - t.norm) * plot.height, label: t.label }));

  const defaultLineW = scene.lineWidth ?? 1.2;
  const series: PreparedXySeries[] = [];
  let totalErrorBars = 0;
  let totalPoints = 0;
  let totalPolylines = 0;

  for (const s of scene.series) {
    const n = Math.min(s.x.length, s.y.length);
    const polylines: Array<Array<[number, number]>> = [];
    const points: Array<{ x: number; y: number; selected: boolean }> = [];
    const errorBars: Array<{ x: number; yLo: number; yHi: number }> = [];
    let currentRun: Array<[number, number]> = [];

    for (let i = 0; i < n; i++) {
      const xv = s.x[i]!;
      const yv = s.y[i]!;
      const nx = dataToNorm(xv, scene.domain.xMin, scene.domain.xMax, scene.xScale);
      const ny = dataToNorm(yv, scene.domain.yMin, scene.domain.yMax, scene.yScale);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        if (currentRun.length >= 2) {
          polylines.push(currentRun);
        }
        currentRun = [];
        continue;
      }
      const px = plot.x + nx * plot.width;
      const py = plot.y + (1 - ny) * plot.height;
      if (s.mode === "line" || s.mode === "scatter+line") {
        currentRun.push([px, py]);
      }
      if (s.mode === "scatter" || s.mode === "scatter+line") {
        const selected = !!(s.selectedMask && i < s.selectedMask.length && s.selectedMask[i]! !== 0);
        points.push({ x: px, y: py, selected });
      }
      const err = s.yError && i < s.yError.length ? s.yError[i]! : 0;
      if (Number.isFinite(err) && err > 0) {
        const nyLo = dataToNorm(
          scene.yScale === "log" ? Math.max(scene.domain.yMin * 0.5, yv - err) : yv - err,
          scene.domain.yMin,
          scene.domain.yMax,
          scene.yScale,
        );
        const nyHi = dataToNorm(yv + err, scene.domain.yMin, scene.domain.yMax, scene.yScale);
        if (Number.isFinite(nyLo) && Number.isFinite(nyHi)) {
          errorBars.push({
            x: px,
            yLo: plot.y + (1 - nyLo) * plot.height,
            yHi: plot.y + (1 - nyHi) * plot.height,
          });
        }
      }
    }
    if (currentRun.length >= 2) {
      polylines.push(currentRun);
    }

    totalPolylines += polylines.length;
    totalPoints += points.length;
    totalErrorBars += errorBars.length;
    series.push({
      id: s.id,
      label: s.label,
      mode: s.mode,
      color: s.color,
      rgb: hexToRgb(s.color),
      lineWidth: s.lineWidthPt ?? defaultLineW,
      pointRadius: s.pointRadiusPt ?? 3.2,
      polylines,
      points,
      errorBars,
    });
  }

  return {
    width,
    height,
    plot,
    fontSize: scene.fontSize ?? 10,
    fontFamily: scene.fontFamily ?? "Helvetica",
    bg: scene.background ?? "#ffffff",
    fg: scene.foreground ?? "#111827",
    xTicks,
    yTicks,
    xTitle: scene.xScale === "log" ? `${scene.axisLabels[0]} (log)` : scene.axisLabels[0],
    yTitle: scene.yScale === "log" ? `${scene.axisLabels[1]} (log)` : scene.axisLabels[1],
    title: scene.title ?? "",
    showLegend: scene.showLegend !== false,
    series,
    totalErrorBars,
    totalPoints,
    totalPolylines,
  };
}

export function exportXySvg(scene: XyVectorExportScene): string {
  const s = prepareXyVectorScene(scene);
  const f = (n: number) => n.toFixed(2);
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f(s.width)}" height="${f(s.height)}" viewBox="0 0 ${f(s.width)} ${f(s.height)}">`,
    `  <defs>`,
    `    <clipPath id="spex-xy-clip"><rect x="${f(s.plot.x)}" y="${f(s.plot.y)}" width="${f(s.plot.width)}" height="${f(s.plot.height)}" /></clipPath>`,
    `  </defs>`,
    `  <rect x="0" y="0" width="${f(s.width)}" height="${f(s.height)}" fill="${s.bg}" />`,
    `  <g id="xy-series" clip-path="url(#spex-xy-clip)">`,
  ];

  for (const ser of s.series) {
    lines.push(`    <g data-series="${escapeXml(ser.id)}">`);
    for (const eb of ser.errorBars) {
      lines.push(
        `      <path data-errorbar="1" d="M ${f(eb.x)} ${f(eb.yLo)} L ${f(eb.x)} ${f(eb.yHi)} M ${f(eb.x - 3)} ${f(eb.yLo)} L ${f(eb.x + 3)} ${f(eb.yLo)} M ${f(eb.x - 3)} ${f(eb.yHi)} L ${f(eb.x + 3)} ${f(eb.yHi)}" stroke="${ser.color}" stroke-width="0.9" fill="none" />`,
      );
    }
    for (const pl of ser.polylines) {
      const pts = pl.map(([x, y]) => `${f(x)},${f(y)}`).join(" ");
      lines.push(`      <polyline fill="none" stroke="${ser.color}" stroke-width="${f(ser.lineWidth)}" stroke-linejoin="round" points="${pts}" />`);
    }
    for (const pt of ser.points) {
      const selAttr = pt.selected ? ` stroke="#16a34a" stroke-width="1.5"` : "";
      lines.push(`      <circle cx="${f(pt.x)}" cy="${f(pt.y)}" r="${f(ser.pointRadius)}" fill="${ser.color}"${selAttr} />`);
    }
    lines.push(`    </g>`);
  }
  lines.push(`  </g>`);

  // Axes & Ticks
  lines.push(`  <g id="axes" stroke="${s.fg}" fill="${s.fg}" font-family="${escapeXml(s.fontFamily)}" font-size="${s.fontSize}">`);
  lines.push(`    <rect x="${f(s.plot.x)}" y="${f(s.plot.y)}" width="${f(s.plot.width)}" height="${f(s.plot.height)}" fill="none" stroke-width="1" />`);
  const bottomY = s.plot.y + s.plot.height;
  for (const t of s.xTicks) {
    lines.push(`    <line x1="${f(t.pos)}" y1="${f(bottomY)}" x2="${f(t.pos)}" y2="${f(bottomY + 5)}" stroke-width="0.8" />`);
    lines.push(`    <text data-axis="x" x="${f(t.pos)}" y="${f(bottomY + 6 + s.fontSize)}" text-anchor="middle" stroke="none">${escapeXml(t.label)}</text>`);
  }
  for (const t of s.yTicks) {
    lines.push(`    <line x1="${f(s.plot.x)}" y1="${f(t.pos)}" x2="${f(s.plot.x - 5)}" y2="${f(t.pos)}" stroke-width="0.8" />`);
    lines.push(`    <text data-axis="y" x="${f(s.plot.x - 8)}" y="${f(t.pos + s.fontSize * 0.35)}" text-anchor="end" stroke="none">${escapeXml(t.label)}</text>`);
  }
  lines.push(`    <text x="${f(s.plot.x + s.plot.width / 2)}" y="${f(s.height - 6)}" text-anchor="middle" stroke="none">${escapeXml(s.xTitle)}</text>`);
  lines.push(
    `    <text x="14" y="${f(s.plot.y + s.plot.height / 2)}" text-anchor="middle" stroke="none" transform="rotate(-90 14 ${f(s.plot.y + s.plot.height / 2)})">${escapeXml(s.yTitle)}</text>`,
  );
  if (s.title) {
    lines.push(`    <text x="${f(s.plot.x)}" y="${f(s.plot.y - 6)}" text-anchor="start" font-weight="bold" stroke="none">${escapeXml(s.title)}</text>`);
  }
  lines.push(`  </g>`);

  if (s.showLegend && s.series.length > 0) {
    lines.push(`  <g id="legend" font-family="${escapeXml(s.fontFamily)}" font-size="${s.fontSize}">`);
    const lx = s.plot.x + s.plot.width - 110;
    const ly = s.plot.y + 14;
    for (let i = 0; i < s.series.length; i++) {
      const ser = s.series[i]!;
      const cy = ly + i * (s.fontSize + 5);
      lines.push(`    <circle cx="${f(lx)}" cy="${f(cy - 3)}" r="3" fill="${ser.color}" />`);
      lines.push(`    <text x="${f(lx + 8)}" y="${f(cy)}" fill="${s.fg}">${escapeXml(ser.label)}</text>`);
    }
    lines.push(`  </g>`);
  }

  lines.push(`</svg>`);
  return lines.join("\n") + "\n";
}

export function exportXyPdf(scene: XyVectorExportScene): Uint8Array {
  const s = prepareXyVectorScene(scene);
  const f = (n: number) => n.toFixed(2);
  const py = (svgY: number) => s.height - svgY;
  const [bgr, bgg, bgb] = hexToRgb(s.bg);
  const [fgr, fgg, fgb] = hexToRgb(s.fg);

  const stream: string[] = [
    `${f(bgr)} ${f(bgg)} ${f(bgb)} rg 0 0 ${f(s.width)} ${f(s.height)} re f`,
    "1 J 1 j",
    "q",
    `${f(s.plot.x)} ${f(py(s.plot.y + s.plot.height))} ${f(s.plot.width)} ${f(s.plot.height)} re W n`,
  ];

  for (const ser of s.series) {
    const [r, g, b] = ser.rgb;
    for (const eb of ser.errorBars) {
      const yLo = py(eb.yLo);
      const yHi = py(eb.yHi);
      stream.push(
        `0.90 w ${f(r)} ${f(g)} ${f(b)} RG ${f(eb.x)} ${f(yLo)} m ${f(eb.x)} ${f(yHi)} l ${f(eb.x - 3)} ${f(yLo)} m ${f(eb.x + 3)} ${f(yLo)} l ${f(eb.x - 3)} ${f(yHi)} m ${f(eb.x + 3)} ${f(yHi)} l S`,
      );
    }
    for (const pl of ser.polylines) {
      stream.push(`${f(ser.lineWidth)} w ${f(r)} ${f(g)} ${f(b)} RG`);
      const [x0, y0] = pl[0]!;
      const parts = [`${f(x0)} ${f(py(y0))} m`];
      for (let i = 1; i < pl.length; i++) {
        parts.push(`${f(pl[i]![0])} ${f(py(pl[i]![1]))} l`);
      }
      parts.push("S");
      stream.push(parts.join(" "));
    }
    for (const pt of ser.points) {
      const cx = pt.x;
      const cy = py(pt.y);
      const rad = ser.pointRadius;
      const k = rad * 0.55228475;
      stream.push(
        `${f(r)} ${f(g)} ${f(b)} rg ` +
          `${f(cx + rad)} ${f(cy)} m ` +
          `${f(cx + rad)} ${f(cy + k)} ${f(cx + k)} ${f(cy + rad)} ${f(cx)} ${f(cy + rad)} c ` +
          `${f(cx - k)} ${f(cy + rad)} ${f(cx - rad)} ${f(cy + k)} ${f(cx - rad)} ${f(cy)} c ` +
          `${f(cx - rad)} ${f(cy - k)} ${f(cx - k)} ${f(cy - rad)} ${f(cx)} ${f(cy - rad)} c ` +
          `${f(cx + k)} ${f(cy - rad)} ${f(cx + rad)} ${f(cy - k)} ${f(cx + rad)} ${f(cy)} c f`,
      );
    }
  }
  stream.push("Q");

  // Axes & ticks
  const bottomPdf = py(s.plot.y + s.plot.height);
  stream.push(`1.00 w ${f(fgr)} ${f(fgg)} ${f(fgb)} RG ${f(fgr)} ${f(fgg)} ${f(fgb)} rg`);
  stream.push(`${f(s.plot.x)} ${f(bottomPdf)} ${f(s.plot.width)} ${f(s.plot.height)} re S`);
  for (const t of s.xTicks) {
    stream.push(`0.80 w ${f(t.pos)} ${f(bottomPdf)} m ${f(t.pos)} ${f(bottomPdf - 5)} l S`);
    stream.push(`BT /F1 ${f(s.fontSize)} Tf ${f(t.pos - t.label.length * s.fontSize * 0.27)} ${f(bottomPdf - 6 - s.fontSize)} Td (${escapePsPdf(t.label)}) Tj ET`);
  }
  for (const t of s.yTicks) {
    const ty = py(t.pos);
    stream.push(`0.80 w ${f(s.plot.x)} ${f(ty)} m ${f(s.plot.x - 5)} ${f(ty)} l S`);
    stream.push(`BT /F1 ${f(s.fontSize)} Tf ${f(s.plot.x - 8 - t.label.length * s.fontSize * 0.55)} ${f(ty - s.fontSize * 0.35)} Td (${escapePsPdf(t.label)}) Tj ET`);
  }
  stream.push(
    `BT /F1 ${f(s.fontSize)} Tf ${f(s.plot.x + s.plot.width / 2 - s.xTitle.length * s.fontSize * 0.27)} 6.00 Td (${escapePsPdf(s.xTitle)}) Tj ET`,
  );
  stream.push(
    `BT /F1 ${f(s.fontSize)} Tf 0 1 -1 0 14.00 ${f(py(s.plot.y + s.plot.height / 2) - s.yTitle.length * s.fontSize * 0.27)} Tm (${escapePsPdf(s.yTitle)}) Tj ET`,
  );
  if (s.showLegend && s.series.length > 0) {
    const lx = s.plot.x + s.plot.width - 100;
    for (let i = 0; i < s.series.length; i++) {
      const ser = s.series[i]!;
      const cy = py(s.plot.y + 14 + i * (s.fontSize + 5));
      stream.push(`BT /F1 ${f(s.fontSize)} Tf ${f(fgr)} ${f(fgg)} ${f(fgb)} rg ${f(lx)} ${f(cy)} Td (${escapePsPdf(ser.label)}) Tj ET`);
    }
  }

  const content = stream.join("\n") + "\n";
  const enc = new TextEncoder();
  const contentBytes = enc.encode(content);
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(s.width)} ${f(s.height)}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n${content}endstream\nendobj\n`,
  ];

  const chunks: Uint8Array[] = [];
  const header = enc.encode("%PDF-1.4\n%\xff\xff\xff\xff\n");
  chunks.push(header);
  let offset = header.length;
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(offset);
    const bytes = enc.encode(obj);
    chunks.push(bytes);
    offset += bytes.length;
  }
  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(enc.encode(xref));

  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function exportXyEps(scene: XyVectorExportScene): string {
  const s = prepareXyVectorScene(scene);
  const f = (n: number) => n.toFixed(2);
  const py = (svgY: number) => s.height - svgY;
  const [bgr, bgg, bgb] = hexToRgb(s.bg);
  const [fgr, fgg, fgb] = hexToRgb(s.fg);

  const lines: string[] = [
    "%!PS-Adobe-3.0 EPSF-3.0",
    `%%BoundingBox: 0 0 ${Math.round(s.width)} ${Math.round(s.height)}`,
    "%%Creator: spex VectorExporter",
    "%%Pages: 1",
    "%%EndComments",
    "1 setlinecap 1 setlinejoin",
    `${f(bgr)} ${f(bgg)} ${f(bgb)} setrgbcolor 0 0 ${f(s.width)} ${f(s.height)} rectfill`,
    "gsave",
    `${f(s.plot.x)} ${f(py(s.plot.y + s.plot.height))} ${f(s.plot.width)} ${f(s.plot.height)} rectclip`,
  ];

  for (const ser of s.series) {
    const [r, g, b] = ser.rgb;
    lines.push(`${f(r)} ${f(g)} ${f(b)} setrgbcolor`);
    for (const eb of ser.errorBars) {
      const yLo = py(eb.yLo);
      const yHi = py(eb.yHi);
      lines.push(
        `0.90 setlinewidth newpath ${f(eb.x)} ${f(yLo)} moveto ${f(eb.x)} ${f(yHi)} lineto ${f(eb.x - 3)} ${f(yLo)} moveto ${f(eb.x + 3)} ${f(yLo)} lineto ${f(eb.x - 3)} ${f(yHi)} moveto ${f(eb.x + 3)} ${f(yHi)} lineto stroke`,
      );
    }
    for (const pl of ser.polylines) {
      lines.push(`${f(ser.lineWidth)} setlinewidth`);
      const [x0, y0] = pl[0]!;
      const parts = [`newpath ${f(x0)} ${f(py(y0))} moveto`];
      for (let i = 1; i < pl.length; i++) {
        parts.push(`${f(pl[i]![0])} ${f(py(pl[i]![1]))} lineto`);
      }
      parts.push("stroke");
      lines.push(parts.join(" "));
    }
    for (const pt of ser.points) {
      lines.push(`newpath ${f(pt.x)} ${f(py(pt.y))} ${f(ser.pointRadius)} 0 360 arc fill`);
    }
  }
  lines.push("grestore");

  const bottomPs = py(s.plot.y + s.plot.height);
  lines.push(`/Helvetica findfont ${f(s.fontSize)} scalefont setfont`);
  lines.push(`${f(fgr)} ${f(fgg)} ${f(fgb)} setrgbcolor 1 setlinewidth`);
  lines.push(`${f(s.plot.x)} ${f(bottomPs)} ${f(s.plot.width)} ${f(s.plot.height)} rectstroke`);
  for (const t of s.xTicks) {
    lines.push(`newpath ${f(t.pos)} ${f(bottomPs)} moveto ${f(t.pos)} ${f(bottomPs - 5)} lineto stroke`);
    lines.push(`${f(t.pos - t.label.length * s.fontSize * 0.27)} ${f(bottomPs - 6 - s.fontSize)} moveto (${escapePsPdf(t.label)}) show`);
  }
  for (const t of s.yTicks) {
    const ty = py(t.pos);
    lines.push(`newpath ${f(s.plot.x)} ${f(ty)} moveto ${f(s.plot.x - 5)} ${f(ty)} lineto stroke`);
    lines.push(`${f(s.plot.x - 8 - t.label.length * s.fontSize * 0.55)} ${f(ty - s.fontSize * 0.35)} moveto (${escapePsPdf(t.label)}) show`);
  }
  lines.push(`${f(s.plot.x + s.plot.width / 2 - s.xTitle.length * s.fontSize * 0.27)} 6 moveto (${escapePsPdf(s.xTitle)}) show`);
  lines.push(`gsave 14 ${f(py(s.plot.y + s.plot.height / 2) - s.yTitle.length * s.fontSize * 0.27)} translate 90 rotate 0 0 moveto (${escapePsPdf(s.yTitle)}) show grestore`);
  lines.push("showpage");
  lines.push("%%EOF");
  return lines.join("\n") + "\n";
}

export type { Polyline };
