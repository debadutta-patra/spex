// PlaneController: the imperative side of the nmrDraw plane view.
//
// Owns one ContextManager (a single WebGL2 context), an NmrDrawPane, a Camera2D
// and a HudOverlay2D stacked above the GL canvas. Pan, zoom, the zoom box,
// the crosshair, the cursor readout, mouse modes and the wheel run here
// without React (AGENTS.md invariant 5). Settled values are written to the
// cold-state store; display settings flow back from the store as uniform
// updates.
//
// Mouse (P1-26). In the Classic keymap the buttons follow nmrDraw's mouse
// modes (`mouse-modes.ts`): each mode gives left, middle and right a role
// inside the plot and on its border, and with no mode a left-drag does
// nothing. The wheel steps planes over the plot, changes First over an
// axis strip, and zooms with Ctrl. The Modern keymap keeps the older
// bindings: left-drag zooms to a box, the wheel zooms, middle or
// Shift+left-drag pans.
//
// Layout: the GL canvas covers exactly the plot rectangle; the HUD canvas
// covers the whole container (plot plus margins for ticks and labels).
// 1D slices, live phasing and trial traces are superimposed on the plane
// (SliceOverlay), in the same pane and WebGL2 context.
//
// A 1D file (`showVector`) has no plane: its trace is the X slice over the
// whole plot, and the camera's rows are the plot's height (`vector-view.ts`).

import {
  type AxisUnit,
  Camera2D,
  CANVAS_THEMES,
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
  pointToPpm,
  pointToUnit,
  ppmToPoint,
  stepContourLevels,
  type ThemeName,
  Trace1DRenderer,
  unitText,
  type ViewRect,
} from "@spex/canvas";
import type { AxisMetadata, PlaneFrame, Slice1DFrame, SpectrumMetadata } from "@spex/protocol";

import type { KeymapMode } from "../../keymap/bindings";
import { canvasThemeOf } from "../../state/canvas-theme";
import { drawnLevels } from "../../state/contour";
import { colorRgba, type Settings1D, x11Color } from "../../state/display";
import type { PhaseAxis } from "../../state/nmrdraw";
import { hiddenAxes, POSITION_KEYS } from "../../state/plane-axes";
import { activeSpectrum, type ContourSettings, type PixmapLutName, type SpexData, type SpexStore } from "../../state/store";
import { type AxisUnitOverrides, defaultAxisUnit, isTimeDomainPlane, planeUnits } from "../../state/units";
import type { TraceExportBase } from "./ExportDialog";
import {
  type Box,
  type BoxGrip,
  boxGrip,
  type ButtonRole,
  buttonRole,
  estimateNoiseLevels,
  MOUSE_MODES,
  type MouseMode,
  modeTitle,
  pivotAxisOf,
  type Region,
  regionOf,
  sliceAxes,
  statistics,
  thresholdStep,
  wheelAction,
  wheelSteps,
} from "./mouse-modes";
import { NmrDrawPane } from "./plane-pane";
import { maxAbsOf, sameAxis, type Slice, type SliceColors, type SliceExtra, SliceOverlay, sliceParts } from "./slice-overlay";
import { heightFraction, isVector, openingMouseMode, VECTOR_ROW_AXIS, VECTOR_ROWS } from "./vector-view";

export { type MouseMode, sliceAxes } from "./mouse-modes";

export const PLOT_MARGINS: HudMargins = { left: 64, right: 16, top: 12, bottom: 44 };

/** Formats a cursor position in `unit`: whole points, Hz to 0.1, ppm to `ppmDecimals`. */
export function formatAxisValue(value: number, unit: AxisUnit, ppmDecimals: number): string {
  const text = unit === "pts" ? String(Math.round(value)) : value.toFixed(unit === "hz" ? 1 : ppmDecimals);
  return `${text} ${unitText(unit)}`;
}

/**
 * Contour levels for a time-domain plane, by nmrDraw's rule: ten of each sign,
 * from the largest point divided by Factor^10. The noise says nothing here: a
 * FID starts with the near-zero points of the digital filter, and its signal
 * fills most of the rest.
 */
export function timeDomainContourLevels(frame: Pick<PlaneFrame, "data" | "noiseMad">): ContourLevels {
  const maxAbs = maxAbsOf(frame.data);
  return maxAbs > 0
    ? { fhi: maxAbs / NMRDRAW_FACTOR ** NMRDRAW_LEVELS, mult: NMRDRAW_FACTOR, plev: NMRDRAW_LEVELS, nlev: NMRDRAW_LEVELS }
    : defaultContourLevels(frame, NMRDRAW_FACTOR);
}

/** nmrDraw's default Factor between contour levels (its command row shows 1.30). */
export const NMRDRAW_FACTOR = 1.3;

/** nmrDraw's default Plus and Minus. */
export const NMRDRAW_LEVELS = 10;

/**
 * The grey |v| PixMap of a FID starts at this fraction of First, which is a
 * thousandth of the largest point at the levels a FID opens with: it shows
 * the whole decay, and (+)/(−) still move it.
 */
export const PIXMAP_FID_FLOOR = 1e-3 * NMRDRAW_FACTOR ** NMRDRAW_LEVELS;

/** Wheel gestures settle (and commit the view) after this many ms without a wheel event. */
const WHEEL_SETTLE_MS = 200;

/** A PixMap colour table; `hsv` takes the contours' colours, as nmrDraw's PixMap does. */
export function lutByName(name: PixmapLutName, ramps: Pick<ContourSettings, "positiveRamp" | "negativeRamp">, theme: ThemeName): ColorLut {
  switch (name) {
    case "classic":
      return classicLut();
    case "diverging":
      return divergingLut(CANVAS_THEMES[theme].background);
    case "grayscale":
      return grayscaleLut(CANVAS_THEMES[theme].background);
    default:
      return hsvLut(ramps.positiveRamp, ramps.negativeRamp, undefined, CANVAS_THEMES[theme].background);
  }
}

/** 1D Settings' colours in `theme`. */
function sliceColors(c: Settings1D["colors"], theme: ThemeName): SliceColors {
  return {
    x: colorRgba(c.active1D, theme),
    y: colorRgba(c.active1D, theme),
    appended: colorRgba(c.xAxis1D, theme),
    appendedY: colorRgba(c.yAxis1D, theme),
    z: colorRgba(c.zAxis1D, theme),
    a: colorRgba(c.aAxis1D, theme),
    zero: colorRgba(c.zeroLine, theme, 0.8),
    trial: CANVAS_THEMES[theme].trial,
  };
}

