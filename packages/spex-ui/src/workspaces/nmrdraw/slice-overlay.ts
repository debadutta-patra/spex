// SliceOverlay: 1D slices superimposed on the plane, live phasing and the
// trial-processing trace (P1-07b). Imperative only: every update goes to
// Trace1DRenderer buffers/uniforms and the HUD pivot, never to React.
//
// An X slice is drawn along the plane's X axis with its zero line on the
// row it was taken from; a Y slice runs bottom to top with its zero line on
// its column. Both follow the camera, so they stay registered while zooming.
//
// Slices (P1-25): one active slice per axis (yellow X, cyan Y), and any
// number of appended ones (Append 1D, `a`: nmrDraw keeps the current slice
// in green and the next pick becomes the active one). Live phasing acts on
// the active and appended slices of its axis alike, each through its own
// trace buffer (P1-22 phases them together). A slice records where its
// samples can be read back (`source`: Write, NMRPipe Command) and the raw
// vector it came from (`raw`: Auto-Process 1D processes that one). The 1D
// Z-Axis and A-Axis vectors (`Z`, `A`) are drawn across the plot at the
// cursor row.
//
// A 1D file has no plane: its trace is the X slice, over the whole plot
// (`setWholePlot`, `vector-view.ts`). All traces share the plot's scale, but
// for one of the other domain, which gets a scale of its own.

import {
  type AxisCalibration,
  type Camera2D,
  type HudOverlay2D,
  pointToPpm,
  ppmToPoint,
  resolveAlong,
  type Rgba,
  type Trace1DRenderer,
  type TraceAlong,
  type TraceSpec,
} from "@spex/canvas";
import type { Dsp } from "@spex/dsp-wasm";
import type { AxisMetadata, Slice1DFrame } from "@spex/protocol";

import type { PhaseAxis, PhaseSettings } from "../../state/nmrdraw";
import { fmtPhase } from "./com-script";
import { VECTOR_AMPLITUDE, vectorRange } from "./vector-view";

/** Fraction of the plot height (or width) the largest plane value spans. */
export const SLICE_AMPLITUDE = 0.35;

/** The colours a SliceOverlay draws with (1D Settings sets them). */
export type SliceColors = Record<"x" | "y" | "trial" | "appended" | "appendedY" | "z" | "a" | "zero", Rgba>;

/** A trace as it is drawn over the current view. */
export interface DrawnTrace extends Pick<TraceSpec, "data" | "valueRange"> {
  id: string;
  /** Which of the {@link SliceColors} it is drawn in. */
  color: keyof SliceColors;
  /** Point indices at the left and right edge of the plot. */
  along: [number, number];
}

/** nmrDraw's defaults: Active 1D yellow, X/Y-Axis 1D green, Z violet, A magenta, Zero Line orange. */
export const DEFAULT_SLICE_COLORS: SliceColors = {
  x: [1, 1, 0, 1],
  y: [1, 1, 0, 1],
  trial: [1, 0.45, 0.75, 0.95],
  // nmrDraw's 1D colours: X/Y-Axis 1D green, Z-Axis 1D violet, A-Axis 1D magenta.
  appended: [0.3, 0.88, 0.35, 1],
  appendedY: [0.3, 0.88, 0.35, 1],
  z: [0.93, 0.51, 0.93, 1],
  a: [1, 0.2, 1, 1],
  zero: [1, 0.65, 0, 0.8],
};

/** Where a slice's samples can be read back: a physical axis of a file, through `coords` (points). */
export interface SliceSource {
  path: string;
  axis: number;
  /** Point index on each physical axis (X, Y, Z, A); `axis`'s own is ignored. */
  coords: number[];
}

