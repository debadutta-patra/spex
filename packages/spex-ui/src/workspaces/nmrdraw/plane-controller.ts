// PlaneController: the imperative side of the nmrDraw plane view.
//
// Owns one ContextManager (a single WebGL2 context), an NmrDrawPane, a Camera2D
// and a HudOverlay2D stacked above the GL canvas. Pan, zoom, the rubber band,
// the crosshair and the cursor readout run here without React (AGENTS.md
// invariant 5). Settled values are written to the cold-state store; display
// settings flow back from the store as uniform updates.
//
// Layout: the GL canvas covers exactly the plot rectangle; the HUD canvas
// covers the whole container (plot plus margins for ticks and labels).
// 1D slices, live phasing and trial traces are superimposed on the plane
// (SliceOverlay), in the same pane and WebGL2 context.

import {
  type AxisUnit,
  Camera2D,
  classicLut,
  type ColorLut,
  ContextManager,
  type ContourLevels,
  defaultContourLevels,
  divergingLut,
  grayscaleLut,
  type HudMargins,
  HudOverlay2D,
  hsvLut,
  type PlaneTexture,
  pointToUnit,
  stepContourLevels,
  Trace1DRenderer,
  unitText,
  type ViewRect,
} from "@spex/canvas";
import type { PlaneFrame, SpectrumMetadata } from "@spex/protocol";

import type { PhaseAxis } from "../../state/nmrdraw";
import { activeSpectrum, type PixmapLutName, type SpexData, type SpexStore } from "../../state/store";
import { isTimeDomainPlane, planeUnits } from "../../state/units";
import { NmrDrawPane } from "./plane-pane";
import { SliceOverlay } from "./slice-overlay";

export const PLOT_MARGINS: HudMargins = { left: 64, right: 16, top: 12, bottom: 44 };

/**
 * nmrDraw mouse functions: `z` 2D Zoom, `l` 2D Location, `e` Exit Mode, and
 * the 1D slice modes `h` 1D Horizontal, `v` 1D Vertical, `b` 1D Both.
 */
export type MouseMode = "zoom" | "location" | "none" | "sliceH" | "sliceV" | "sliceBoth";

export const MOUSE_MODE_HINT: Record<MouseMode, string> = {
  zoom: "2D Zoom: drag a box",
  location: "2D Location",
  none: "No mouse function",
  sliceH: "1D Horizontal: click for a row",
  sliceV: "1D Vertical: click for a column",
  sliceBoth: "1D Both: click for a row and a column",
};

/** The slice axes a mouse mode picks (0 = X slice through a row, 1 = Y slice through a column). */
export function sliceAxes(mode: MouseMode): PhaseAxis[] {
  return mode === "sliceH" ? [0] : mode === "sliceV" ? [1] : mode === "sliceBoth" ? [0, 1] : [];
}

/** Formats a cursor position in `unit`: whole points, Hz to 0.1, ppm to `ppmDecimals`. */
export function formatAxisValue(value: number, unit: AxisUnit, ppmDecimals: number): string {
  const text = unit === "pts" ? String(Math.round(value)) : value.toFixed(unit === "hz" ? 1 : ppmDecimals);
  return `${text} ${unitText(unit)}`;
}

/**
 * Contour levels for a time-domain plane: the lowest level far below the
 * largest point, so the PixMap's absolute-value scale shows the whole decay.
 */
export function timeDomainContourLevels(frame: Pick<PlaneFrame, "data" | "noiseMad">): ContourLevels {
  const levels = defaultContourLevels(frame);
  let maxAbs = 0;
  for (const v of frame.data) {
    const a = Math.abs(v);
    if (a > maxAbs && Number.isFinite(a)) {
      maxAbs = a;
    }
  }
  return maxAbs > 0 ? { ...levels, fhi: Math.min(levels.fhi, maxAbs * TIME_DOMAIN_FLOOR) } : levels;
}

/** The PixMap of a FID starts this far below its largest point. */
export const TIME_DOMAIN_FLOOR = 1e-3;

