// XYPlotPane: WebGL2 multi-series scatter/line/error-bar plot pane (P3-01).
//
// Designed for reuse across PlotTabWorkspace, SeriesFitWorkspace (multi-card
// grids in one ContextManager), CouplingWorkspace, and ImageStackWorkspace.
// All hover, selection, and brush-drag updates run imperatively with zero React
// state updates per frame (AGENTS.md invariant 5).

import type { Rgba } from "../color";
import { type ContextManager, type Pane, type PaneRect, type PaneRenderContext, paneToDevice } from "../context-manager";
import type { XyVectorExportScene, XyVectorExportSeries } from "../export/vector-exporter";
import { autoDomain, dataToNorm, normToData, type XyDomain, type XyScaleMode, xyTicks } from "./scales";
import {
  XY_POINT_FRAGMENT_SHADER,
  XY_POINT_VERTEX_SHADER,
  XY_SEGMENT_FRAGMENT_SHADER,
  XY_SEGMENT_VERTEX_SHADER,
} from "./xy-shaders";

export type XyPlotMode = "scatter" | "line" | "scatter+line";

export interface XySeriesSpec {
  id: string;
  label: string;
  x: Float32Array;
  y: Float32Array;
  /** Optional symmetric Y error bars (+/- yError[i]). */
  yError?: Float32Array | undefined;
  /** Optional mapping from point index `i` back to table row index. Defaults to `i`. */
  rowIndices?: Int32Array | undefined;
  mode: XyPlotMode;
  color: Rgba;
  pointRadiusPx?: number | undefined;
  lineWidthPx?: number | undefined;
  /** Smooth overlay curves (e.g. fits) are excluded from row hit-testing & brush selection. */
  isOverlay?: boolean | undefined;
  visible?: boolean | undefined;
}

export interface XyPlotMargins {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface XyHitPoint {
  seriesId: string;
  seriesLabel: string;
  pointIndex: number;
  rowIndex: number;
  x: number;
  y: number;
  yError?: number | undefined;
  /** Canvas CSS coordinates. */
  screenX: number;
  screenY: number;
}

export interface XyBrushRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface XyPlotPaneOptions {
  id?: string | undefined;
  rect?: PaneRect | undefined;
  margins?: Partial<XyPlotMargins> | undefined;
  xScale?: XyScaleMode | undefined;
  yScale?: XyScaleMode | undefined;
  xLabel?: string | undefined;
  yLabel?: string | undefined;
  title?: string | undefined;
  showLegend?: boolean | undefined;
  background?: Rgba | null | undefined;
}

export const DEFAULT_XY_MARGINS: XyPlotMargins = {
  left: 64,
  right: 20,
  top: 24,
  bottom: 44,
};

const SELECTED_COLOR: Rgba = [0.25, 0.92, 0.48, 1.0];
const HOVER_COLOR: Rgba = [1.0, 1.0, 1.0, 0.95];

function rgbaToHex([r, g, b]: Rgba): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Pure screen-rect to row-index helper (exported for unit tests). */
export function selectRowsInRect(
  series: readonly XySeriesSpec[],
  plot: PaneRect,
  domain: XyDomain,
  xScale: XyScaleMode,
  yScale: XyScaleMode,
  rect: XyBrushRect,
): number[] {
  const xLo = Math.min(rect.x0, rect.x1);
  const xHi = Math.max(rect.x0, rect.x1);
  const yLo = Math.min(rect.y0, rect.y1);
  const yHi = Math.max(rect.y0, rect.y1);
  const rows = new Set<number>();

  for (const s of series) {
    if (s.visible === false || s.isOverlay) {
      continue;
    }
    const n = Math.min(s.x.length, s.y.length);
    for (let i = 0; i < n; i++) {
      const nx = dataToNorm(s.x[i]!, domain.xMin, domain.xMax, xScale);
      const ny = dataToNorm(s.y[i]!, domain.yMin, domain.yMax, yScale);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        continue;
      }
      const sx = plot.x + nx * plot.width;
      const sy = plot.y + (1 - ny) * plot.height;
      if (sx >= xLo && sx <= xHi && sy >= yLo && sy <= yHi) {
        const rowIndex = s.rowIndices && i < s.rowIndices.length ? s.rowIndices[i]! : i;
        rows.add(rowIndex);
      }
    }
  }
  return [...rows].sort((a, b) => a - b);
}