export interface Slice {
  axis: PhaseAxis;
  /** Point index on the other display axis (the row of an X slice, the column of a Y slice). */
  at: number;
  re: Float32Array;
  /** Imaginary part when the axis is complex; null means rebuild it by HT. */
  im: Float32Array | null;
  cal: AxisCalibration;
  /** The file vector these samples are (the dataset, or a processed result). */
  source?: SliceSource;
  /** The dataset vector the slice was picked from. */
  raw?: SliceSource;
  /** Drawn point for point on the plane axis rather than registered by ppm. */
  pointAxis?: boolean;
  /** What processed it (`proc1d.com`, an NMRPipe Command), if anything. */
  processedBy?: string;
  /** How the slice's points sit in the vector `PS` phased (null: the same points). */
  psFrame?: PsFrame | null;
  /** Time or frequency domain, when the axis says it. */
  domain?: AxisDomain;
}

export type AxisDomain = AxisMetadata["domain"];

/** Whether two axes give every point the same shift. */
export function sameAxis(a: AxisCalibration, b: AxisCalibration): boolean {
  return a.size === b.size && a.swHz === b.swHz && a.origHz === b.origHz && a.obsMhz === b.obsMhz;
}

/**
 * Where a slice's points sit in the vector NMRPipe's `PS` phased: `PS` runs
 * right after `FT`, over all `ftSize` points, and `EXT` may keep only some of
 * them, from 0-based `offset`. `PS -p1` spreads over `ftSize` points, so a
 * slice of `n` points shows only `n / ftSize` of it, shifted by `offset`.
 */
export interface PsFrame {
  ftSize: number;
  offset: number;
}

/** The `PsFrame` of an axis whose header records `NDFTSIZE` (and `NDX1`), else null. */
export function psFrameOf(axis: Partial<Pick<AxisMetadata, "ftSize" | "extX1">>): PsFrame | null {
  const ftSize = axis.ftSize ?? 0;
  if (!(ftSize > 0)) {
    return null;
  }
  return { ftSize, offset: Math.max(0, (axis.extX1 ?? 1) - 1) };
}

/**
 * The `PS` over the whole transformed vector (what a script's `PS` takes)
 * for `ps` over a slice of `n` points: `p1 * ftSize / n`, and `p0` less the
 * first-order phase the extracted-away points before the slice took. The
 * slice's point `j` is the vector's point `offset + j`.
 */
export function slicePsToFull(ps: { p0: number; p1: number }, n: number, frame: PsFrame | null | undefined): { p0: number; p1: number } {
  if (!frame || n <= 0 || frame.ftSize < n) {
    return ps;
  }
  const p1 = (ps.p1 * frame.ftSize) / n;
  return { p0: ps.p0 - (p1 * frame.offset) / frame.ftSize, p1 };
}

/**
 * The row's P1 (kept in the script's units: degrees across the whole
 * transformed vector) as degrees across a slice of `n` points.
 */
export function sliceP1(p1: number, n: number, frame: PsFrame | null | undefined): number {
  return !frame || n <= 0 || frame.ftSize < n ? p1 : (p1 * n) / frame.ftSize;
}

/** Inverse of {@link slicePsToFull}: the slice's `PS` for the whole vector's. */
export function fullPsToSlice(ps: { p0: number; p1: number }, n: number, frame: PsFrame | null | undefined): { p0: number; p1: number } {
  if (!frame || n <= 0 || frame.ftSize < n) {
    return ps;
  }
  return { p0: ps.p0 + (ps.p1 * frame.offset) / frame.ftSize, p1: (ps.p1 * n) / frame.ftSize };
}

/** What `setSlice` records besides the samples. */
export type SliceExtra = Pick<Slice, "source" | "raw" | "pointAxis" | "processedBy">;

/** A 1D Z-Axis or A-Axis vector: through the cube at a plane point. */
export interface AxisVector {
  which: "z" | "a";
  at: { x: number; y: number };
  data: Float32Array;
}