/** Wheel gestures settle (and commit the view) after this many ms without a wheel event. */
const WHEEL_SETTLE_MS = 200;

export function lutByName(name: PixmapLutName): ColorLut {
  switch (name) {
    case "classic":
      return classicLut();
    case "diverging":
      return divergingLut();
    case "grayscale":
      return grayscaleLut();
    default:
      return hsvLut();
  }
}

export interface PlaneControllerOptions {
  container: HTMLElement;
  glCanvas: HTMLCanvasElement;
  hudCanvas: HTMLCanvasElement;
  store: SpexStore;
  /** Receives the cursor readout text ("" when the pointer leaves). */
  readout?: HTMLElement | null;
  /** Receives the mouse-mode hint. */
  modeHint?: HTMLElement | null;
  /** A slice mode click/drag at point indices (x column, y row) of the plane. */
  onSlicePick?: (point: { x: number; y: number }, axes: PhaseAxis[]) => void;
  /** The phasing pivot was dragged to `ppm`; `settled` on release. */
  onPivotDrag?: (ppm: number, settled: boolean) => void;
  /** The point under the cursor (0-based indices of the plane), or null when it leaves. Hot path. */
  onCursor?: (point: { x: number; y: number } | null) => void;
}

type Drag =
  | { kind: "band"; id: number; x0: number; y0: number; x1: number; y1: number }
  | { kind: "pan"; id: number; x: number; y: number; moved: boolean }
  | { kind: "slice"; id: number }
  | { kind: "pivot"; id: number };

export class PlaneController {
  readonly manager: ContextManager;
  readonly camera = new Camera2D();
  readonly pane: NmrDrawPane;
  readonly hud: HudOverlay2D;
  readonly traces: Trace1DRenderer;
  readonly slices: SliceOverlay;
  private readonly store: SpexStore;
  private readonly container: HTMLElement;
  private readonly glCanvas: HTMLCanvasElement;
  private readonly readout: HTMLElement | null;
  private readonly modeHint: HTMLElement | null;
  private readonly onSlicePick: PlaneControllerOptions["onSlicePick"];
  private readonly onPivotDrag: PlaneControllerOptions["onPivotDrag"];
  private readonly onCursor: PlaneControllerOptions["onCursor"];
  /** Units of the plane's X and Y (ticks and readout). */
  private units: [AxisUnit, AxisUnit] = ["ppm", "ppm"];
  private frame: PlaneFrame | null = null;
  private maxAbs = 0;
  private drag: Drag | null = null;
  private mouse: MouseMode = "zoom";
  private wheelTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly cleanups: (() => void)[] = [];
  private disposed = false;

  constructor(options: PlaneControllerOptions) {
    this.store = options.store;
    this.container = options.container;
    this.glCanvas = options.glCanvas;
    this.readout = options.readout ?? null;
    this.modeHint = options.modeHint ?? null;
    this.onSlicePick = options.onSlicePick;
    this.onPivotDrag = options.onPivotDrag;
    this.onCursor = options.onCursor;
    this.manager = new ContextManager(options.glCanvas);
    this.traces = new Trace1DRenderer(this.manager);
    this.pane = new NmrDrawPane(this.manager, this.camera, this.traces);
    this.manager.addPane(this.pane);
    this.hud = new HudOverlay2D(options.hudCanvas, this.camera, { margins: PLOT_MARGINS });
    this.slices = new SliceOverlay({ camera: this.camera, hud: this.hud, traces: this.traces });

    this.applySettings(this.store.getState(), null);
    this.cleanups.push(this.store.subscribe((s, prev) => this.applySettings(s, prev)));

    const c = this.container;
    this.listen(c, "pointerdown", this.onPointerDown);
    this.listen(c, "pointermove", this.onPointerMove);
    this.listen(c, "pointerup", this.onPointerUp);
    this.listen(c, "pointercancel", this.onPointerUp);
    this.listen(c, "pointerleave", this.onPointerLeave);
    this.listen(c, "wheel", this.onWheel, { passive: false });
    this.listen(c, "auxclick", (e: Event) => e.preventDefault());
    const observer = new ResizeObserver(() => this.resize());
    observer.observe(c);
    this.cleanups.push(() => observer.disconnect());
    this.resize();
    this.setMouseMode("zoom");
  }