/** Pure nearest-point hit-test helper (exported for unit tests). */
export function hitTestSeries(
  series: readonly XySeriesSpec[],
  plot: PaneRect,
  domain: XyDomain,
  xScale: XyScaleMode,
  yScale: XyScaleMode,
  cssX: number,
  cssY: number,
  maxDistPx = 10,
): XyHitPoint | null {
  let best: XyHitPoint | null = null;
  let bestDist2 = maxDistPx * maxDistPx;

  for (const s of series) {
    if (s.visible === false || s.isOverlay) {
      continue;
    }
    const n = Math.min(s.x.length, s.y.length);
    for (let i = 0; i < n; i++) {
      const xv = s.x[i]!;
      const yv = s.y[i]!;
      const nx = dataToNorm(xv, domain.xMin, domain.xMax, xScale);
      const ny = dataToNorm(yv, domain.yMin, domain.yMax, yScale);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        continue;
      }
      const sx = plot.x + nx * plot.width;
      const sy = plot.y + (1 - ny) * plot.height;
      const dx = sx - cssX;
      const dy = sy - cssY;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestDist2) {
        bestDist2 = d2;
        const rowIndex = s.rowIndices && i < s.rowIndices.length ? s.rowIndices[i]! : i;
        const err = s.yError && i < s.yError.length ? s.yError[i] : undefined;
        best = {
          seriesId: s.id,
          seriesLabel: s.label,
          pointIndex: i,
          rowIndex,
          x: xv,
          y: yv,
          ...(err !== undefined && Number.isFinite(err) ? { yError: err } : {}),
          screenX: sx,
          screenY: sy,
        };
      }
    }
  }
  return best;
}

export class XYPlotPane implements Pane {
  readonly id: string;
  rect: PaneRect;
  background?: Rgba | null;
  visible?: boolean;

  private readonly segProgram: WebGLProgram;
  private readonly ptProgram: WebGLProgram;
  private readonly segVao: WebGLVertexArrayObject;
  private readonly segBuf: WebGLBuffer;
  private readonly ptVao: WebGLVertexArrayObject;
  private readonly ptPosBuf: WebGLBuffer;
  private readonly ptFlagBuf: WebGLBuffer;

  private readonly uSegPlotSize: WebGLUniformLocation | null;
  private readonly uSegHalfWidth: WebGLUniformLocation | null;
  private readonly uSegColor: WebGLUniformLocation | null;

  private readonly uPtPlotSize: WebGLUniformLocation | null;
  private readonly uPtRadius: WebGLUniformLocation | null;
  private readonly uPtColor: WebGLUniformLocation | null;
  private readonly uPtSelColor: WebGLUniformLocation | null;
  private readonly uPtHovColor: WebGLUniformLocation | null;

  private margins: XyPlotMargins;
  private series: readonly XySeriesSpec[] = [];
  private xScale: XyScaleMode;
  private yScale: XyScaleMode;
  private domain: XyDomain = { xMin: 0, xMax: 1, yMin: 0, yMax: 1 };
  private customDomain: XyDomain | null = null;
  private xLabel: string;
  private yLabel: string;
  private title: string;
  private showLegend: boolean;
  private selectedRows: ReadonlySet<number> = new Set();
  private hoveredPoint: XyHitPoint | null = null;
  private brushRect: XyBrushRect | null = null;