/** Splits a slice frame into real and imaginary parts (flag bit 0: interleaved). */
export function sliceParts(frame: Slice1DFrame): { re: Float32Array; im: Float32Array | null } {
  if (!(frame.flags & 1)) {
    return { re: frame.data, im: null };
  }
  const n = frame.data.length >> 1;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    re[i] = frame.data[2 * i]!;
    im[i] = frame.data[2 * i + 1]!;
  }
  return { re, im };
}

/**
 * Value range `[bottom, top]` that puts value 0 at `frac` (0 = bottom/left,
 * 1 = top/right) of the pane when `span` is the whole pane's value extent.
 */
export function baselineRange(frac: number, span: number): [number, number] {
  return [-frac * span, (1 - frac) * span];
}

function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

/**
 * `PS -p0/-p1` values for a phase given at a pivot point of an `n`-point
 * vector (spex-core `PsFlags::from_pivot`: p1 rounded first).
 */
export function psFromPivot(p0AtPivot: number, p1: number, pivot: number | undefined, n: number): { p0: number; p1: number } {
  const r1 = round4(p1);
  const p0 = pivot === undefined || n <= 0 ? p0AtPivot : p0AtPivot - (r1 * pivot) / n;
  return { p0: round4(p0) || 0, p1: r1 || 0 };
}

/** The `PS` text for these values (spex-core `PsFlags` Display). */
export function psText(p0: number, p1: number, dsp?: Dsp | null): string {
  return dsp ? dsp.psFlags(p0, p1) : `PS -p0 ${fmtPhase(p0)} -p1 ${fmtPhase(p1)}`;
}

export interface SliceOverlayOptions {
  camera: Camera2D;
  hud: HudOverlay2D;
  traces: Trace1DRenderer;
}

export class SliceOverlay {
  private readonly camera: Camera2D;
  private readonly hud: HudOverlay2D;
  private readonly traces: Trace1DRenderer;
  private readonly slices: Partial<Record<PhaseAxis, Slice>> = {};
  private appendedSlices: { id: string; slice: Slice }[] = [];
  private appendCount = 0;
  private lastAxis: PhaseAxis | null = null;
  private readonly vectors: Partial<Record<"z" | "a", AxisVector>> = {};
  private trial: { data: Float32Array; cal: AxisCalibration | null; axis: PhaseAxis } | null = null;
  private span = 1;
  private colors: SliceColors = { ...DEFAULT_SLICE_COLORS };
  /** 1D modes' Scale (outside middle button): multiplies the slices' height. */
  private gain = 1;
  /** 1D modes' Offset (outside right button): moves the zero line, as a fraction of the pane. */
  private offset = 0;
  /** 1D Settings ▸ Relative Scaling: each slice scaled to its own largest value. */
  private relative = false;
  /** 1D Settings ▸ Zero Line. */
  private zeroLines = true;
  /** A 1D file: the traces fill the plot, whose X axis is in this domain, instead of standing on a plane's rows. */
  private wholePlot: AxisDomain | null = null;
  private dsp: Dsp | null = null;
  private phase: PhaseSettings | null = null;
  private readonly unsubscribe: () => void;

  constructor(options: SliceOverlayOptions) {
    this.camera = options.camera;
    this.hud = options.hud;
    this.traces = options.traces;
    this.unsubscribe = this.camera.subscribe(() => this.updateRanges());
  }

  /** Sets the value scale from the plane's largest magnitude. */
  setScale(maxAbs: number): void {
    this.span = this.spanOf(maxAbs) ?? 1;
    this.updateRanges();
  }

  /**
   * Traces over the whole plot, with an X axis in `domain` (a 1D file), or
   * (null) on the rows and columns of a plane. Set it before the scale.
   */
  setWholePlot(domain: AxisDomain | null): void {
    this.wholePlot = domain;
  }

  /** Scale and offset of the slices (hot: uniforms only). */
  setGainOffset(gain: number, offset: number): void {
    this.gain = gain > 0 && Number.isFinite(gain) ? gain : 1;
    this.offset = Number.isFinite(offset) ? offset : 0;
    this.updateRanges();
  }