export interface PlaneControllerOptions {
  container: HTMLElement;
  glCanvas: HTMLCanvasElement;
  hudCanvas: HTMLCanvasElement;
  store: SpexStore;
  /** Receives the cursor readout text ("" when the pointer leaves). */
  readout?: HTMLElement | null;
  /** Told nmrDraw's text for the mouse mode whenever that changes. */
  onMode?(title: string): void;
  /** A slice mode click/drag at point indices (x column, y row) of the plane. */
  onSlicePick?: (point: { x: number; y: number }, axes: PhaseAxis[]) => void;
  /** The phasing pivot was dragged to `ppm`; `settled` on release. */
  onPivotDrag?: (ppm: number, settled: boolean) => void;
  /**
   * A slice mode's left click on the plot border set the pivot on `axis`
   * while that axis is not being phased (below the plot: X; beside it: Y).
   */
  onPivotSet?: (axis: PhaseAxis, ppm: number) => void;
  /** A line for the Information window (2D Location's Save as Info, Zoom statistics). */
  onInfo?: (text: string) => void;
  /** A short status-line message. */
  onMessage?: (text: string) => void;
  /** The point under the cursor (0-based indices of the plane), or null when it leaves. Hot path. */
  onCursor?: (point: { x: number; y: number } | null) => void;
  /** Peak Edit mode callbacks (P2-01). Drags mutate PeakLayer directly; only release commits. */
  onPeakInsert?: (point: { x: number; y: number }) => void;
  onPeakMove?: (peakLayerIndex: number, point: { x: number; y: number }) => void;
  onPeakDelete?: (peakLayerIndex: number) => void;
  onPeakSelect?: (peakLayerIndex: number) => void;
  onTogglePeakLabels?: () => void;
  /** 1D Location ▸ Select Plane 1/2 (P2-02 overlay selector). */
  onSelectOverlayPlane?: (slot: 1 | 2) => void;
}

type Drag =
  | { kind: "band"; id: number; x0: number; y0: number; x1: number; y1: number }
  | { kind: "pan"; id: number; x: number; y: number; moved: boolean }
  | { kind: "slice"; id: number }
  | { kind: "pivot"; id: number }
  | { kind: "borderPivot"; id: number; axis: PhaseAxis }
  | { kind: "box"; id: number; grip: NonNullable<BoxGrip> }
  | { kind: "boxMove"; id: number; x: number; y: number }
  | { kind: "scale"; id: number; x: number; y: number; gain: number; offset: number; what: "scale" | "offset" }
  | { kind: "point"; id: number; which: 1 | 2 | 0; last: number }
  | { kind: "locate"; id: number }
  | { kind: "peak"; id: number; index: number; moved: boolean };

/** The 1D file on screen. */
interface ShownVector {
  meta: SpectrumMetadata;
  /** The file's X axis and values. */
  fileAxis: AxisMetadata;
  frame: Slice1DFrame;
  /** The axis of the plot: the file's, or that of a processed trace. */
  axis: AxisMetadata;
  /** The file's own trace, once drawn. */
  slice: Slice | null;
  /** The unit chosen for the file's axis, while a processed trace of the other domain is shown. */
  fileUnit?: AxisUnitOverrides[number];
}