  // ---- data ----

  /**
   * Shows a plane of `meta`. `resetView` returns to the full plane and clears
   * the zoom history (a new spectrum); otherwise the settled view is kept
   * (nmrDraw re-reads keep the previous zoom region).
   */
  setPlane(meta: SpectrumMetadata, frame: PlaneFrame, { resetView = true }: { resetView?: boolean } = {}): void {
    this.showPlane(meta, frame, null, { resetView });
  }

  /**
   * Shows `frame`, drawing `texture` when it is already in the pool (a
   * prefetched plane); otherwise the frame is uploaded under the spectrum's key.
   */
  showPlane(
    meta: SpectrumMetadata,
    frame: PlaneFrame,
    texture: PlaneTexture | null,
    { resetView = true }: { resetView?: boolean } = {},
  ): void {
    if (frame.flags & 1) {
      throw new Error("Complex-interleaved planes are not supported yet");
    }
    if (frame.data.length !== frame.width * frame.height) {
      throw new Error(`Plane has ${frame.data.length} values, expected ${frame.width * frame.height}`);
    }
    const { xAxis, yAxis } = this.store.getState().plane;
    const ax = meta.axes[xAxis];
    const ay = meta.axes[yAxis];
    if (!ax || !ay) {
      throw new Error(`${meta.path} is ${meta.dims}D; the plane view needs at least two axes`);
    }
    this.frame = frame;
    this.maxAbs = 0;
    for (const v of frame.data) {
      const a = Math.abs(v);
      if (a > this.maxAbs && Number.isFinite(a)) {
        this.maxAbs = a;
      }
    }
    this.camera.setData(frame.width, frame.height, [ax, ay]);
    if (texture) {
      this.pane.showTexture(texture);
    } else {
      this.pane.setPlane(`spectrum:${meta.id}`, frame);
    }
    this.slices.setScale(this.maxAbs);
    this.hud.setLabels([ax.label, ay.label]);
    const state = this.store.getState();
    if (resetView || !state.view) {
      this.camera.setView(this.camera.dataBounds);
      this.camera.clearHistory();
    } else {
      this.camera.setView(state.view);
    }
    this.applyUnits(state);
    if (!state.contour.levels) {
      const time = isTimeDomainPlane(meta, state.plane);
      state.actions.setContourLevels(time ? timeDomainContourLevels(frame) : defaultContourLevels(frame));
    } else {
      this.applyPixmapScale(this.store.getState());
    }
  }

  get hasPlane(): boolean {
    return this.frame !== null;
  }

  /** The shown plane's values (row-major, row 0 = Y point 1), or null. Read only. */
  get planeFrame(): PlaneFrame | null {
    return this.frame;
  }

  /** Size of the shown plane in points, or null. */
  get planeSize(): { nx: number; ny: number } | null {
    return this.frame ? { nx: this.frame.width, ny: this.frame.height } : null;
  }

  /** The point under the middle of the current view. */
  viewCenter(): { x: number; y: number } {
    const v = this.camera.view;
    return { x: Math.round((v.x0 + v.x1) / 2), y: Math.round((v.y0 + v.y1) / 2) };
  }

  // ---- commands (keymap, toolbar) ----

  /** nmrDraw `+`/`-`: moves the lowest contour by whole levels. One store write, no per-frame work. */
  stepContour(steps: number): void {
    const levels = this.store.getState().contour.levels;
    if (levels) {
      this.store.getState().actions.setContourLevels(stepContourLevels(levels, steps));
    }
  }