  get gainOffset(): { gain: number; offset: number } {
    return { gain: this.gain, offset: this.offset };
  }

  /** 1D Settings: colours, Relative Scaling and Zero Line. */
  setDisplay({
    colors,
    relativeScaling,
    zeroLine,
  }: {
    colors?: Partial<SliceColors>;
    relativeScaling?: boolean;
    zeroLine?: boolean;
  }): void {
    if (colors) {
      this.colors = { ...this.colors, ...colors };
      for (const axis of [0, 1] as const) {
        if (this.slices[axis]) {
          this.traces.updateTrace(traceId(axis), { color: this.colors[axis === 0 ? "x" : "y"] });
          this.traces.updateTrace(zeroId(axis), { color: this.colors.zero });
        }
      }
      for (const { id, slice } of this.appendedSlices) {
        this.traces.updateTrace(id, { color: slice.axis === 0 ? this.colors.appended : this.colors.appendedY });
      }
      for (const v of Object.values(this.vectors)) {
        this.traces.updateTrace(vectorId(v.which), { color: this.colors[v.which] });
      }
    }
    if (relativeScaling !== undefined) {
      this.relative = relativeScaling;
    }
    if (zeroLine !== undefined && zeroLine !== this.zeroLines) {
      this.zeroLines = zeroLine;
      for (const axis of [0, 1] as const) {
        this.syncZeroLine(axis);
      }
    }
    this.updateRanges();
  }

  setDsp(dsp: Dsp | null): void {
    this.dsp = dsp;
    this.redrawPhased();
  }

  get hasDsp(): boolean {
    return this.dsp !== null;
  }

  getSlice(axis: PhaseAxis): Slice | undefined {
    return this.slices[axis];
  }

  /** The values at the bottom and top of the plot for the X slice, or null without one. */
  get plotRange(): [number, number] | null {
    const slice = this.slices[0];
    return slice ? this.sliceRange(slice) : null;
  }

  /** The samples drawn for the slice along `axis`: phased while phasing is On. */
  shownData(axis: PhaseAxis): Float32Array | undefined {
    return this.slices[axis] ? this.traces.getTrace(traceId(axis))?.data : undefined;
  }

  /** The traces along X and their zero line as they are drawn now (phased, scaled, zoomed), the lowest first. */
  drawnAlongX(): DrawnTrace[] {
    const colors = new Map<string, keyof SliceColors>([
      [traceId(0), "x"],
      [zeroId(0), "zero"],
      ...this.appendedSlices.filter((a) => a.slice.axis === 0).map((a) => [a.id, "appended"] as const),
    ]);
    if (this.trial?.axis === 0) {
      colors.set("trial", "trial");
    }
    return this.traces.ids.flatMap((id) => {
      const color = colors.get(id);
      const spec = this.traces.getTrace(id);
      return color && spec ? [{ id, color, data: spec.data, valueRange: spec.valueRange, along: resolveAlong(spec, this.camera) }] : [];
    });
  }

  /** The slice picked or processed last, if it is still shown. */
  get activeSlice(): Slice | undefined {
    return this.lastAxis === null ? undefined : this.slices[this.lastAxis];
  }

  /** The appended slices, oldest first. */
  get appended(): readonly Slice[] {
    return this.appendedSlices.map((a) => a.slice);
  }

  /** Shows a slice along `axis` taken at point `at` of the other axis; it becomes the active slice. */
  setSlice(axis: PhaseAxis, at: number, frame: Slice1DFrame, cal: AxisMetadata | AxisCalibration, extra: SliceExtra = {}): void {
    const { re, im } = sliceParts(frame);
    const slice: Slice = {
      axis,
      at,
      re,
      im,
      cal: { size: re.length, swHz: cal.swHz, origHz: cal.origHz, obsMhz: cal.obsMhz },
      psFrame: "ftSize" in cal ? psFrameOf(cal) : null,
      ...("domain" in cal ? { domain: cal.domain } : {}),
      ...extra,
    };
    this.slices[axis] = slice;
    this.lastAxis = axis;
    this.traces.setTrace(traceId(axis), {
      axis: axis === 0 ? "x" : "y",
      data: this.phasedData(slice) ?? re,
      color: this.colors[axis === 0 ? "x" : "y"],
      valueRange: this.sliceRange(slice),
      along: this.alongFor(slice),
    });
    this.syncZeroLine(axis);
  }

