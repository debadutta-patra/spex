// HudOverlay2D: crisp Canvas 2D overlay above a WebGL pane.
//
// Draws the plot frame, ticks and labels in each axis's unit (pts, Hz, ppm) (following the camera), a
// crosshair, a phasing pivot line with a drag handle, and the rubber-band zoom
// box. All inputs are imperative setters that request one animation frame.
//
// Coordinates: the HUD canvas covers the plot plus its margins. "HUD
// coordinates" are CSS pixels from the HUD canvas's top-left corner; the
// camera's screen coordinates are relative to the plot rect inside it.

import { type AxisUnit, axisTicksInRange, niceTickStep, ppmToPoint, tickDecimals, unitText } from "./axis";
import type { Camera2D } from "./camera";

export interface HudMargins {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface HudStyle {
  font: string;
  textColor: string;
  frameColor: string;
  tickColor: string;
  crosshairColor: string;
  pivotColor: string;
  rubberBandColor: string;
  tickLength: number;
  approxTicks: number;
}

export const DEFAULT_HUD_STYLE: HudStyle = {
  font: "11px sans-serif",
  textColor: "#c9d1d9",
  frameColor: "#5b6573",
  tickColor: "#8b949e",
  crosshairColor: "rgba(230, 237, 243, 0.75)",
  pivotColor: "#3fb950",
  rubberBandColor: "#e6edf3",
  tickLength: 6,
  approxTicks: 6,
};

export interface HudOptions {
  margins?: Partial<HudMargins>;
  style?: Partial<HudStyle>;
  /** Axis titles, e.g. ["HN", "N15"]; the unit is appended. */
  labels?: [string, string];
  /** Units of the X and Y ticks; ppm by default. */
  units?: [AxisUnit, AxisUnit];
}

/** Which axis the pivot line marks: X draws a vertical line, Y a horizontal one. */
export type PivotAxis = "x" | "y";

/** Number formatting so every tick label has the same, minimal decimals. */
export function formatTick(value: number, step: number): string {
  return value.toFixed(tickDecimals(step));
}

export class HudOverlay2D {
  private readonly ctx: CanvasRenderingContext2D;
  private margins: HudMargins;
  private style: HudStyle;
  private labels: [string, string] | null;
  private units: [AxisUnit, AxisUnit];
  private cursor: { x: number; y: number } | null = null;
  private pivot: { axis: PivotAxis; ppm: number } | null = null;
  private rubberBand: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private dpr = 1;
  private frameRequest: number | null = null;
  private disposed = false;
  private readonly unsubscribe: () => void;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly camera: Camera2D,
    options: HudOptions = {},
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D is not available");
    }
    this.ctx = ctx;
    this.margins = { left: 64, right: 16, top: 12, bottom: 44, ...options.margins };
    this.style = { ...DEFAULT_HUD_STYLE, ...options.style };
    this.labels = options.labels ?? null;
    this.units = options.units ?? ["ppm", "ppm"];
    this.unsubscribe = camera.subscribe(() => this.requestRender());
  }

  /** The plot area in HUD coordinates; size the camera (and GL pane) to this. */
  plotRect(): { x: number; y: number; width: number; height: number } {
    const m = this.margins;
    return {
      x: m.left,
      y: m.top,
      width: Math.max(1, this.canvas.clientWidth - m.left - m.right),
      height: Math.max(1, this.canvas.clientHeight - m.top - m.bottom),
    };
  }

  /** HUD coordinates to camera screen coordinates (relative to the plot). */
  toPlot(hx: number, hy: number): { x: number; y: number } {
    return { x: hx - this.margins.left, y: hy - this.margins.top };
  }

  setLabels(labels: [string, string] | null): void {
    this.labels = labels;
    this.requestRender();
  }

  /** Units of the X and Y ticks and titles. */
  setUnits(units: [AxisUnit, AxisUnit]): void {
    if (units[0] !== this.units[0] || units[1] !== this.units[1]) {
      this.units = [units[0], units[1]];
      this.requestRender();
    }
  }

  getUnits(): [AxisUnit, AxisUnit] {
    return [this.units[0], this.units[1]];
  }

  setStyle(style: Partial<HudStyle>): void {
    this.style = { ...this.style, ...style };
    this.requestRender();
  }

  /** Crosshair position in plot coordinates, or null to hide it. */
  setCursor(cursor: { x: number; y: number } | null): void {
    this.cursor = cursor ? { ...cursor } : null;
    this.requestRender();
  }

  /** Phasing pivot (ppm on `axis`), or null to hide it. */
  setPivot(pivot: { axis: PivotAxis; ppm: number } | null): void {
    this.pivot = pivot ? { ...pivot } : null;
    this.requestRender();
  }

  /** Pivot line position in plot coordinates (x for an X pivot, y for Y), or null. */
  pivotPosition(): number | null {
    const axes = this.camera.calibration;
    if (!this.pivot || !axes) {
      return null;
    }
    if (this.pivot.axis === "x") {
      return this.camera.pointToScreen(ppmToPoint(this.pivot.ppm, axes[0]), 0).x;
    }
    return this.camera.pointToScreen(0, ppmToPoint(this.pivot.ppm, axes[1])).y;
  }

  /** Whether a plot-coordinate position is within `tolerance` px of the pivot line. */
  hitPivot(px: number, py: number, tolerance = 4): boolean {
    const at = this.pivotPosition();
    if (at === null || !this.pivot) {
      return false;
    }
    return Math.abs((this.pivot.axis === "x" ? px : py) - at) <= tolerance;
  }

  /** Moves the pivot to a plot-coordinate position (drag handling). */
  dragPivotTo(px: number, py: number): void {
    if (!this.pivot || !this.camera.calibration) {
      return;
    }
    const ppm = this.camera.screenToPpm(px, py);
    this.setPivot({ axis: this.pivot.axis, ppm: this.pivot.axis === "x" ? ppm.x : ppm.y });
  }

  getPivot(): { axis: PivotAxis; ppm: number } | null {
    return this.pivot ? { ...this.pivot } : null;
  }

  /** Rubber-band box corners in plot coordinates, or null to hide it. */
  setRubberBand(box: { x0: number; y0: number; x1: number; y1: number } | null): void {
    this.rubberBand = box ? { ...box } : null;
    this.requestRender();
  }

  resize(devicePixelRatio = globalThis.devicePixelRatio || 1): void {
    this.dpr = devicePixelRatio;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * devicePixelRatio));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * devicePixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.requestRender();
  }

  requestRender(): void {
    if (this.frameRequest !== null || this.disposed) {
      return;
    }
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = null;
      this.render();
    });
  }

  render(): void {
    if (this.disposed) {
      return;
    }
    if (this.frameRequest !== null) {
      cancelAnimationFrame(this.frameRequest);
      this.frameRequest = null;
    }
    const { ctx, style } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
    const plot = this.plotRect();
    ctx.font = style.font;
    ctx.lineWidth = 1;

    // Frame (half-pixel offsets keep 1px lines crisp).
    ctx.strokeStyle = style.frameColor;
    ctx.strokeRect(plot.x - 0.5, plot.y - 0.5, plot.width + 1, plot.height + 1);

    if (this.camera.calibration) {
      this.drawTicks(plot);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width, plot.height);
    ctx.clip();
    this.drawPivot(plot);
    this.drawCrosshair(plot);
    this.drawRubberBand(plot);
    ctx.restore();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    if (this.frameRequest !== null) {
      cancelAnimationFrame(this.frameRequest);
    }
  }

  private drawTicks(plot: { x: number; y: number; width: number; height: number }): void {
    const { ctx, style, camera } = this;
    const axes = camera.calibration;
    if (!axes) {
      return;
    }
    const view = camera.view;
    const bottom = plot.y + plot.height;
    ctx.strokeStyle = style.tickColor;
    ctx.fillStyle = style.textColor;

    // X: ppm and Hz fall left to right (high ppm at the left); points rise.
    const [xUnit, yUnit] = this.units;
    const xTicks = axisTicksInRange(axes[0], view.x0, view.x1, style.approxTicks, xUnit);
    const xStep = xTicks.length > 1 ? Math.abs(xTicks[1]!.value - xTicks[0]!.value) : niceTickStep(1, 1);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.beginPath();
    for (const t of xTicks) {
      const x = Math.round(plot.x + t.fraction * plot.width) + 0.5;
      ctx.moveTo(x, bottom);
      ctx.lineTo(x, bottom + style.tickLength);
    }
    ctx.stroke();
    for (const t of xTicks) {
      ctx.fillText(formatTick(t.value, xStep), plot.x + t.fraction * plot.width, bottom + style.tickLength + 2);
    }

    // Y: fraction is measured from the bottom (high ppm, or point 1, at the bottom).
    const yTicks = axisTicksInRange(axes[1], view.y0, view.y1, style.approxTicks, yUnit);
    const yStep = yTicks.length > 1 ? Math.abs(yTicks[1]!.value - yTicks[0]!.value) : niceTickStep(1, 1);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.beginPath();
    for (const t of yTicks) {
      const y = Math.round(bottom - t.fraction * plot.height) + 0.5;
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x - style.tickLength, y);
    }
    ctx.stroke();
    for (const t of yTicks) {
      ctx.fillText(formatTick(t.value, yStep), plot.x - style.tickLength - 3, bottom - t.fraction * plot.height);
    }

    if (this.labels) {
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${this.labels[0]} (${unitText(xUnit)})`, plot.x + plot.width / 2, this.canvas.clientHeight - 2);
      ctx.save();
      ctx.translate(12, plot.y + plot.height / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textBaseline = "middle";
      ctx.fillText(`${this.labels[1]} (${unitText(yUnit)})`, 0, 0);
      ctx.restore();
    }
  }

  private drawCrosshair(plot: { x: number; y: number; width: number; height: number }): void {
    if (!this.cursor) {
      return;
    }
    const { ctx } = this;
    const x = Math.round(plot.x + this.cursor.x) + 0.5;
    const y = Math.round(plot.y + this.cursor.y) + 0.5;
    ctx.strokeStyle = this.style.crosshairColor;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.width, y);
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.height);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawPivot(plot: { x: number; y: number; width: number; height: number }): void {
    const at = this.pivotPosition();
    if (at === null || !this.pivot) {
      return;
    }
    const { ctx } = this;
    ctx.strokeStyle = this.style.pivotColor;
    ctx.fillStyle = this.style.pivotColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (this.pivot.axis === "x") {
      const x = plot.x + at;
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.height);
      ctx.stroke();
      // Drag handle: a small triangle at the top edge.
      ctx.beginPath();
      ctx.moveTo(x - 5, plot.y);
      ctx.lineTo(x + 5, plot.y);
      ctx.lineTo(x, plot.y + 8);
    } else {
      const y = plot.y + at;
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.width, y);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(plot.x + plot.width, y - 5);
      ctx.lineTo(plot.x + plot.width, y + 5);
      ctx.lineTo(plot.x + plot.width - 8, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 1;
  }

  private drawRubberBand(plot: { x: number; y: number; width: number; height: number }): void {
    const box = this.rubberBand;
    if (!box) {
      return;
    }
    const { ctx } = this;
    const x = Math.round(plot.x + Math.min(box.x0, box.x1)) + 0.5;
    const y = Math.round(plot.y + Math.min(box.y0, box.y1)) + 0.5;
    const w = Math.round(Math.abs(box.x1 - box.x0));
    const h = Math.round(Math.abs(box.y1 - box.y0));
    ctx.fillStyle = "rgba(230, 237, 243, 0.08)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = this.style.rubberBandColor;
    ctx.setLineDash([5, 3]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  }
}