/** Below this many points a 1D Location point is snapped to the slice. */
const LOCATION_SPAN = 1 / 3;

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
  private readonly onMode: ((title: string) => void) | null;
  private readonly onSlicePick: PlaneControllerOptions["onSlicePick"];
  private readonly onPivotDrag: PlaneControllerOptions["onPivotDrag"];
  private readonly onPivotSet: PlaneControllerOptions["onPivotSet"];
  private readonly onInfo: PlaneControllerOptions["onInfo"];
  private readonly onMessage: PlaneControllerOptions["onMessage"];
  private readonly onCursor: PlaneControllerOptions["onCursor"];
  private readonly onPeakInsert: PlaneControllerOptions["onPeakInsert"];
  private readonly onPeakMove: PlaneControllerOptions["onPeakMove"];
  private readonly onPeakDelete: PlaneControllerOptions["onPeakDelete"];
  private readonly onPeakSelect: PlaneControllerOptions["onPeakSelect"];
  private readonly onTogglePeakLabels: PlaneControllerOptions["onTogglePeakLabels"];
  private readonly onSelectOverlayPlane: PlaneControllerOptions["onSelectOverlayPlane"];
  private labels: [string, string] = ["X", "Y"];
  /** Units of the plane's X and Y (ticks and readout). */
  private units: [AxisUnit, AxisUnit] = ["ppm", "ppm"];
  /** The shown plane; for a 1D file the real part of the trace, as a plane of one row. */
  private frame: PlaneFrame | null = null;
  /** The shown 1D file, or null while a plane is shown. */
  private vector: ShownVector | null = null;
  private maxAbs = 0;
  private drag: Drag | null = null;
  private keymap: KeymapMode = "classic";
  private mouse: MouseMode = "none";
  /** 2D/1D Zoom's box (plot coordinates); it stays where it is when the view zooms, as in nmrDraw. */
  private zoomBox: Box | null = null;
  /** 1D Location's two points (plane point indices along the active slice). */
  private location: { axis: PhaseAxis; p1: number; p2: number } | null = null;
  private wheelTimer: ReturnType<typeof setTimeout> | null = null;
  private wheelCarry = 0;
  private readonly cleanups: (() => void)[] = [];
  private disposed = false;

  constructor(options: PlaneControllerOptions) {
    this.store = options.store;
    this.container = options.container;
    this.glCanvas = options.glCanvas;
    this.readout = options.readout ?? null;
    this.onMode = options.onMode ?? null;
    this.onSlicePick = options.onSlicePick;
    this.onPivotDrag = options.onPivotDrag;
    this.onPivotSet = options.onPivotSet;
    this.onInfo = options.onInfo;
    this.onMessage = options.onMessage;
    this.onCursor = options.onCursor;
    this.onPeakInsert = options.onPeakInsert;
    this.onPeakMove = options.onPeakMove;
    this.onPeakDelete = options.onPeakDelete;
    this.onPeakSelect = options.onPeakSelect;
    this.onTogglePeakLabels = options.onTogglePeakLabels;
    this.onSelectOverlayPlane = options.onSelectOverlayPlane;
    this.manager = new ContextManager(options.glCanvas);
    this.traces = new Trace1DRenderer(this.manager);
    this.pane = new NmrDrawPane(this.manager, this.camera, this.traces);
    this.manager.addPane(this.pane);
    this.hud = new HudOverlay2D(options.hudCanvas, this.camera, { margins: PLOT_MARGINS });
    this.hud.setPeakLayer(this.pane.peaks);
    this.pane.peaks.setChangeListener(() => this.hud.requestRender());
    this.slices = new SliceOverlay({ camera: this.camera, hud: this.hud, traces: this.traces });

    this.keymap = this.store.getState().keymapMode;
    this.mouse = openingMouseMode(this.keymap, false);
    this.applySettings(this.store.getState(), null);
    this.cleanups.push(this.store.subscribe((s, prev) => this.applySettings(s, prev)));
    this.cleanups.push(this.camera.subscribe(() => this.updateLocationMarkers()));

    const c = this.container;
    this.listen(c, "pointerdown", this.onPointerDown);
    this.listen(c, "pointermove", this.onPointerMove);
    this.listen(c, "pointerup", this.onPointerUp);
    this.listen(c, "pointercancel", this.onPointerUp);
    this.listen(c, "pointerleave", this.onPointerLeave);
    this.listen(c, "wheel", this.onWheel, { passive: false });
    this.listen(c, "auxclick", (e: Event) => e.preventDefault());
    // The right button belongs to the mouse modes (nmrDraw opens its menus from the menu buttons).
    this.listen(c, "contextmenu", (e: Event) => {
      if (this.keymap === "classic") {
        e.preventDefault();
      }
    });
    const observer = new ResizeObserver(() => this.resize());
    observer.observe(c);
    this.cleanups.push(() => observer.disconnect());
    this.resize();
    this.setMouseMode(this.mouse);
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
    this.leaveVector();
    this.frame = frame;
    this.maxAbs = maxAbsOf(frame.data);
    this.camera.setData(frame.width, frame.height, [ax, ay]);
    if (texture) {
      this.pane.showTexture(texture);
    } else {
      this.pane.setPlane(`spectrum:${meta.id}`, frame);
    }
    this.slices.setScale(this.maxAbs);
    this.setLabels([ax.label, ay.label]);
    const state = this.store.getState();
    if (resetView || !state.view) {
      this.wholeView();
    } else {
      this.camera.setView(state.view);
    }
    this.applyUnits(state);
    if (!state.contour.levels) {
      const time = isTimeDomainPlane(meta, state.plane);
      state.actions.setContourLevels(time ? timeDomainContourLevels(frame) : defaultContourLevels(frame, NMRDRAW_FACTOR));
    } else if (state.display.settings2D.autoScale && this.estimateNoise() !== null) {
      // 2D Settings ▸ Auto Scale: First follows each plane's noise.
    } else {
      this.applyPixmapScale(this.store.getState());
    }
    this.location = null;
    this.hud.setMarkers([]);
  }

  /**
   * Shows the 1D file `meta`: `frame` (its whole X vector, complex when the
   * file is) as one trace over the plot. `resetView` as for a plane; it also
   * undoes the 1D Scale and Offset.
   */
  showVector(meta: SpectrumMetadata, frame: Slice1DFrame, { resetView = true }: { resetView?: boolean } = {}): void {
    const ax = meta.axes[0];
    if (!ax || !isVector(meta)) {
      throw new Error(`${meta.path} is ${meta.dims}D, not a 1D file`);
    }
    const first = !this.vector;
    // The settled view of a processed trace on another axis says nothing about the file's.
    const keepView = !resetView && this.vector?.fileUnit === undefined;
    this.returnUnit();
    this.vector = { meta, fileAxis: ax, frame, axis: ax, slice: null };
    this.pane.showTexture(null);
    this.camera.setAspectLock(false);
    this.hud.setStyle({ yAxis: false });
    const state = this.store.getState();
    if (!keepView) {
      this.setTraceScale(1, 0);
    } else if (first) {
      this.slices.setGainOffset(state.traceScale?.gain ?? 1, state.traceScale?.offset ?? 0);
    }
    this.takeVector(ax, frame);
    if (keepView && state.view) {
      this.camera.setView(state.view);
    } else {
      this.wholeView();
    }
    this.applyUnits(state);
    this.location = null;
    this.hud.setMarkers([]);
    this.drawVector();
    if (!state.contour.levels) {
      // Nothing is drawn with them, but nmrDraw's First field shows this level.
      state.actions.setContourLevels(timeDomainContourLevels(this.frame!));
    }
    if (first) {
      this.setMouseMode(openingMouseMode(this.keymap, true));
    } else if (this.mouse === "location1D") {
      this.startLocation();
    }
  }

  /** The shown 1D file's own trace as the active slice, on the file's axis (a processed one is replaced). */
  drawVector(): void {
    const v = this.vector;
    if (!v) {
      return;
    }
    this.returnUnit();
    this.setVectorAxis(v.fileAxis, v.frame);
    const source = { path: v.meta.path, axis: 0, coords: [0, 0, 0, 0] };
    this.slices.setSlice(0, 0, v.frame, v.fileAxis, { source, raw: source });
    v.slice = this.slices.getSlice(0) ?? null;
  }

  /**
   * What Auto-Process 1D or an NMRPipe Command made of the shown 1D file, in
   * place of its trace. As in nmrDraw it gets the plot to itself: its own
   * axis (a FID's spectrum reads in ppm) and scale.
   */
  showProcessedVector(axis: AxisMetadata, frame: Slice1DFrame, extra: SliceExtra): void {
    const v = this.vector;
    if (!v) {
      return;
    }
    const otherDomain = axis.domain !== v.fileAxis.domain;
    if (otherDomain && v.fileUnit === undefined) {
      const { axisUnits, actions } = this.store.getState();
      v.fileUnit = axisUnits[0] ?? null;
      actions.setAxisUnit(0, defaultAxisUnit(axis));
    } else if (!otherDomain) {
      this.returnUnit();
    }
    this.setVectorAxis(axis, frame);
    this.slices.setSlice(0, 0, frame, axis, extra);
  }

  /** The file's axis reads in the unit it had before a processed trace of the other domain. */
  private returnUnit(): void {
    const v = this.vector;
    if (v?.fileUnit !== undefined) {
      const unit = v.fileUnit;
      delete v.fileUnit;
      this.store.getState().actions.setAxisUnit(0, unit);
    }
  }

  /** Puts `axis` under the 1D file's plot; another axis starts at its whole width. */
  private setVectorAxis(axis: AxisMetadata, frame: Slice1DFrame): void {
    const v = this.vector!;
    const changed = axis.domain !== v.axis.domain || !sameAxis(axis, v.axis);
    v.axis = axis;
    this.takeVector(axis, frame);
    if (changed) {
      this.location = null;
      this.hud.setMarkers([]);
      // The cursor and its readout were on the other axis; the next move writes them again.
      this.clearCursor();
      this.setTraceScale(1, 0);
      this.wholeView();
      this.commitView();
    }
  }

  /** The names of the shown X and Y, for the axes and the readout. */
  private setLabels(labels: [string, string]): void {
    this.labels = labels;
    this.hud.setLabels(labels);
  }

  /** The camera, scale and X title for `frame` on `axis`. The scale is that of the real part, as in nmrDraw. */
  private takeVector(axis: AxisMetadata, frame: Slice1DFrame): void {
    const { re } = sliceParts(frame);
    this.frame = { width: re.length, height: 1, noiseMad: frame.noiseMad, flags: 0, data: re };
    this.maxAbs = maxAbsOf(re);
    this.slices.setWholePlot(axis.domain);
    this.camera.setData(re.length, VECTOR_ROWS, [axis, VECTOR_ROW_AXIS]);
    this.slices.setScale(this.maxAbs);
    this.setLabels([axis.label, ""]);
  }

  /** A settled Scale and Offset of the 1D file: the store has them for when the workspace comes back. */
  private setTraceScale(gain: number, offset: number): void {
    this.slices.setGainOffset(gain, offset);
    this.store.getState().actions.commitTraceScale(gain === 1 && offset === 0 ? null : { gain, offset });
  }

  /** The whole plane or trace, with no zoom to go back to. */
  private wholeView(): void {
    this.camera.setView(this.camera.dataBounds);
    this.camera.clearHistory();
  }

  /** A plane follows a 1D file: its trace, scale and mouse mode go. */
  private leaveVector(): void {
    if (!this.vector) {
      return;
    }
    this.vector = null;
    this.slices.clearSlices();
    this.slices.clearTrial();
    this.slices.setWholePlot(null);
    this.slices.setGainOffset(1, 0);
    this.camera.setAspectLock(this.store.getState().aspectLock);
    this.hud.setStyle({ yAxis: true });
    this.setMouseMode(openingMouseMode(this.keymap, false));
  }

  /** Whether a 1D file is shown. */
  get showsVector(): boolean {
    return this.vector !== null;
  }

  /** The X axis under a 1D file's plot (the file's, or a processed trace's), or null for a plane. */
  get vectorAxis(): AxisMetadata | null {
    return this.vector?.axis ?? null;
  }

  /** The shown 1D file's plot for Print/Export, with its colours for a dark and a white page; null for a plane. */
  vectorExport(): TraceExportBase | null {
    const calibration = this.camera.calibration?.[0];
    if (!this.vector || !calibration) {
      return null;
    }
    const { colors } = this.store.getState().display.settings1D;
    const dark = sliceColors(colors, "dark");
    const light = sliceColors(colors, "light");
    const { x0, x1 } = this.camera.view;
    return {
      kind: "trace1d",
      view: { x0, x1 },
      calibration,
      axisLabel: this.vector.axis.label,
      axisUnit: this.units[0],
      traces: this.slices.drawnAlongX().map((t) => ({ ...t, color: { dark: dark[t.color], light: light[t.color] } })),
    };
  }

  /** Whether a plane or a 1D file is shown. */
  get hasPlane(): boolean {
    return this.frame !== null;
  }

  /** The shown plane, or null (also for a 1D file). */
  get currentFrame(): PlaneFrame | null {
    return this.vector ? null : this.frame;
  }

  /** The shown plane's values (row-major, row 0 = Y point 1; one row for a 1D file), or null. Read only. */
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

  /**
   * nmrDraw `T` Estimate Noise: First = 6 × the plane's noise estimate; Plus,
   * Minus and Factor are kept. Returns the noise, or null when there is none.
   */
  estimateNoise(): number | null {
    const frame = this.frame;
    const levels = this.store.getState().contour.levels;
    if (!frame || !levels) {
      return null;
    }
    const noise = frame.noiseMad !== null && frame.noiseMad > 0 ? frame.noiseMad : madNoise(frame.data);
    const next = estimateNoiseLevels(levels, noise);
    if (!next) {
      return null;
    }
    this.store.getState().actions.setContourLevels(next);
    return noise;
  }

  /** The noise estimate of the shown plane (the backend's MAD noise), or null. */
  get planeNoise(): number | null {
    const frame = this.frame;
    if (!frame) {
      return null;
    }
    const noise = frame.noiseMad !== null && frame.noiseMad > 0 ? frame.noiseMad : madNoise(frame.data);
    return noise > 0 && Number.isFinite(noise) ? noise : null;
  }

  fullView(): void {
    if (this.vector) {
      // The whole trace: a 1D file's height is part of its view.
      this.setTraceScale(1, 0);
    }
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

  /**
   * Enters a mouse mode. 1D Location needs a slice on screen, as in nmrDraw;
   * without one the mode is refused (returns false).
   */
  setMouseMode(mode: MouseMode): boolean {
    if (MOUSE_MODES[mode].needsSlice && !this.slices.activeSlice) {
      this.onMessage?.("1D Location: show a 1D slice first (h, v or b, then click)");
      return false;
    }
    this.mouse = mode;
    this.cancelDrag();
    if (mode !== "zoom" && mode !== "zoom1D") {
      this.zoomBox = null;
      this.hud.setRubberBand(null);
    }
    if (mode === "location1D") {
      this.startLocation();
    } else if (this.location) {
      this.location = null;
      this.hud.setMarkers([]);
    }
    this.container.dataset.mouseMode = mode;
    this.onMode?.(modeTitle(mode, this.keymap));
    return true;
  }

  get mouseMode(): MouseMode {
    return this.mouse;
  }

  get keymapMode(): KeymapMode {
    return this.keymap;
  }

  cancelDrag(): void {
    if (this.drag) {
      this.drag = null;
      this.hud.setRubberBand(this.zoomBox);
    }
  }

  /** The 2D/1D Zoom box in plot coordinates, or null. */
  get zoomBoxRect(): Box | null {
    return this.zoomBox ? { ...this.zoomBox } : null;
  }

  /** Uniform-only preview of contour settings (slider drags); commit through the store. */
  previewContour(patch: Partial<ContourLevels>): void {
    const { levels, signs } = this.store.getState().contour;
    const next = { ...(levels ?? this.pane.contour.getLevels()), ...patch };
    this.pane.setContourLevels(drawnLevels(next, signs));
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
      // Another workspace is shown before the wheel zoom settled: it is the view to come back to.
      clearTimeout(this.wheelTimer);
      this.commitView();
    }
    if (this.vector?.fileUnit !== undefined) {
      // The file comes back, not the processed trace: the zoom, scale and unit on that one's axis go.
      this.returnUnit();
      this.setTraceScale(1, 0);
      this.store.getState().actions.commitView(null);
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
    if (this.vector) {
      x = Math.min(x, this.frame.width - 1);
    }
    this.hud.setCursor(this.vector ? this.vectorScreen(x) : this.camera.pointToScreen(x, y));
    this.writeReadout(x, y);
  }

  // ---- store -> engine ----

  private applySettings(s: SpexData, prev: SpexData | null): void {
    const canvas = canvasThemeOf(s);
    const theme = !prev || canvas !== canvasThemeOf(prev);
    if (theme) {
      this.manager.setTheme(CANVAS_THEMES[canvas]);
      this.hud.setTheme(CANVAS_THEMES[canvas]);
    }
    if (!prev || s.drawMode !== prev.drawMode) {
      this.pane.setMode(s.drawMode);
      this.container.dataset.drawMode = s.drawMode;
    }
    if (!prev || s.aspectLock !== prev.aspectLock) {
      this.camera.setAspectLock(s.aspectLock && !this.vector);
    }
    const ramps = !prev || s.contour.positiveRamp !== prev.contour.positiveRamp || s.contour.negativeRamp !== prev.contour.negativeRamp;
    if (ramps) {
      this.pane.contour.setStyle({ positiveRamp: s.contour.positiveRamp, negativeRamp: s.contour.negativeRamp });
    }
    if (s.contour.levels && (!prev || s.contour.levels !== prev.contour.levels || s.contour.signs !== prev.contour.signs)) {
      this.pane.setContourLevels(drawnLevels(s.contour.levels, s.contour.signs));
    }
    if (theme || ramps || s.pixmap.lut !== prev.pixmap.lut) {
      this.pane.pixmap.setLut(lutByName(s.pixmap.lut, s.contour, canvas));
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
    if (!prev || s.keymapMode !== prev.keymapMode) {
      this.keymap = s.keymapMode;
      if (prev) {
        this.setMouseMode(openingMouseMode(s.keymapMode, !!this.vector));
      }
    }
    if (theme || s.display !== prev.display) {
      this.applyDisplay(s);
    }
  }

  /** 2D and 1D Settings: HUD style and slice colours (uniforms and canvas state only). */
  private applyDisplay(s: SpexData): void {
    const d2 = s.display.settings2D;
    const d1 = s.display.settings1D;
    const c = d1.colors;
    const canvas = canvasThemeOf(s);
    this.hud.setStyle({
      grid: d2.gridLines,
      gridColor: x11Color(c.gridLine, canvas),
      crosshairColor: x11Color(c.cursorBar, canvas),
      showCrosshair: d1.cursorBars,
      labelColor: x11Color(c.axisLabel, canvas),
      pivotBar: d1.phasePivotBar,
    });
    this.slices.setDisplay({
      colors: sliceColors(c, canvas),
      relativeScaling: d1.relativeScaling,
      zeroLine: d1.zeroLine,
    });
  }

  /** The pixmap follows nmrDraw: its threshold is the lowest contour height, but for a FID's grey |v| scale. */
  private applyPixmapScale(s: SpexData): void {
    const levels = s.contour.levels;
    const time = isTimeDomainPlane(activeSpectrum(s), s.plane);
    const floor = s.pixmap.abs && time ? PIXMAP_FID_FLOOR : 1;
    this.pane.pixmap.setScale({
      threshold: levels ? levels.fhi * floor : 0,
      maxAbs: s.pixmap.maxAbs ?? this.maxAbs,
      log: s.pixmap.log,
      abs: s.pixmap.abs,
      flat: time,
    });
  }

  private applyUnits(s: SpexData): void {
    this.units = planeUnits(activeSpectrum(s), s.plane, s.axisUnits);
    this.hud.setUnits(this.units);
    this.container.dataset.units = this.units.join(",");
  }

  /** The readout for plane point `(x, y)`: position in the axes' units and intensity (`HN: 8.142 ppm | N15: 121.38 ppm | Int: 2.41e+6`). */
  private writeReadout(x: number, y: number): void {
    const axes = this.camera.calibration;
    if (!this.readout || !axes) {
      return;
    }
    const [ux, uy] = this.units;
    // Points read as the nearest whole point; Hz and ppm at the exact position.
    const vx = pointToUnit(ux === "pts" ? Math.round(x) : x, axes[0], ux);
    if (this.vector) {
      const v = this.vectorValue(x);
      this.readout.textContent = `${this.labels[0]}: ${formatAxisValue(vx, ux, 3)}${v === null ? "" : ` | Int: ${v.toExponential(4)}`}`;
      return;
    }
    const vy = pointToUnit(uy === "pts" ? Math.round(y) : y, axes[1], uy);
    const v = this.planeValue(x, y);
    this.readout.textContent =
      `${this.labels[0]}: ${formatAxisValue(vx, ux, 3)} | ${this.labels[1]}: ${formatAxisValue(vy, uy, 2)}` + (v === null ? "" : ` | Int: ${v.toExponential(2)}`);
  }

  /** The index in `slice` of plane point `pt` along its axis (fractional). */
  private sliceIndex(slice: Slice, pt: number): number {
    const plane = this.camera.calibration?.[slice.axis];
    return slice.pointAxis || !plane || sameAxis(plane, slice.cal) ? pt : ppmToPoint(pointToPpm(pt, plane), slice.cal);
  }

  /** The plane's value at the point nearest to `(x, y)`, or null outside it. */
  private planeValue(x: number, y: number): number | null {
    const [i, j] = [Math.round(x), Math.round(y)];
    const f = this.frame;
    return f && i >= 0 && i < f.width && j >= 0 && j < f.height ? (f.data[j * f.width + i] ?? null) : null;
  }

  /** The 1D file's drawn value (phased, or processed) at point `x` of its axis, or null. */
  private vectorValue(x: number): number | null {
    const slice = this.slices.getSlice(0);
    const data = this.slices.shownData(0);
    return (slice && data?.[Math.round(this.sliceIndex(slice, x))]) ?? null;
  }

  /** Plot position of the 1D file's trace at point `x`. */
  private vectorScreen(x: number): { x: number; y: number } {
    const range = this.slices.plotRange;
    const { height } = this.camera.viewportSize;
    const at = range ? heightFraction(this.vectorValue(x) ?? 0, range) : 0;
    return { x: this.camera.pointToScreen(x, 0).x, y: Math.min(Math.max(0, height * (1 - at)), height) };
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

  /** Page (client) coordinates of plane point (`x`, `y`): where a click picks that point (e2e). */
  clientOfPoint(x: number, y: number): { x: number; y: number } {
    const r = this.container.getBoundingClientRect();
    const m = this.hud.getMargins();
    const s = this.camera.pointToScreen(x, y);
    return { x: r.left + m.left + s.x, y: r.top + m.top + s.y };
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

  /** Region of a plot-coordinate point: the plot, one of its borders, or null. */
  private regionAt(p: { x: number; y: number }): Region | null {
    const { width, height } = this.camera.viewportSize;
    return regionOf(p, width, height, this.hud.getMargins());
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    const p = this.plotPoint(event);
    if (!this.frame) {
      return;
    }
    const region = this.regionAt(p);
    if (!region) {
      return;
    }
    const started = this.keymap === "modern" ? this.modernDown(event, p, region) : this.classicDown(event, p, region);
    if (started) {
      if (event.button === 1) {
        event.preventDefault();
      }
      this.container.setPointerCapture?.(event.pointerId);
    }
  };

  /** Modern keymap: drag zooms (2D Zoom), middle or Shift+left pans, slice modes pick. */
  private modernDown(event: PointerEvent, p: { x: number; y: number }, region: Region): boolean {
    if (region !== "inside") {
      return false;
    }
    const pan = event.button === 1 || (event.button === 0 && event.shiftKey);
    if (event.button === 0 && !pan && this.slices.phaseSettings && this.hud.hitPivot(p.x, p.y, 5)) {
      this.drag = { kind: "pivot", id: event.pointerId };
    } else if (event.button === 0 && !pan && sliceAxes(this.mouse).length) {
      this.drag = { kind: "slice", id: event.pointerId };
      this.pickSlice(p);
    } else if (pan) {
      this.drag = { kind: "pan", id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    } else if (event.button === 0 && this.mouse === "zoom") {
      this.drag = { kind: "band", id: event.pointerId, x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    } else {
      return false;
    }
    return true;
  }

  /** Classic keymap: the button's role in the current nmrDraw mouse mode. */
  private classicDown(event: PointerEvent, p: { x: number; y: number }, region: Region): boolean {
    const id = event.pointerId;
    // The pivot line can be dragged while a slice is phased, in any mode.
    if (region === "inside" && event.button === 0 && this.slices.phaseSettings && this.hud.hitPivot(p.x, p.y, 5)) {
      this.drag = { kind: "pivot", id };
      return true;
    }
    const role: ButtonRole = buttonRole(this.mouse, region, event.button);
    switch (role) {
      case "select":
        if (sliceAxes(this.mouse).length) {
          this.drag = { kind: "slice", id };
          this.pickSlice(p);
        } else {
          this.drag = { kind: "locate", id };
          this.locate(p, false);
        }
        return true;
      case "pan":
        this.drag = { kind: "pan", id, x: event.clientX, y: event.clientY, moved: false };
        return true;
      case "zoom":
        this.drag = { kind: "band", id, x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        return true;
      case "phasePivot": {
        const axis = pivotAxisOf(region);
        if (axis === null || (axis === 1 && this.vector)) {
          return false;
        }
        this.drag = { kind: "borderPivot", id, axis };
        this.borderPivot(axis, p, false);
        return true;
      }
      case "scale":
      case "offset": {
        const { gain, offset } = this.slices.gainOffset;
        this.drag = { kind: "scale", id, x: p.x, y: p.y, gain, offset, what: role };
        return true;
      }
      case "movePoint1":
      case "movePoint2":
      case "moveBoth": {
        const at = this.locationCoord(p);
        if (at === null) {
          return false;
        }
        const which = role === "movePoint1" ? 1 : role === "movePoint2" ? 2 : 0;
        this.drag = { kind: "point", id, which, last: at };
        this.movePoint(which, at, at);
        return true;
      }
      case "selectPlane1":
      case "selectPlane2":
        if (this.onSelectOverlayPlane) {
          this.onSelectOverlayPlane(role === "selectPlane1" ? 1 : 2);
        } else {
          this.onMessage?.("1D Location ▸ Select Plane: open the Overlay workspace to compare planes");
        }
        return false;
      case "saveInfo":
        this.locate(p, true);
        return false;
      case "corner": {
        const grip = boxGrip(this.zoomBox, p);
        if (grip && this.zoomBox) {
          this.drag = { kind: "box", id, grip };
        } else {
          this.zoomBox = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
          this.drag = { kind: "box", id, grip: { x: "x1", y: "y1" } };
        }
        this.hud.setRubberBand(this.zoomBox);
        return true;
      }
      case "center":
        if (!this.zoomBox) {
          return false;
        }
        this.drag = { kind: "boxMove", id, x: p.x, y: p.y };
        this.moveBoxCenter(p);
        return true;
      case "clickZoom":
        this.clickZoom(p);
        return false;
      case "exit":
        this.setMouseMode("none");
        return false;
      case "statistics":
        this.zoomStatistics();
        return false;
      case "full":
        this.zoomFull();
        return false;
      case "zoomMode":
        this.setMouseMode("zoom");
        return false;
      case "insertPeak": {
        const hit = this.pane.peaks.hitTest(p.x, p.y, this.camera);
        if (hit >= 0) {
          this.pane.peaks.setSelected(hit);
          this.drag = { kind: "peak", id, index: hit, moved: false };
          return true;
        }
        const pt = this.camera.screenToPoint(p.x, p.y);
        this.onPeakInsert?.(pt);
        return false;
      }
      case "modifyPeak": {
        const hit = this.pane.peaks.hitTest(p.x, p.y, this.camera);
        if (hit >= 0) {
          this.pane.peaks.setSelected(hit);
          this.drag = { kind: "peak", id, index: hit, moved: false };
          return true;
        }
        return false;
      }
      case "deletePeak": {
        const hit = this.pane.peaks.hitTest(p.x, p.y, this.camera);
        if (hit >= 0) {
          this.onPeakDelete?.(hit);
        }
        return false;
      }
      case "editMode":
        this.onTogglePeakLabels?.();
        return false;
      default:
        return false;
    }
  }

  private readonly onPointerMove = (event: PointerEvent) => {
    const p = this.plotPoint(event);
    const drag = this.drag;
    if (drag && drag.id === event.pointerId) {
      this.dragTo(drag, p, event);
    }
    if (this.frame && this.inside(p)) {
      this.hud.setCursor(p);
      if (this.mouse === "peakEdit" && !drag) {
        this.pane.peaks.setHovered(this.pane.peaks.hitTest(p.x, p.y, this.camera));
      }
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

  private dragTo(drag: Drag, p: { x: number; y: number }, event: PointerEvent): void {
    switch (drag.kind) {
      case "band": {
        const q = this.clampToPlot(p);
        drag.x1 = q.x;
        drag.y1 = q.y;
        this.hud.setRubberBand(drag);
        break;
      }
      case "pan":
        this.camera.panBy(event.clientX - drag.x, event.clientY - drag.y);
        drag.x = event.clientX;
        drag.y = event.clientY;
        drag.moved = true;
        break;
      case "slice":
        this.pickSlice(this.clampToPlot(p));
        break;
      case "pivot":
        this.movePivot(this.clampToPlot(p), false);
        break;
      case "borderPivot":
        this.borderPivot(drag.axis, p, false);
        break;
      case "box":
        if (this.zoomBox) {
          const q = this.clampToPlot(p);
          if (drag.grip.x) {
            this.zoomBox[drag.grip.x] = q.x;
          }
          if (drag.grip.y) {
            this.zoomBox[drag.grip.y] = q.y;
          }
          this.hud.setRubberBand(this.zoomBox);
        }
        break;
      case "boxMove":
        this.moveBoxCenter(p);
        break;
      case "scale": {
        // Column slices (vertical) scale and move sideways; rows up and down.
        const vertical = this.slices.activeSlice?.axis === 1;
        const { width, height } = this.camera.viewportSize;
        const d = vertical ? p.x - drag.x : drag.y - p.y;
        if (drag.what === "scale") {
          this.slices.setGainOffset(drag.gain * Math.exp(d / 100), drag.offset);
        } else {
          // A 1D file's offset is a fraction of its full height: the trace follows the pointer when zoomed.
          const { y0, y1 } = this.camera.view;
          const shown = this.vector ? (y1 - y0) / VECTOR_ROWS : 1;
          this.slices.setGainOffset(drag.gain, drag.offset + (d / (vertical ? width : height)) * shown);
        }
        break;
      }
      case "point": {
        const at = this.locationCoord(p);
        if (at !== null) {
          this.movePoint(drag.which, at, drag.last);
          drag.last = at;
        }
        break;
      }
      case "locate":
        this.locate(this.clampToPlot(p), false);
        break;
      case "peak": {
        // Hot-path peak drag: mutates PeakLayer typed array directly (zero React commits).
        const q = this.clampToPlot(p);
        const ppm = this.camera.screenToPpm(q.x, q.y);
        if (Number.isFinite(ppm.x) && Number.isFinite(ppm.y)) {
          this.pane.peaks.setPeakPosition(drag.index, ppm.x, ppm.y);
          drag.moved = true;
        }
        break;
      }
    }
  }

  private readonly onPointerUp = (event: PointerEvent) => {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) {
      return;
    }
    this.drag = null;
    this.container.releasePointerCapture?.(event.pointerId);
    if (drag.kind === "band") {
      this.hud.setRubberBand(this.zoomBox);
      if (event.type === "pointerup" && this.camera.zoomToRect(drag.x0, drag.y0, drag.x1, drag.y1)) {
        this.commitView();
      }
    } else if (drag.kind === "pivot") {
      this.movePivot(this.clampToPlot(this.plotPoint(event)), true);
    } else if (drag.kind === "borderPivot") {
      this.borderPivot(drag.axis, this.plotPoint(event), true);
    } else if (drag.kind === "pan" && drag.moved) {
      this.commitView();
    } else if (drag.kind === "scale" && this.vector) {
      const { gain, offset } = this.slices.gainOffset;
      this.setTraceScale(gain, offset);
    } else if (drag.kind === "peak") {
      if (drag.moved && event.type === "pointerup") {
        const pt = this.camera.screenToPoint(this.clampToPlot(this.plotPoint(event)).x, this.clampToPlot(this.plotPoint(event)).y);
        this.onPeakMove?.(drag.index, pt);
      } else {
        this.onPeakSelect?.(drag.index);
      }
    } else if (drag.kind === "box" && this.zoomBox) {
      const b = this.zoomBox;
      if (Math.abs(b.x1 - b.x0) < 3 || Math.abs(b.y1 - b.y0) < 3) {
        this.zoomBox = null;
        this.hud.setRubberBand(null);
      }
    }
  };

  private pickSlice(p: { x: number; y: number }): void {
    if (this.vector) {
      // A 1D file has one row: Select shows it again after Append 1D or a processed trace.
      if (this.slices.getSlice(0) !== this.vector.slice) {
        this.drawVector();
      }
      return;
    }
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

  /**
   * A slice mode's Phase Pivot: a left click on the border below the plot
   * sets the X pivot at that column, beside it the Y pivot at that row
   * (nmrDraw "Outside: [Phase Pivot]"). While that axis is phased the slices
   * re-phase at once; otherwise the pivot is reported on release.
   */
  private borderPivot(axis: PhaseAxis, p: { x: number; y: number }, settled: boolean): void {
    const q = this.clampToPlot(p);
    const ppm = this.camera.screenToPpm(q.x, q.y);
    const at = axis === 0 ? ppm.x : ppm.y;
    if (!Number.isFinite(at)) {
      return;
    }
    const phase = this.slices.phaseSettings;
    if (phase && phase.axis === axis) {
      this.slices.setPhase({ ...phase, pivotPpm: at });
      this.onPivotDrag?.(at, settled);
    } else if (settled) {
      this.onPivotSet?.(axis, at);
    }
  }

  /** 2D Location: the crosshair at `p`, its position and intensity; with `save`, a line for the Information window. */
  private locate(p: { x: number; y: number }, save: boolean): void {
    const frame = this.frame;
    const axes = this.camera.calibration;
    if (!frame || !axes) {
      return;
    }
    const q = this.camera.screenToPoint(p.x, p.y);
    const x = Math.min(Math.max(0, Math.round(q.x)), frame.width - 1);
    const y = Math.min(Math.max(0, Math.round(q.y)), frame.height - 1);
    const value = (this.vector ? this.vectorValue(x) : frame.data[y * frame.width + x]) ?? 0;
    const [ux, uy] = this.units;
    const text =
      `X ${x + 1} (${formatAxisValue(pointToUnit(x, axes[0], ux), ux, 3)}) ` +
      (this.vector ? "" : `Y ${y + 1} (${formatAxisValue(pointToUnit(y, axes[1], uy), uy, 2)}) `) +
      `Intensity ${value.toExponential(4)}`;
    this.hud.setCursor(this.vector ? this.vectorScreen(x) : this.camera.pointToScreen(x, y));
    if (save) {
      this.onInfo?.(text);
    } else {
      this.onMessage?.(text);
    }
  }

  // ---- 1D Location ----

  private startLocation(): void {
    const slice = this.slices.activeSlice;
    if (!slice) {
      return;
    }
    const v = this.camera.view;
    const [a, b] = slice.axis === 0 ? [v.x0, v.x1] : [v.y0, v.y1];
    this.location = { axis: slice.axis, p1: a + (b - a) * LOCATION_SPAN, p2: a + (b - a) * (1 - LOCATION_SPAN) };
    this.updateLocationMarkers();
    this.reportLocation();
  }

  /** The plane point along the 1D Location axis under `p`, or null. */
  private locationCoord(p: { x: number; y: number }): number | null {
    if (!this.location) {
      return null;
    }
    const q = this.camera.screenToPoint(p.x, p.y);
    return this.location.axis === 0 ? q.x : q.y;
  }

  private movePoint(which: 0 | 1 | 2, at: number, last: number): void {
    const loc = this.location;
    if (!loc) {
      return;
    }
    if (which === 1) {
      loc.p1 = at;
    } else if (which === 2) {
      loc.p2 = at;
    } else {
      loc.p1 += at - last;
      loc.p2 += at - last;
    }
    this.updateLocationMarkers();
    this.reportLocation();
  }

  private updateLocationMarkers(): void {
    const loc = this.location;
    if (!loc) {
      return;
    }
    const axis = loc.axis === 0 ? "x" : "y";
    const screen = (pt: number) => (loc.axis === 0 ? this.camera.pointToScreen(pt, 0).x : this.camera.pointToScreen(0, pt).y);
    this.hud.setMarkers([
      { axis, at: screen(loc.p1), label: "1" },
      { axis, at: screen(loc.p2), label: "2" },
    ]);
  }

  /** The two points' positions, intensities and distance, on the status line. */
  private reportLocation(): void {
    const loc = this.location;
    const slice = this.slices.activeSlice;
    const plane = this.camera.calibration?.[loc?.axis ?? 0];
    if (!loc || !slice || !plane) {
      return;
    }
    const describe = (pt: number) => {
      const ppm = pointToPpm(pt, plane);
      const i = Math.round(this.sliceIndex(slice, pt));
      const v = slice.re[Math.min(Math.max(0, i), slice.re.length - 1)] ?? 0;
      return { ppm, v };
    };
    const a = describe(loc.p1);
    const b = describe(loc.p2);
    const dHz = Math.abs(a.ppm - b.ppm) * plane.obsMhz;
    this.onMessage?.(
      `1: ${a.ppm.toFixed(3)} ppm ${a.v.toExponential(3)}  2: ${b.ppm.toFixed(3)} ppm ${b.v.toExponential(3)}  ` +
        `Δ ${Math.abs(a.ppm - b.ppm).toFixed(3)} ppm (${dHz.toFixed(1)} Hz)`,
    );
  }

  // ---- 2D / 1D Zoom ----

  private moveBoxCenter(p: { x: number; y: number }): void {
    const b = this.zoomBox;
    if (!b) {
      return;
    }
    const dx = p.x - (b.x0 + b.x1) / 2;
    const dy = p.y - (b.y0 + b.y1) / 2;
    this.zoomBox = { x0: b.x0 + dx, x1: b.x1 + dx, y0: b.y0 + dy, y1: b.y1 + dy };
    this.hud.setRubberBand(this.zoomBox);
  }

  /**
   * Click to Zoom: the view becomes the box (2D), or the box's span along the
   * slice (1D); without a box, ×2 about `p`. On a 1D file both modes zoom to
   * the box, its intensities included, as in nmrDraw.
   */
  private clickZoom(p: { x: number; y: number }): void {
    const b = this.zoomBox;
    const one = this.vector ? !b : this.mouse === "zoom1D";
    if (!b) {
      const before = this.camera.view;
      this.camera.zoomAt(p.x, p.y, 2);
      const after = this.camera.view;
      if (one) {
        this.camera.setView(
          this.oneDAxis() === 0 ? { ...after, y0: before.y0, y1: before.y1 } : { ...after, x0: before.x0, x1: before.x1 },
          { record: true },
        );
      }
      this.commitView();
      return;
    }
    if (!one) {
      if (this.camera.zoomToRect(b.x0, b.y0, b.x1, b.y1)) {
        this.commitView();
      }
      return;
    }
    const v = this.camera.view;
    const a = this.camera.screenToPoint(Math.min(b.x0, b.x1), Math.max(b.y0, b.y1));
    const c = this.camera.screenToPoint(Math.max(b.x0, b.x1), Math.min(b.y0, b.y1));
    this.camera.setView(this.oneDAxis() === 0 ? { ...v, x0: a.x, x1: c.x } : { ...v, y0: a.y, y1: c.y }, { record: true });
    this.commitView();
  }

  /** Full 2D, or Full 1D (the whole slice axis, the other axis kept). */
  private zoomFull(): void {
    if (this.mouse !== "zoom1D" || this.vector) {
      this.fullView();
      return;
    }
    const v = this.camera.view;
    const full = this.camera.dataBounds;
    this.camera.setView(this.oneDAxis() === 0 ? { ...v, x0: full.x0, x1: full.x1 } : { ...v, y0: full.y0, y1: full.y1 }, {
      record: true,
    });
    this.commitView();
  }

  /** The axis 1D Zoom works along: the active slice's, else X. */
  private oneDAxis(): PhaseAxis {
    return this.slices.activeSlice?.axis ?? 0;
  }

  /** Click for Statistics: of the box (or the view) on the plane, or of the active slice inside it. */
  private zoomStatistics(): void {
    const frame = this.frame;
    if (!frame) {
      return;
    }
    const { width, height } = this.camera.viewportSize;
    const b = this.zoomBox ?? { x0: 0, y0: 0, x1: width, y1: height };
    const lo = this.camera.screenToPoint(Math.min(b.x0, b.x1), Math.max(b.y0, b.y1));
    const hi = this.camera.screenToPoint(Math.max(b.x0, b.x1), Math.min(b.y0, b.y1));
    const clampX = (v: number) => Math.min(Math.max(0, Math.round(v)), frame.width - 1);
    const clampY = (v: number) => Math.min(Math.max(0, Math.round(v)), frame.height - 1);
    const [x0, x1, y0, y1] = [clampX(lo.x), clampX(hi.x), clampY(lo.y), clampY(hi.y)];
    let label: string;
    let values: Generator<number>;
    const slice = this.slices.activeSlice;
    if ((this.mouse === "zoom1D" || this.vector) && slice) {
      const [p0, p1] = slice.axis === 0 ? [lo.x, hi.x] : [lo.y, hi.y];
      const [i0, i1] = [this.sliceIndex(slice, p0), this.sliceIndex(slice, p1)].sort((m, n) => m - n) as [number, number];
      const a = Math.max(0, Math.round(i0));
      const z = Math.min(slice.re.length - 1, Math.round(i1));
      label = `1D points ${a + 1}–${z + 1}`;
      values = (function* () {
        for (let i = a; i <= z; i++) {
          yield slice.re[i]!;
        }
      })();
    } else {
      label = `X ${x0 + 1}–${x1 + 1}, Y ${y0 + 1}–${y1 + 1}`;
      values = (function* () {
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            yield frame.data[y * frame.width + x]!;
          }
        }
      })();
    }
    const st = statistics(values);
    const e = (v: number) => v.toExponential(4);
    this.onInfo?.(`Statistics ${label}: N ${st.n} Min ${e(st.min)} Max ${e(st.max)} Mean ${e(st.mean)} RMS ${e(st.rms)}`);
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

  /**
   * The wheel. Classic (nmrDraw): over the plot one notch is one plane (up:
   * the next); over an axis strip one notch multiplies (up) or divides (down)
   * First by Factor; Ctrl+wheel zooms. Modern: the wheel zooms. Each step is
   * one store write, which reaches the engine and the fields through
   * `store.subscribe`: no React render (invariant 5).
   */
  private readonly onWheel = (event: WheelEvent) => {
    if (!this.frame) {
      return;
    }
    const p = this.plotPoint(event);
    const region = this.regionAt(p);
    const s = this.store.getState();
    const meta = activeSpectrum(s);
    // Planes are stepped along the first axis that is not on the plot: Y for an XZ plane.
    const stepAxis = hiddenAxes(s.plane)[0]!;
    const planes = meta && meta.dims >= 3 ? (meta.axes[stepAxis]?.size ?? 1) : 1;
    const action = wheelAction(this.keymap, region, event.ctrlKey || event.metaKey, planes);
    // A 1D file has no contour threshold to change.
    if (action === "none" || (action === "threshold" && this.vector)) {
      return;
    }
    event.preventDefault();
    if (action === "zoom") {
      const { y0, y1 } = this.camera.view;
      this.camera.zoomAt(p.x, p.y, Math.exp(-event.deltaY * 0.002));
      if (this.vector) {
        // Along X only: the zero line stays where it is.
        this.camera.setView({ ...this.camera.view, y0, y1 });
      }
      if (this.wheelTimer !== null) {
        clearTimeout(this.wheelTimer);
      }
      this.wheelTimer = setTimeout(() => {
        this.wheelTimer = null;
        this.commitView();
      }, WHEEL_SETTLE_MS);
      return;
    }
    const { steps, carry } = wheelSteps(this.wheelCarry, event.deltaY, event.deltaMode);
    this.wheelCarry = carry;
    if (!steps) {
      return;
    }
    if (action === "plane") {
      const key = POSITION_KEYS[stepAxis]!;
      s.actions.selectPlane({ [key]: s.plane[key] + steps });
    } else if (s.contour.levels) {
      s.actions.setContourLevels(thresholdStep(s.contour.levels, steps));
    }
  };
  /** The GL canvas (for data attributes). */
  get canvas(): HTMLCanvasElement {
    return this.glCanvas;
  }
}

/** 1.4826 × the median absolute value of (a sample of) `data`: the noise when the backend sent none. */
export function madNoise(data: Float32Array): number {
  const step = Math.max(1, Math.floor(data.length / 65536));
  const abs: number[] = [];
  for (let i = 0; i < data.length; i += step) {
    const v = Math.abs(data[i]!);
    if (Number.isFinite(v)) {
      abs.push(v);
    }
  }
  if (!abs.length) {
    return 0;
  }
  abs.sort((a, b) => a - b);
  return 1.4826 * abs[Math.floor(abs.length / 2)]!;
}

function sameView(a: ViewRect, b: ViewRect): boolean {
  const eps = 1e-9;
  return (
    Math.abs(a.x0 - b.x0) < eps && Math.abs(a.x1 - b.x1) < eps && Math.abs(a.y0 - b.y0) < eps && Math.abs(a.y1 - b.y1) < eps
  );
}