  /**
   * Append 1D: keeps the current slice (the one picked last), drawn in the
   * appended colour, so the next pick adds one (nmrDraw's `a`). A slice of
   * the other axis stays as it is. Returns how many were kept (0 or 1).
   */
  append(): number {
    const axis = this.lastAxis;
    const slice = axis === null ? undefined : this.slices[axis];
    this.lastAxis = null;
    if (axis === null || !slice) {
      return 0;
    }
    this.traces.removeTrace(traceId(axis));
    this.traces.removeTrace(zeroId(axis));
    delete this.slices[axis];
    const id = `slice-appended-${++this.appendCount}`;
    this.appendedSlices.push({ id, slice });
    this.traces.setTrace(id, {
      axis: axis === 0 ? "x" : "y",
      data: this.phasedData(slice) ?? slice.re,
      color: axis === 0 ? this.colors.appended : this.colors.appendedY,
      valueRange: this.sliceRange(slice),
      along: this.alongFor(slice),
    });
    return 1;
  }

  removeSlice(axis: PhaseAxis): void {
    delete this.slices[axis];
    if (this.lastAxis === axis) {
      this.lastAxis = null;
    }
    this.traces.removeTrace(traceId(axis));
    this.traces.removeTrace(zeroId(axis));
  }

  /** Delete 1D: every slice, appended ones and Z/A vectors included. */
  clearSlices(): void {
    this.removeSlice(0);
    this.removeSlice(1);
    for (const a of this.appendedSlices) {
      this.traces.removeTrace(a.id);
    }
    this.appendedSlices = [];
    this.clearVectors();
  }

  /** Shows the 1D Z-Axis or A-Axis vector through plane point `at`, across the plot at its row. */
  setVector(which: "z" | "a", at: { x: number; y: number }, data: Float32Array): void {
    this.vectors[which] = { which, at: { ...at }, data };
    this.traces.setTrace(vectorId(which), {
      axis: "x",
      data,
      color: this.colors[which],
      valueRange: this.vectorRange(this.vectors[which]),
      along: [-0.5, data.length - 0.5],
    });
  }

  getVector(which: "z" | "a"): AxisVector | undefined {
    return this.vectors[which];
  }

  clearVectors(): void {
    for (const which of ["z", "a"] as const) {
      delete this.vectors[which];
      this.traces.removeTrace(vectorId(which));
    }
  }

  /** Live phasing settings, or null to show the raw slices. Hot path: buffers and the HUD only. */
  setPhase(phase: PhaseSettings | null): void {
    this.phase = phase ? { ...phase } : null;
    if (phase) {
      const cal = this.pivotCalOf(this.refSlice(phase.axis), phase.axis);
      const ppm = phase.pivotPpm ?? (cal ? pointToPpm(0, cal) : null);
      this.hud.setPivot(ppm === null ? null : { axis: phase.axis === 0 ? "x" : "y", ppm });
    } else {
      this.hud.setPivot(null);
    }
    this.redrawPhased();
  }

  get phaseSettings(): PhaseSettings | null {
    return this.phase ? { ...this.phase } : null;
  }

  /** Pivot point index for `phase` in its slice (or the plane axis), or undefined (point 0). */
  pivotPoint(phase: PhaseSettings | null = this.phase): undefined | number {
    return phase ? this.pivotIn(this.refSlice(phase.axis), phase) : undefined;
  }