  /** nmrDraw `T` Estimate Noise: resets the contour levels from the plane's noise. */
  estimateNoise(): void {
    if (this.frame) {
      this.store.getState().actions.setContourLevels(defaultContourLevels(this.frame));
    }
  }

  fullView(): void {
    this.camera.fullView();
    this.commitView();
  }

  back(): boolean {
    const moved = this.camera.back();
    if (moved) {
      this.commitView();
    }
    return moved;
  }

  /** Pans by a fraction of the visible span (positive x shows content further right). */
  panByFraction(fx: number, fy: number): void {
    const { width, height } = this.camera.viewportSize;
    this.camera.panBy(-fx * width, fy * height);
    this.commitView();
  }

  setMouseMode(mode: MouseMode): void {
    this.mouse = mode;
    this.cancelDrag();
    this.container.dataset.mouseMode = mode;
    if (this.modeHint) {
      this.modeHint.textContent = MOUSE_MODE_HINT[mode];
    }
  }

  get mouseMode(): MouseMode {
    return this.mouse;
  }

  cancelDrag(): void {
    if (this.drag) {
      this.drag = null;
      this.hud.setRubberBand(null);
    }
  }

  /** Uniform-only preview of contour settings (slider drags); commit through the store. */
  previewContour(patch: Partial<ContourLevels>): void {
    const levels = this.pane.contour.getLevels();
    const next = { ...levels, ...patch };
    this.pane.setContourLevels(next);
    this.pane.pixmap.setScale({ threshold: next.fhi });
  }

  previewRamps(ramps: Partial<SpexData["contour"]>): void {
    this.pane.contour.setStyle({
      ...(ramps.positiveRamp ? { positiveRamp: ramps.positiveRamp } : {}),
      ...(ramps.negativeRamp ? { negativeRamp: ramps.negativeRamp } : {}),
    });
  }

  requestRender(): void {
    this.manager.requestRender();
    this.hud.requestRender();
  }

  /** Draws now; returns the WebGL errors raised. */
  renderNow(): number[] {
    this.manager.render();
    this.hud.render();
    return this.manager.takeErrors();
  }

