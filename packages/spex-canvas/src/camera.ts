// Camera2D: the visible window of a 2D plane, in point coordinates.
//
// Point coordinates are fractional point indices: point i's cell spans
// [i - 0.5, i + 0.5], so a whole axis of N points is [-0.5, N - 0.5]. Index 0
// is the highest ppm (AGENTS.md invariant 3), and the camera always keeps
// x0 < x1 and y0 < y1 with x0 at the left edge and y0 at the bottom edge of
// the pane. High ppm therefore lands at the left of X and the bottom of Y by
// construction; nothing downstream flips an axis.
//
// Screen coordinates are CSS pixels from the pane's top-left corner, so screen
// y grows downwards while point y grows upwards.
//
// The camera is plain imperative state: every mutation notifies listeners
// synchronously (which typically call requestRender), never React.

import { type AxisCalibration, pointToPpm, ppmToPoint } from "./axis";

/** A visible window in point coordinates: x0 at the left, y0 at the bottom. */
export interface ViewRect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface Camera2DOptions {
  /** Smallest visible span, in points, on each axis. Default 2. */
  minSpan?: number;
  /** Keep the view inside the data (and no wider than it). Default true. */
  clampToData?: boolean;
  /** Deepest zoom history kept. Default 64. */
  maxHistory?: number;
}

export type CameraListener = (camera: Camera2D) => void;

/** Whole-axis extent of `size` points: [-0.5, size - 0.5]. */
export function fullExtent(size: number): [number, number] {
  return [-0.5, size - 0.5];
}

export class Camera2D {
  private nx = 1;
  private ny = 1;
  private axes: [AxisCalibration, AxisCalibration] | null = null;
  private width = 1;
  private height = 1;
  private rect: ViewRect = { x0: -0.5, x1: 0.5, y0: -0.5, y1: 0.5 };
  private readonly history: ViewRect[] = [];
  private aspectLocked = false;
  private readonly listeners = new Set<CameraListener>();
  private readonly minSpan: number;
  private readonly clampToData: boolean;
  private readonly maxHistory: number;
  /** Reused uniform buffer: (x0, y0, x1, y1). */
  private readonly uniform = new Float32Array(4);

  constructor(options: Camera2DOptions = {}) {
    this.minSpan = options.minSpan ?? 2;
    this.clampToData = options.clampToData ?? true;
    this.maxHistory = options.maxHistory ?? 64;
  }

  // ---- configuration ----

  /**
   * Sets the plane size (and optionally its calibration, for ppm methods and
   * the physical aspect lock). A size change resets the view and history.
   */
  setData(nx: number, ny: number, axes: [AxisCalibration, AxisCalibration] | null = null): void {
    const resized = nx !== this.nx || ny !== this.ny;
    this.nx = Math.max(1, nx);
    this.ny = Math.max(1, ny);
    this.axes = axes;
    if (resized) {
      this.history.length = 0;
      this.rect = this.normalize(this.dataBounds);
    } else {
      this.rect = this.normalize(this.rect);
    }
    this.emit();
  }

  /** Sets the pane size in CSS pixels. */
  setViewport(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.rect = this.normalize(this.rect);
    this.emit();
  }

  get viewportSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  get dataSize(): { nx: number; ny: number } {
    return { nx: this.nx, ny: this.ny };
  }

  get calibration(): [AxisCalibration, AxisCalibration] | null {
    return this.axes;
  }

  /** The whole plane in point coordinates. */
  get dataBounds(): ViewRect {
    const [x0, x1] = fullExtent(this.nx);
    const [y0, y1] = fullExtent(this.ny);
    return { x0, x1, y0, y1 };
  }

  /** The current visible window (a copy). */
  get view(): ViewRect {
    return { ...this.rect };
  }

  /** `(x0, y0, x1, y1)` for a `vec4` uniform. The same array every call. */
  viewUniform(): Float32Array {
    const u = this.uniform;
    u[0] = this.rect.x0;
    u[1] = this.rect.y0;
    u[2] = this.rect.x1;
    u[3] = this.rect.y1;
    return u;
  }