  /**
   * How the pivot of `axis` maps to points: `cal` converts its ppm to a point
   * index, `size` is the phased vector's length (the slider's range).
   */
  pivotScale(axis: PhaseAxis): { cal: AxisCalibration; size: number } | null {
    const slice = this.refSlice(axis);
    const cal = this.pivotCalOf(slice, axis);
    return cal ? { cal, size: slice?.re.length ?? cal.size } : null;
  }

  /** The slice the phase's pivot and size refer to: the active one on `axis`, else the newest appended one. */
  private refSlice(axis: PhaseAxis): Slice | undefined {
    const active = this.slices[axis];
    if (active) {
      return active;
    }
    for (let i = this.appendedSlices.length - 1; i >= 0; i--) {
      const { slice } = this.appendedSlices[i]!;
      if (slice.axis === axis) {
        return slice;
      }
    }
    return undefined;
  }

  /**
   * The calibration that maps a pivot ppm to points of `slice`: its own, or
   * the plane axis' for a slice drawn point for point (a processed FID row:
   * the pivot clicked at plot point k is point k of the row, as in nmrDraw).
   */
  private pivotCalOf(slice: Slice | undefined, axis: PhaseAxis): AxisCalibration | null {
    if (slice && !slice.pointAxis) {
      return slice.cal;
    }
    return this.camera.calibration?.[axis] ?? slice?.cal ?? null;
  }

  /** `phase`'s pivot as a point of `slice`, or undefined (point 0). */
  private pivotIn(slice: Slice | undefined, phase: PhaseSettings): number | undefined {
    if (phase.pivotPpm === null) {
      return undefined;
    }
    const cal = this.pivotCalOf(slice, phase.axis);
    return cal ? ppmToPoint(phase.pivotPpm, cal) : undefined;
  }

  /** Points in the vector `phase` acts on. */
  private vectorSize(axis: PhaseAxis): number {
    return this.refSlice(axis)?.re.length ?? this.camera.calibration?.[axis]?.size ?? 0;
  }

  /** `PS` values and text for `phase` (default: the live phase). */
  ps(phase: PhaseSettings | null = this.phase): { p0: number; p1: number; text: string } | null {
    if (!phase) {
      return null;
    }
    // The row's P0 is the phase at the pivot, and its P1 is in the script's units (across the
    // whole transformed vector); the slice may hold only part of that vector (EXT).
    const n = this.vectorSize(phase.axis);
    const frame = this.refSlice(phase.axis)?.psFrame;
    const full = slicePsToFull(psFromPivot(phase.p0, sliceP1(phase.p1, n, frame), this.pivotPoint(phase), n), n, frame);
    const p0 = round4(full.p0) || 0;
    const p1 = round4(full.p1) || 0;
    return { p0, p1, text: psText(p0, p1, this.dsp) };
  }

  /** The row phase (P0 at the pivot, P1 in the script's units) for a script's `PS -p0 ps0 -p1 ps1`, keeping `base`'s pivot and axis. */
  phaseFromPs(ps0: number, ps1: number, base: PhaseSettings): PhaseSettings {
    const pivot = this.pivotPoint(base);
    const n = this.vectorSize(base.axis);
    const { p0: s0, p1: s1 } = fullPsToSlice({ p0: ps0, p1: ps1 }, n, this.refSlice(base.axis)?.psFrame);
    const p0 = pivot === undefined || n <= 0 ? s0 : s0 + (s1 * pivot) / n;
    return { ...base, p0: Math.round(p0 * 1e4) / 1e4, p1: ps1 };
  }

  /** Overlays a trial result. `cal` registers it on the plane's ppm axis; null spreads it over the view. */
  setTrial(data: Float32Array, cal: AxisCalibration | null, axis: PhaseAxis = 0): void {
    this.trial = { data, cal, axis };
    this.traces.setTrace("trial", {
      axis: axis === 0 ? "x" : "y",
      data,
      color: this.colors.trial,
      valueRange: this.trialRange(),
      along: this.trialAlong(),
      lineWidth: 1.5,
    });
  }