  constructor(
    private readonly manager: ContextManager,
    options: XyPlotPaneOptions = {},
  ) {
    this.id = options.id ?? "xy-plot";
    this.rect = options.rect ?? { x: 0, y: 0, width: 640, height: 360 };
    this.background = options.background ?? [0.067, 0.082, 0.11, 1.0];
    this.margins = { ...DEFAULT_XY_MARGINS, ...options.margins };
    this.xScale = options.xScale ?? "linear";
    this.yScale = options.yScale ?? "linear";
    this.xLabel = options.xLabel ?? "X";
    this.yLabel = options.yLabel ?? "Y";
    this.title = options.title ?? "";
    this.showLegend = options.showLegend ?? true;

    const { gl } = manager;
    this.segProgram = manager.program("spex.xy.segments", XY_SEGMENT_VERTEX_SHADER, XY_SEGMENT_FRAGMENT_SHADER);
    this.ptProgram = manager.program("spex.xy.points", XY_POINT_VERTEX_SHADER, XY_POINT_FRAGMENT_SHADER);

    this.uSegPlotSize = gl.getUniformLocation(this.segProgram, "u_plotSize");
    this.uSegHalfWidth = gl.getUniformLocation(this.segProgram, "u_halfWidth");
    this.uSegColor = gl.getUniformLocation(this.segProgram, "u_color");

    this.uPtPlotSize = gl.getUniformLocation(this.ptProgram, "u_plotSize");
    this.uPtRadius = gl.getUniformLocation(this.ptProgram, "u_radiusPx");
    this.uPtColor = gl.getUniformLocation(this.ptProgram, "u_color");
    this.uPtSelColor = gl.getUniformLocation(this.ptProgram, "u_selectedColor");
    this.uPtHovColor = gl.getUniformLocation(this.ptProgram, "u_hoverColor");

    // Segment VAO: interleaved [x0, y0, x1, y1] per instance.
    this.segVao = gl.createVertexArray();
    this.segBuf = gl.createBuffer();
    gl.bindVertexArray(this.segVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    // Point VAO: separate pos (vec2) and flags (float) buffers per instance.
    this.ptVao = gl.createVertexArray();
    this.ptPosBuf = gl.createBuffer();
    this.ptFlagBuf = gl.createBuffer();
    gl.bindVertexArray(this.ptVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ptPosBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ptFlagBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  /** Inner plotting rectangle in canvas CSS pixels. */
  plotRect(): PaneRect {
    return {
      x: this.rect.x + this.margins.left,
      y: this.rect.y + this.margins.top,
      width: Math.max(1, this.rect.width - this.margins.left - this.margins.right),
      height: Math.max(1, this.rect.height - this.margins.top - this.margins.bottom),
    };
  }

  getDomain(): XyDomain {
    return { ...this.domain };
  }

  setSeries(series: readonly XySeriesSpec[], preserveZoom = false): void {
    this.series = series;
    if (!preserveZoom || !this.customDomain) {
      this.customDomain = null;
      this.domain = autoDomain(series, this.xScale, this.yScale);
    }
    this.manager.requestRender();
  }

  setScales(xScale: XyScaleMode, yScale: XyScaleMode): void {
    this.xScale = xScale;
    this.yScale = yScale;
    this.customDomain = null;
    this.domain = autoDomain(this.series, this.xScale, this.yScale);
    this.manager.requestRender();
  }

  setDomain(domain: XyDomain): void {
    this.customDomain = { ...domain };
    this.domain = { ...domain };
    this.manager.requestRender();
  }

  resetZoom(): void {
    this.customDomain = null;
    this.domain = autoDomain(this.series, this.xScale, this.yScale);
    this.manager.requestRender();
  }

  setAxisLabels(xLabel: string, yLabel: string): void {
    this.xLabel = xLabel;
    this.yLabel = yLabel;
    this.manager.requestRender();
  }

  setTitle(title: string): void {
    this.title = title;
    this.manager.requestRender();
  }

  setSelectedRows(rows: ReadonlySet<number>): void {
    this.selectedRows = rows;
    this.manager.requestRender();
  }

  setHoveredPoint(hit: XyHitPoint | null): void {
    this.hoveredPoint = hit;
    this.manager.requestRender();
  }

  setBrushRect(rect: XyBrushRect | null): void {
    this.brushRect = rect;
    this.manager.requestRender();
  }

  pointToScreen(x: number, y: number): { x: number; y: number } | null {
    const nx = dataToNorm(x, this.domain.xMin, this.domain.xMax, this.xScale);
    const ny = dataToNorm(y, this.domain.yMin, this.domain.yMax, this.yScale);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
      return null;
    }
    const p = this.plotRect();
    return { x: p.x + nx * p.width, y: p.y + (1 - ny) * p.height };
  }

  hitTest(cssX: number, cssY: number, maxDistPx = 10): XyHitPoint | null {
    return hitTestSeries(this.series, this.plotRect(), this.domain, this.xScale, this.yScale, cssX, cssY, maxDistPx);
  }

  rowsInScreenRect(x0: number, y0: number, x1: number, y1: number): number[] {
    return selectRowsInRect(this.series, this.plotRect(), this.domain, this.xScale, this.yScale, { x0, y0, x1, y1 });
  }

  screenRectToDomain(x0: number, y0: number, x1: number, y1: number): XyDomain | null {
    const p = this.plotRect();
    const rx0 = Math.max(p.x, Math.min(x0, x1));
    const rx1 = Math.min(p.x + p.width, Math.max(x0, x1));
    const ry0 = Math.max(p.y, Math.min(y0, y1));
    const ry1 = Math.min(p.y + p.height, Math.max(y0, y1));
    if (rx1 - rx0 < 4 || ry1 - ry0 < 4) {
      return null;
    }
    const nx0 = (rx0 - p.x) / p.width;
    const nx1 = (rx1 - p.x) / p.width;
    const ny0 = 1 - (ry1 - p.y) / p.height;
    const ny1 = 1 - (ry0 - p.y) / p.height;
    const xMin = normToData(nx0, this.domain.xMin, this.domain.xMax, this.xScale);
    const xMax = normToData(nx1, this.domain.xMin, this.domain.xMax, this.xScale);
    const yMin = normToData(ny0, this.domain.yMin, this.domain.yMax, this.yScale);
    const yMax = normToData(ny1, this.domain.yMin, this.domain.yMax, this.yScale);
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || !Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      return null;
    }
    if (xMax <= xMin || yMax <= yMin) {
      return null;
    }
    return { xMin, xMax, yMin, yMax };
  }

  render(ctx: PaneRenderContext): void {
    const { gl } = ctx;
    const plot = this.plotRect();
    const innerDevice = paneToDevice(plot, gl.drawingBufferHeight, ctx.devicePixelRatio);
    if (innerDevice.width <= 0 || innerDevice.height <= 0) {
      return;
    }

    // Scissor & viewport strictly to the inner plot rectangle so points/lines clip cleanly.
    gl.viewport(innerDevice.x, innerDevice.y, innerDevice.width, innerDevice.height);
    gl.scissor(innerDevice.x, innerDevice.y, innerDevice.width, innerDevice.height);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    for (const s of this.series) {
      if (s.visible === false) {
        continue;
      }
      const n = Math.min(s.x.length, s.y.length);
      if (n === 0) {
        continue;
      }

      // 1. Error bars (drawn behind lines and points).
      if (s.yError && s.yError.length > 0) {
        const segs: number[] = [];
        const capHalf = 3.5;
        for (let i = 0; i < n; i++) {
          const xv = s.x[i]!;
          const yv = s.y[i]!;
          const err = i < s.yError.length ? s.yError[i]! : 0;
          if (!Number.isFinite(err) || err <= 0) {
            continue;
          }
          const nx = dataToNorm(xv, this.domain.xMin, this.domain.xMax, this.xScale);
          const nyLo = dataToNorm(
            this.yScale === "log" ? Math.max(this.domain.yMin * 0.5, yv - err) : yv - err,
            this.domain.yMin,
            this.domain.yMax,
            this.yScale,
          );
          const nyHi = dataToNorm(yv + err, this.domain.yMin, this.domain.yMax, this.yScale);
          if (!Number.isFinite(nx) || !Number.isFinite(nyLo) || !Number.isFinite(nyHi)) {
            continue;
          }
          const px = nx * plot.width;
          const pyLo = (1 - nyLo) * plot.height;
          const pyHi = (1 - nyHi) * plot.height;
          // Stem + top & bottom caps
          segs.push(px, pyLo, px, pyHi);
          segs.push(px - capHalf, pyLo, px + capHalf, pyLo);
          segs.push(px - capHalf, pyHi, px + capHalf, pyHi);
        }
        if (segs.length > 0) {
          this.drawSegments(gl, plot, new Float32Array(segs), 0.7, [s.color[0], s.color[1], s.color[2], s.color[3] * 0.85]);
        }
      }

      // 2. Polyline segments.
      if (s.mode === "line" || s.mode === "scatter+line") {
        const segs: number[] = [];
        let prevX = Number.NaN;
        let prevY = Number.NaN;
        for (let i = 0; i < n; i++) {
          const nx = dataToNorm(s.x[i]!, this.domain.xMin, this.domain.xMax, this.xScale);
          const ny = dataToNorm(s.y[i]!, this.domain.yMin, this.domain.yMax, this.yScale);
          if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
            prevX = Number.NaN;
            prevY = Number.NaN;
            continue;
          }
          const px = nx * plot.width;
          const py = (1 - ny) * plot.height;
          if (Number.isFinite(prevX) && Number.isFinite(prevY)) {
            segs.push(prevX, prevY, px, py);
          }
          prevX = px;
          prevY = py;
        }
        if (segs.length > 0) {
          this.drawSegments(gl, plot, new Float32Array(segs), (s.lineWidthPx ?? 1.6) * 0.5, s.color);
        }
      }

      // 3. Scatter markers.
      if (s.mode === "scatter" || s.mode === "scatter+line") {
        const pos: number[] = [];
        const flags: number[] = [];
        for (let i = 0; i < n; i++) {
          const nx = dataToNorm(s.x[i]!, this.domain.xMin, this.domain.xMax, this.xScale);
          const ny = dataToNorm(s.y[i]!, this.domain.yMin, this.domain.yMax, this.yScale);
          if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
            continue;
          }
          pos.push(nx * plot.width, (1 - ny) * plot.height);
          const rowIndex = s.rowIndices && i < s.rowIndices.length ? s.rowIndices[i]! : i;
          let f = 0;
          if (!s.isOverlay && this.selectedRows.has(rowIndex)) {
            f |= 1;
          }
          if (this.hoveredPoint && this.hoveredPoint.seriesId === s.id && this.hoveredPoint.pointIndex === i) {
            f |= 2;
          }
          flags.push(f);
        }
        if (pos.length > 0) {
          this.drawPoints(gl, plot, new Float32Array(pos), new Float32Array(flags), s.pointRadiusPx ?? 4.2, s.color);
        }
      }
    }

    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  /** Draws axes, ticks, gridlines, legend, brush box, and hover badge on a 2D HUD canvas. */
  drawHud(ctx: CanvasRenderingContext2D): void {
    const plot = this.plotRect();
    const xTicks = xyTicks(this.domain.xMin, this.domain.xMax, this.xScale, 6);
    const yTicks = xyTicks(this.domain.yMin, this.domain.yMax, this.yScale, 5);

    ctx.save();
    ctx.font = "11px system-ui, sans-serif";

    // Subtle gridlines inside plot rect
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const t of xTicks) {
      const x = Math.round(plot.x + t.norm * plot.width) + 0.5;
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.height);
    }
    for (const t of yTicks) {
      const y = Math.round(plot.y + (1 - t.norm) * plot.height) + 0.5;
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.width, y);
    }
    ctx.stroke();

    // Plot border
    ctx.strokeStyle = "#484f58";
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(plot.x) + 0.5, Math.round(plot.y) + 0.5, Math.round(plot.width), Math.round(plot.height));

    // X ticks & labels
    ctx.fillStyle = "#c9d1d9";
    ctx.strokeStyle = "#8b949e";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const t of xTicks) {
      const x = plot.x + t.norm * plot.width;
      ctx.beginPath();
      ctx.moveTo(x, plot.y + plot.height);
      ctx.lineTo(x, plot.y + plot.height + 5);
      ctx.stroke();
      ctx.fillText(t.label, x, plot.y + plot.height + 7);
    }

    // Y ticks & labels
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const t of yTicks) {
      const y = plot.y + (1 - t.norm) * plot.height;
      ctx.beginPath();
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x - 5, y);
      ctx.stroke();
      ctx.fillText(t.label, plot.x - 8, y);
    }

    // Axis titles
    ctx.fillStyle = "#d8dee9";
    ctx.font = "12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const xTitle = this.xScale === "log" ? `${this.xLabel} (log)` : this.xLabel;
    ctx.fillText(xTitle, plot.x + plot.width / 2, this.rect.y + this.rect.height - 4);

    ctx.save();
    ctx.translate(this.rect.x + 14, plot.y + plot.height / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const yTitle = this.yScale === "log" ? `${this.yLabel} (log)` : this.yLabel;
    ctx.fillText(yTitle, 0, 0);
    ctx.restore();

    if (this.title) {
      ctx.fillStyle = "#d8dee9";
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(this.title, plot.x, this.rect.y + 4);
    }

    // Legend (top-right inside plot)
    const visibleSeries = this.series.filter((s) => s.visible !== false);
    if (this.showLegend && visibleSeries.length > 0) {
      ctx.font = "11px system-ui, sans-serif";
      let maxW = 0;
      for (const s of visibleSeries) {
        maxW = Math.max(maxW, ctx.measureText(s.label).width);
      }
      const boxW = maxW + 30;
      const rowH = 16;
      const boxH = visibleSeries.length * rowH + 8;
      const bx = plot.x + plot.width - boxW - 8;
      const by = plot.y + 8;
      ctx.fillStyle = "rgba(17, 21, 28, 0.84)";
      ctx.strokeStyle = "#30363d";
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx + 0.5, by + 0.5, boxW, boxH);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      for (let i = 0; i < visibleSeries.length; i++) {
        const s = visibleSeries[i]!;
        const cy = by + 4 + i * rowH + rowH / 2;
        ctx.fillStyle = rgbaToHex(s.color);
        if (s.mode === "line") {
          ctx.fillRect(bx + 6, cy - 1, 12, 2);
        } else {
          ctx.beginPath();
          ctx.arc(bx + 12, cy, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "#d8dee9";
        ctx.fillText(s.label, bx + 22, cy);
      }
    }

    // Active brush box
    if (this.brushRect) {
      const bx = Math.min(this.brushRect.x0, this.brushRect.x1);
      const by = Math.min(this.brushRect.y0, this.brushRect.y1);
      const bw = Math.abs(this.brushRect.x1 - this.brushRect.x0);
      const bh = Math.abs(this.brushRect.y1 - this.brushRect.y0);
      ctx.fillStyle = "rgba(88, 166, 255, 0.18)";
      ctx.strokeStyle = "#58a6ff";
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeRect(bx + 0.5, by + 0.5, bw, bh);
    }

    // Hover tooltip badge
    if (this.hoveredPoint) {
      const h = this.hoveredPoint;
      const errTxt = h.yError !== undefined ? ` ± ${h.yError.toPrecision(3)}` : "";
      const txt = `${h.seriesLabel} [row ${h.rowIndex + 1}]: (${h.x.toPrecision(4)}, ${h.y.toPrecision(4)}${errTxt})`;
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(txt).width + 12;
      const th = 20;
      const tx = Math.min(plot.x + plot.width - tw - 4, Math.max(plot.x + 4, h.screenX + 10));
      const ty = Math.max(plot.y + 4, h.screenY - th - 8);
      ctx.fillStyle = "rgba(22, 27, 34, 0.92)";
      ctx.strokeStyle = "#58a6ff";
      ctx.fillRect(tx, ty, tw, th);
      ctx.strokeRect(tx + 0.5, ty + 0.5, tw, th);
      ctx.fillStyle = "#f0f6fc";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(txt, tx + 6, ty + th / 2);
    }

    ctx.restore();
  }

  /** Builds a self-contained XY scene for VectorExporter (SVG/PDF/EPS). */
  toExportScene(opts: Partial<Omit<XyVectorExportScene, "kind">> = {}): XyVectorExportScene {
    const exportedSeries: XyVectorExportSeries[] = this.series
      .filter((s) => s.visible !== false)
      .map((s) => {
        const n = Math.min(s.x.length, s.y.length);
        const selectedMask = new Uint8Array(n);
        if (!s.isOverlay && this.selectedRows.size > 0) {
          for (let i = 0; i < n; i++) {
            const r = s.rowIndices && i < s.rowIndices.length ? s.rowIndices[i]! : i;
            if (this.selectedRows.has(r)) {
              selectedMask[i] = 1;
            }
          }
        }
        return {
          id: s.id,
          label: s.label,
          x: s.x,
          y: s.y,
          ...(s.yError ? { yError: s.yError } : {}),
          mode: s.mode,
          color: rgbaToHex(s.color),
          ...(s.pointRadiusPx !== undefined ? { pointRadiusPt: s.pointRadiusPx } : {}),
          ...(s.lineWidthPx !== undefined ? { lineWidthPt: s.lineWidthPx } : {}),
          selectedMask,
        };
      });
    return {
      kind: "xy",
      widthPt: opts.widthPt ?? Math.max(320, Math.round(this.rect.width)),
      heightPt: opts.heightPt ?? Math.max(220, Math.round(this.rect.height)),
      background: opts.background ?? "#ffffff",
      foreground: opts.foreground ?? "#111827",
      domain: opts.domain ?? this.getDomain(),
      xScale: opts.xScale ?? this.xScale,
      yScale: opts.yScale ?? this.yScale,
      axisLabels: opts.axisLabels ?? [this.xLabel, this.yLabel],
      ...(opts.title !== undefined ? { title: opts.title } : this.title ? { title: this.title } : {}),
      showLegend: opts.showLegend ?? this.showLegend,
      series: opts.series ?? exportedSeries,
      ...(opts.margins ? { margins: opts.margins } : {}),
      ...(opts.lineWidth !== undefined ? { lineWidth: opts.lineWidth } : {}),
      ...(opts.fontSize !== undefined ? { fontSize: opts.fontSize } : {}),
      ...(opts.fontFamily !== undefined ? { fontFamily: opts.fontFamily } : {}),
    };
  }

  dispose(): void {
    const { gl } = this.manager;
    gl.deleteBuffer(this.segBuf);
    gl.deleteVertexArray(this.segVao);
    gl.deleteBuffer(this.ptPosBuf);
    gl.deleteBuffer(this.ptFlagBuf);
    gl.deleteVertexArray(this.ptVao);
  }

  private drawSegments(gl: WebGL2RenderingContext, plot: PaneRect, data: Float32Array, halfWidth: number, color: Rgba): void {
    gl.useProgram(this.segProgram);
    gl.uniform2f(this.uSegPlotSize, plot.width, plot.height);
    gl.uniform1f(this.uSegHalfWidth, halfWidth);
    gl.uniform4fv(this.uSegColor, color);
    gl.bindVertexArray(this.segVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, data.length / 4);
  }

  private drawPoints(
    gl: WebGL2RenderingContext,
    plot: PaneRect,
    positions: Float32Array,
    flags: Float32Array,
    radiusPx: number,
    color: Rgba,
  ): void {
    gl.useProgram(this.ptProgram);
    gl.uniform2f(this.uPtPlotSize, plot.width, plot.height);
    gl.uniform1f(this.uPtRadius, radiusPx);
    gl.uniform4fv(this.uPtColor, color);
    gl.uniform4fv(this.uPtSelColor, SELECTED_COLOR);
    gl.uniform4fv(this.uPtHovColor, HOVER_COLOR);
    gl.bindVertexArray(this.ptVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ptPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ptFlagBuf);
    gl.bufferData(gl.ARRAY_BUFFER, flags, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, flags.length);
  }
}