  subscribe(listener: CameraListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- coordinate mapping ----

  screenToPoint(sx: number, sy: number): { x: number; y: number } {
    const r = this.rect;
    return {
      x: r.x0 + (sx / this.width) * (r.x1 - r.x0),
      y: r.y0 + ((this.height - sy) / this.height) * (r.y1 - r.y0),
    };
  }

  pointToScreen(x: number, y: number): { x: number; y: number } {
    const r = this.rect;
    return {
      x: ((x - r.x0) / (r.x1 - r.x0)) * this.width,
      y: this.height - ((y - r.y0) / (r.y1 - r.y0)) * this.height,
    };
  }

  /** ppm under a screen position. Needs calibration from {@link setData}. */
  screenToPpm(sx: number, sy: number): { x: number; y: number } {
    const [ax, ay] = this.requireAxes();
    const p = this.screenToPoint(sx, sy);
    return { x: pointToPpm(p.x, ax), y: pointToPpm(p.y, ay) };
  }

  /** Screen position of a ppm pair. Needs calibration from {@link setData}. */
  ppmToScreen(xPpm: number, yPpm: number): { x: number; y: number } {
    const [ax, ay] = this.requireAxes();
    return this.pointToScreen(ppmToPoint(xPpm, ax), ppmToPoint(yPpm, ay));
  }

  /** ppm at the four pane edges. Left and bottom are the high-ppm ends. */
  visiblePpm(): { left: number; right: number; bottom: number; top: number } {
    const [ax, ay] = this.requireAxes();
    const r = this.rect;
    return {
      left: pointToPpm(r.x0, ax),
      right: pointToPpm(r.x1, ax),
      bottom: pointToPpm(r.y0, ay),
      top: pointToPpm(r.y1, ay),
    };
  }

  // ---- navigation ----

  /** Shows `rect` (clamped to the limits). With `record`, the old view goes on the history stack. */
  setView(rect: ViewRect, { record = false }: { record?: boolean } = {}): void {
    const next = this.normalize(rect);
    if (record && !sameRect(next, this.rect)) {
      this.pushHistory();
    }
    this.rect = next;
    this.emit();
  }

  /** Full view (nmrDraw `f`); recorded in the history. */
  fullView(): void {
    this.setView(this.dataBounds, { record: true });
  }

  /**
   * Rubber-band zoom to the box between two screen corners (any order).
   * Boxes smaller than `minPixels` on either side are treated as a click and
   * ignored. Returns whether the view changed. Recorded in the history.
   */
  zoomToRect(sx0: number, sy0: number, sx1: number, sy1: number, minPixels = 3): boolean {
    if (Math.abs(sx1 - sx0) < minPixels || Math.abs(sy1 - sy0) < minPixels) {
      return false;
    }
    const a = this.screenToPoint(Math.min(sx0, sx1), Math.max(sy0, sy1));
    const b = this.screenToPoint(Math.max(sx0, sx1), Math.min(sy0, sy1));
    const before = this.rect;
    this.setView({ x0: a.x, x1: b.x, y0: a.y, y1: b.y }, { record: true });
    return !sameRect(before, this.rect);
  }

  /**
   * Zooms by `factor` (> 1 zooms in) keeping the point under (sx, sy) fixed.
   * Continuous (wheel) zoom is not recorded in the history.
   */
  zoomAt(sx: number, sy: number, factor: number): void {
    if (!(factor > 0)) {
      return;
    }
    const p = this.screenToPoint(sx, sy);
    const r = this.rect;
    this.setView({
      x0: p.x - (p.x - r.x0) / factor,
      x1: p.x + (r.x1 - p.x) / factor,
      y0: p.y - (p.y - r.y0) / factor,
      y1: p.y + (r.y1 - p.y) / factor,
    });
  }

  /** Drags the content by (dx, dy) screen pixels, so it follows the pointer. */
  panBy(dx: number, dy: number): void {
    const r = this.rect;
    const ux = (r.x1 - r.x0) / this.width;
    const uy = (r.y1 - r.y0) / this.height;
    this.setView({ x0: r.x0 - dx * ux, x1: r.x1 - dx * ux, y0: r.y0 + dy * uy, y1: r.y1 + dy * uy });
  }

  /** Number of views on the zoom history stack. */
  get historyDepth(): number {
    return this.history.length;
  }

  /** Returns to the previous recorded view. Returns false when the stack is empty. */
  back(): boolean {
    const prev = this.history.pop();
    if (!prev) {
      return false;
    }
    this.rect = this.normalize(prev);
    this.emit();
    return true;
  }

  clearHistory(): void {
    this.history.length = 0;
  }

  /**
   * Square aspect lock: one CSS pixel spans the same ppm on both axes (or the
   * same number of points, without calibration). The view grows on its
   * narrower axis to satisfy it, about the current centre.
   */
  setAspectLock(locked: boolean): void {
    this.aspectLocked = locked;
    this.rect = this.normalize(this.rect);
    this.emit();
  }

  get aspectLock(): boolean {
    return this.aspectLocked;
  }

  // ---- internals ----

  private requireAxes(): [AxisCalibration, AxisCalibration] {
    if (!this.axes) {
      throw new Error("Camera2D has no axis calibration; pass it to setData()");
    }
    return this.axes;
  }

  /** Physical units per point on each axis, for the aspect lock. */
  private unitsPerPoint(): [number, number] {
    if (!this.axes) {
      return [1, 1];
    }
    const [ax, ay] = this.axes;
    const ux = Math.abs(ax.swHz / ax.size / ax.obsMhz);
    const uy = Math.abs(ay.swHz / ay.size / ay.obsMhz);
    return ux > 0 && uy > 0 && Number.isFinite(ux) && Number.isFinite(uy) ? [ux, uy] : [1, 1];
  }

  private normalize(rect: ViewRect): ViewRect {
    const bounds = this.dataBounds;
    const extentX = bounds.x1 - bounds.x0;
    const extentY = bounds.y1 - bounds.y0;
    let spanX = Math.abs(rect.x1 - rect.x0);
    let spanY = Math.abs(rect.y1 - rect.y0);
    let cx = (rect.x0 + rect.x1) / 2;
    let cy = (rect.y0 + rect.y1) / 2;
    if (!Number.isFinite(spanX + spanY + cx + cy)) {
      return { ...bounds };
    }
    const minX = Math.min(this.minSpan, extentX);
    const minY = Math.min(this.minSpan, extentY);
    spanX = Math.max(spanX, minX);
    spanY = Math.max(spanY, minY);
    if (this.clampToData) {
      spanX = Math.min(spanX, extentX);
      spanY = Math.min(spanY, extentY);
    }
    if (this.aspectLocked) {
      const [ux, uy] = this.unitsPerPoint();
      const perPxX = (spanX * ux) / this.width;
      const perPxY = (spanY * uy) / this.height;
      if (perPxX > perPxY) {
        spanY = (perPxX * this.height) / uy;
      } else {
        spanX = (perPxY * this.width) / ux;
      }
    }
    if (this.clampToData) {
      cx = clampCentre(cx, spanX, bounds.x0, bounds.x1);
      cy = clampCentre(cy, spanY, bounds.y0, bounds.y1);
    }
    return { x0: cx - spanX / 2, x1: cx + spanX / 2, y0: cy - spanY / 2, y1: cy + spanY / 2 };
  }

  private pushHistory(): void {
    this.history.push({ ...this.rect });
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this);
    }
  }
}

/** Keeps a span of `span` centred at `c` inside [lo, hi]; centres it if it cannot fit. */
function clampCentre(c: number, span: number, lo: number, hi: number): number {
  if (span >= hi - lo) {
    return (lo + hi) / 2;
  }
  return Math.min(Math.max(c, lo + span / 2), hi - span / 2);
}

function sameRect(a: ViewRect, b: ViewRect): boolean {
  return a.x0 === b.x0 && a.x1 === b.x1 && a.y0 === b.y0 && a.y1 === b.y1;
}