  clearTrial(): void {
    this.trial = null;
    this.traces.removeTrace("trial");
  }

  get hasTrial(): boolean {
    return this.trial !== null;
  }

  dispose(): void {
    this.unsubscribe();
  }

  // ---- internals ----

  private phasedData(slice: Slice): Float32Array | null {
    const phase = this.phase;
    if (!phase || phase.axis !== slice.axis || !this.dsp) {
      return null;
    }
    // Each slice through its own pivot point: appended slices may differ in length.
    const pivot = this.pivotIn(slice, phase);
    const p1 = sliceP1(phase.p1, slice.re.length, slice.psFrame);
    return this.dsp.phase1d(slice.re, slice.im ?? undefined, phase.p0, p1, pivot, phase.zfht);
  }

  private redrawPhased(): void {
    for (const axis of [0, 1] as const) {
      const slice = this.slices[axis];
      if (slice) {
        this.traces.setTraceData(traceId(axis), this.phasedData(slice) ?? slice.re);
      }
    }
    for (const { id, slice } of this.appendedSlices) {
      this.traces.setTraceData(id, this.phasedData(slice) ?? slice.re);
    }
  }

  /** Zero line on the slice's row/column, following the camera. */
  private valueRange(axis: PhaseAxis, at: number): [number, number] {
    const v = this.camera.view;
    const frac = axis === 0 ? (at - v.y0) / (v.y1 - v.y0) : (at - v.x0) / (v.x1 - v.x0);
    // The trace keeps its screen height while the other axis zooms.
    return this.scaledRange(frac, this.span);
  }

  /** The pane's value extent at which `maxAbs` has its height, or null without a usable maximum. */
  private spanOf(maxAbs: number): number | null {
    return maxAbs > 0 && Number.isFinite(maxAbs) ? maxAbs / (this.wholePlot ? VECTOR_AMPLITUDE : SLICE_AMPLITUDE) : null;
  }

  /** A slice's value range: the plane's scale, or its own with Relative Scaling. */
  private sliceRange(slice: Slice): [number, number] {
    if (this.wholePlot) {
      const own = this.relative || this.otherDomain(slice);
      const span = own ? (this.spanOf(maxAbsOf(slice.re)) ?? this.span) : this.span;
      return vectorRange(this.camera.view, span, this.gain, this.offset);
    }
    if (!this.relative) {
      return this.valueRange(slice.axis, slice.at);
    }
    const v = this.camera.view;
    const frac = slice.axis === 0 ? (slice.at - v.y0) / (v.y1 - v.y0) : (slice.at - v.x0) / (v.x1 - v.x0);
    return this.scaledRange(frac, this.spanOf(maxAbsOf(slice.re)) ?? this.span);
  }

  /** On a 1D file's plot: a FID beside its spectrum, or the reverse. Neither height nor axis can be shared. */
  private otherDomain(slice: Pick<Slice, "domain">): boolean {
    return this.wholePlot !== null && slice.domain !== undefined && slice.domain !== this.wholePlot;
  }

  /** Baseline at `frac` (plus the 1D Offset) for a pane spanning `span` (over the 1D Scale). */
  private scaledRange(frac: number, span: number): [number, number] {
    return baselineRange((Number.isFinite(frac) ? frac : 0.5) + this.offset, span / this.gain);
  }

  /** Shows or hides the zero line under the active slice on `axis`. */
  private syncZeroLine(axis: PhaseAxis): void {
    const slice = this.slices[axis];
    if (!slice || !this.zeroLines) {
      this.traces.removeTrace(zeroId(axis));
      return;
    }
    this.traces.setTrace(zeroId(axis), {
      axis: axis === 0 ? "x" : "y",
      data: new Float32Array(2),
      color: this.colors.zero,
      valueRange: this.sliceRange(slice),
      along: [0, 1],
    });
  }