  /** Test hook: draws now and returns the GL canvas pixels as base64 RGBA. */
  pixels(): string {
    this.manager.render();
    const gl = this.manager.gl;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000) {
      s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.wheelTimer !== null) {
      clearTimeout(this.wheelTimer);
    }
    for (const cleanup of this.cleanups.splice(0)) {
      cleanup();
    }
    this.slices.dispose();
    this.hud.dispose();
    this.pane.dispose();
    this.manager.dispose();
  }

  /** Units of the shown X and Y. */
  get axisUnits(): [AxisUnit, AxisUnit] {
    return [this.units[0], this.units[1]];
  }

  /**
   * Places the crosshair on plane point `(x, y)` (0-based; fractional allowed)
   * and updates the readout, as the X/Y fields of the command row do.
   */
  placeCursor(x: number, y: number): void {
    if (!this.frame) {
      return;
    }
    const p = this.camera.pointToScreen(x, y);
    this.hud.setCursor(p);
    this.writeReadout(x, y);
  }

  // ---- store -> engine ----

  private applySettings(s: SpexData, prev: SpexData | null): void {
    if (!prev || s.drawMode !== prev.drawMode) {
      this.pane.setMode(s.drawMode);
      this.container.dataset.drawMode = s.drawMode;
    }
    if (!prev || s.aspectLock !== prev.aspectLock) {
      this.camera.setAspectLock(s.aspectLock);
    }
    if (!prev || s.contour.positiveRamp !== prev.contour.positiveRamp || s.contour.negativeRamp !== prev.contour.negativeRamp) {
      this.pane.contour.setStyle({ positiveRamp: s.contour.positiveRamp, negativeRamp: s.contour.negativeRamp });
    }
    if (s.contour.levels && (!prev || s.contour.levels !== prev.contour.levels)) {
      this.pane.setContourLevels(s.contour.levels);
    }
    if (!prev || s.pixmap.lut !== prev.pixmap.lut) {
      this.pane.pixmap.setLut(lutByName(s.pixmap.lut));
    }
    if (!prev || s.pixmap !== prev.pixmap || s.contour.levels !== prev.contour.levels) {
      this.applyPixmapScale(s);
    }
    if (!prev || s.axisUnits !== prev.axisUnits || s.plane !== prev.plane || s.activeId !== prev.activeId) {
      this.applyUnits(s);
    }
    if (prev && s.view !== prev.view && s.view && !sameView(s.view, this.camera.view)) {
      this.camera.setView(s.view, { record: true });
    }
  }

  /** The pixmap follows nmrDraw: its threshold is the lowest contour height. */
  private applyPixmapScale(s: SpexData): void {
    const levels = s.contour.levels;
    this.pane.pixmap.setScale({
      threshold: levels ? levels.fhi : 0,
      maxAbs: s.pixmap.maxAbs ?? this.maxAbs,
      log: s.pixmap.log,
      abs: s.pixmap.abs,
    });
  }

  private applyUnits(s: SpexData): void {
    this.units = planeUnits(activeSpectrum(s), s.plane, s.axisUnits);
    this.hud.setUnits(this.units);
    this.container.dataset.units = this.units.join(",");
  }

  /** The readout for plane point `(x, y)`, in the axes' units. */
  private writeReadout(x: number, y: number): void {
    const axes = this.camera.calibration;
    if (!this.readout || !axes) {
      return;
    }
    const [ux, uy] = this.units;
    // Points read as the nearest whole point; Hz and ppm at the exact position.
    const vx = pointToUnit(ux === "pts" ? Math.round(x) : x, axes[0], ux);
    const vy = pointToUnit(uy === "pts" ? Math.round(y) : y, axes[1], uy);
    this.readout.textContent = `${formatAxisValue(vx, ux, 3)}, ${formatAxisValue(vy, uy, 2)}`;
  }

  private commitView(): void {
    const view = this.camera.view;
    this.store.getState().actions.commitView(view);
  }

  // ---- layout ----

  private resize(): void {
    if (this.disposed) {
      return;
    }
    const plot = this.hud.plotRect();
    this.pane.setRect({ x: 0, y: 0, width: plot.width, height: plot.height });
    const dpr = globalThis.devicePixelRatio || 1;
    this.manager.resize(dpr);
    this.hud.resize(dpr);
  }

  // ---- pointer (hot path: no React, no store writes until release) ----

  private listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler, options);
    this.cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  private plotPoint(event: MouseEvent): { x: number; y: number } {
    const r = this.container.getBoundingClientRect();
    return this.hud.toPlot(event.clientX - r.left, event.clientY - r.top);
  }

  private inside(p: { x: number; y: number }): boolean {
    const { width, height } = this.camera.viewportSize;
    return p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height;
  }

  private clampToPlot(p: { x: number; y: number }): { x: number; y: number } {
    const { width, height } = this.camera.viewportSize;
    return { x: Math.min(Math.max(p.x, 0), width), y: Math.min(Math.max(p.y, 0), height) };
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    const p = this.plotPoint(event);
    if (!this.frame || !this.inside(p)) {
      return;
    }
    const pan = event.button === 1 || (event.button === 0 && event.shiftKey);
    if (event.button === 0 && !pan && this.slices.phaseSettings && this.hud.hitPivot(p.x, p.y, 5)) {
      this.drag = { kind: "pivot", id: event.pointerId };
    } else if (event.button === 0 && !pan && sliceAxes(this.mouse).length) {
      this.drag = { kind: "slice", id: event.pointerId };
      this.pickSlice(p);
    } else if (pan) {
      event.preventDefault();
      this.drag = { kind: "pan", id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    } else if (event.button === 0 && this.mouse === "zoom") {
      this.drag = { kind: "band", id: event.pointerId, x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    } else {
      return;
    }
    this.container.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    const p = this.plotPoint(event);
    const drag = this.drag;
    if (drag?.kind === "band" && drag.id === event.pointerId) {
      const q = this.clampToPlot(p);
      drag.x1 = q.x;
      drag.y1 = q.y;
      this.hud.setRubberBand(drag);
    } else if (drag?.kind === "pan" && drag.id === event.pointerId) {
      this.camera.panBy(event.clientX - drag.x, event.clientY - drag.y);
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.moved = true;
    } else if (drag?.kind === "slice" && drag.id === event.pointerId) {
      this.pickSlice(this.clampToPlot(p));
    } else if (drag?.kind === "pivot" && drag.id === event.pointerId) {
      this.movePivot(this.clampToPlot(p), false);
    }
    if (this.frame && this.inside(p)) {
      this.hud.setCursor(p);
      const q = this.camera.screenToPoint(p.x, p.y);
      this.writeReadout(q.x, q.y);
      if (this.onCursor && this.frame) {
        this.onCursor({
          x: Math.min(Math.max(0, Math.round(q.x)), this.frame.width - 1),
          y: Math.min(Math.max(0, Math.round(q.y)), this.frame.height - 1),
        });
      }
    } else {
      this.clearCursor();
    }
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) {
      return;
    }
    this.drag = null;
    this.container.releasePointerCapture?.(event.pointerId);
    if (drag.kind === "band") {
      this.hud.setRubberBand(null);
      if (event.type === "pointerup" && this.camera.zoomToRect(drag.x0, drag.y0, drag.x1, drag.y1)) {
        this.commitView();
      }
    } else if (drag.kind === "pivot") {
      this.movePivot(this.clampToPlot(this.plotPoint(event)), true);
    } else if (drag.kind === "pan" && drag.moved) {
      this.commitView();
    }
  };

  private pickSlice(p: { x: number; y: number }): void {
    const size = this.planeSize;
    if (!size || !this.onSlicePick) {
      return;
    }
    const q = this.camera.screenToPoint(p.x, p.y);
    const x = Math.min(Math.max(0, Math.round(q.x)), size.nx - 1);
    const y = Math.min(Math.max(0, Math.round(q.y)), size.ny - 1);
    this.onSlicePick({ x, y }, sliceAxes(this.mouse));
  }

  /** Hot path: moves the pivot line and re-phases the slice; reports the ppm. */
  private movePivot(p: { x: number; y: number }, settled: boolean): void {
    const phase = this.slices.phaseSettings;
    if (!phase) {
      return;
    }
    this.hud.dragPivotTo(p.x, p.y);
    const pivot = this.hud.getPivot();
    if (pivot) {
      this.slices.setPhase({ ...phase, pivotPpm: pivot.ppm });
      this.onPivotDrag?.(pivot.ppm, settled);
    }
  }

  private readonly onPointerLeave = () => {
    if (!this.drag) {
      this.clearCursor();
    }
  };

  private clearCursor(): void {
    this.hud.setCursor(null);
    if (this.readout && this.readout.textContent) {
      this.readout.textContent = "";
    }
  }

  private readonly onWheel = (event: WheelEvent) => {
    const p = this.plotPoint(event);
    if (!this.frame || !this.inside(p)) {
      return;
    }
    event.preventDefault();
    this.camera.zoomAt(p.x, p.y, Math.exp(-event.deltaY * 0.002));
    if (this.wheelTimer !== null) {
      clearTimeout(this.wheelTimer);
    }
    this.wheelTimer = setTimeout(() => {
      this.wheelTimer = null;
      this.commitView();
    }, WHEEL_SETTLE_MS);
  };

  /** The GL canvas (for data attributes). */
  get canvas(): HTMLCanvasElement {
    return this.glCanvas;
  }
}

function sameView(a: ViewRect, b: ViewRect): boolean {
  const eps = 1e-9;
  return (
    Math.abs(a.x0 - b.x0) < eps && Math.abs(a.x1 - b.x1) < eps && Math.abs(a.y0 - b.y0) < eps && Math.abs(a.y1 - b.y1) < eps
  );
}