  /** The slice's own point range under the camera's view of the plane axis. */
  private alongFor(slice: Pick<Slice, "cal" | "axis" | "pointAxis" | "domain">): TraceAlong {
    const { cal, axis } = slice;
    const plane = this.camera.calibration?.[axis];
    if (!plane || slice.pointAxis || sameAxis(plane, cal)) {
      return axis === 0 ? "camera-x" : "camera-y";
    }
    const v = this.camera.view;
    const [a, b] = axis === 0 ? [v.x0, v.x1] : [v.y0, v.y1];
    if (this.otherDomain(slice)) {
      // The whole vector over the whole axis.
      const at = (p: number) => ((p + 0.5) * cal.size) / plane.size - 0.5;
      return [at(a), at(b)];
    }
    return [ppmToPoint(pointToPpm(a, plane), cal), ppmToPoint(pointToPpm(b, plane), cal)];
  }

  /** A Z/A vector: zero line on its row, scaled to its own largest value. */
  private vectorRange(v: AxisVector | undefined): [number, number] {
    let max = 0;
    for (const x of v?.data ?? []) {
      max = Math.max(max, Math.abs(x));
    }
    const span = max > 0 ? max / SLICE_AMPLITUDE : 1;
    const view = this.camera.view;
    const frac = v ? (v.at.y - view.y0) / (view.y1 - view.y0) : 0.5;
    return baselineRange(Number.isFinite(frac) ? frac : 0.5, span);
  }

  private trialRange(): [number, number] {
    if (this.wholePlot) {
      const span = this.spanOf(this.trial ? maxAbsOf(this.trial.data) : 0) ?? this.span;
      return vectorRange(this.camera.view, span, this.gain, this.offset);
    }
    const slice = this.trial ? this.slices[this.trial.axis] : undefined;
    if (slice) {
      return this.valueRange(slice.axis, slice.at);
    }
    let max = 0;
    for (const v of this.trial?.data ?? []) {
      max = Math.max(max, Math.abs(v));
    }
    return baselineRange(0.5, max > 0 ? max / SLICE_AMPLITUDE : 1);
  }

  private trialAlong(): TraceAlong {
    const t = this.trial;
    if (!t) {
      return "camera-x";
    }
    if (t.cal) {
      return this.alongFor({ cal: t.cal, axis: t.axis });
    }
    return [-0.5, t.data.length - 0.5];
  }

  private updateRanges(): void {
    for (const axis of [0, 1] as const) {
      const slice = this.slices[axis];
      if (slice) {
        const valueRange = this.sliceRange(slice);
        this.traces.updateTrace(traceId(axis), { valueRange, along: this.alongFor(slice) });
        if (this.zeroLines) {
          this.traces.updateTrace(zeroId(axis), { valueRange });
        }
      }
    }
    for (const { id, slice } of this.appendedSlices) {
      this.traces.updateTrace(id, { valueRange: this.sliceRange(slice), along: this.alongFor(slice) });
    }
    for (const v of Object.values(this.vectors)) {
      this.traces.updateTrace(vectorId(v.which), { valueRange: this.vectorRange(v) });
    }
    if (this.trial) {
      this.traces.updateTrace("trial", { valueRange: this.trialRange(), along: this.trialAlong() });
    }
  }
}

/** The largest finite magnitude in `data` (0 when there is none). */
export function maxAbsOf(data: Float32Array): number {
  let max = 0;
  for (const x of data) {
    const a = Math.abs(x);
    if (a > max && Number.isFinite(a)) {
      max = a;
    }
  }
  return max;
}

function traceId(axis: PhaseAxis): string {
  return axis === 0 ? "slice-x" : "slice-y";
}

function zeroId(axis: PhaseAxis): string {
  return axis === 0 ? "zero-x" : "zero-y";
}

function vectorId(which: "z" | "a"): string {
  return `vector-${which}`;
}
