// SliceOverlay: 1D slices superimposed on the plane, live phasing and the
// trial-processing trace (P1-07b). Imperative only: every update goes to
// Trace1DRenderer buffers/uniforms and the HUD pivot, never to React.
//
// An X slice is drawn along the plane's X axis with its zero line on the
// row it was taken from; a Y slice runs bottom to top with its zero line on
// its column. Both follow the camera, so they stay registered while zooming.

import {
  type AxisCalibration,
  type Camera2D,
  type HudOverlay2D,
  pointToPpm,
  ppmToPoint,
  type Rgba,
  type Trace1DRenderer,
  type TraceAlong,
} from "@spex/canvas";
import type { Dsp } from "@spex/dsp-wasm";
import type { AxisMetadata, Slice1DFrame } from "@spex/protocol";

import type { PhaseAxis, PhaseSettings } from "../../state/nmrdraw";
import { fmtPhase } from "./com-script";

/** Fraction of the plot height (or width) the largest plane value spans. */
export const SLICE_AMPLITUDE = 0.35;

const COLORS: Record<"x" | "y" | "trial", Rgba> = {
  x: [0.98, 0.84, 0.25, 1],
  y: [0.35, 0.85, 1, 1],
  trial: [1, 0.45, 0.75, 0.95],
};

export interface Slice {
  axis: PhaseAxis;
  /** Point index on the other display axis (the row of an X slice, the column of a Y slice). */
  at: number;
  re: Float32Array;
  /** Imaginary part when the axis is complex; null means rebuild it by HT. */
  im: Float32Array | null;
  cal: AxisCalibration;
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
  private trial: { data: Float32Array; cal: AxisCalibration | null; axis: PhaseAxis } | null = null;
  private span = 1;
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
    this.span = maxAbs > 0 && Number.isFinite(maxAbs) ? maxAbs / SLICE_AMPLITUDE : 1;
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

  /** Shows a slice along `axis` taken at point `at` of the other axis. */
  setSlice(axis: PhaseAxis, at: number, frame: Slice1DFrame, cal: AxisMetadata | AxisCalibration): void {
    const { re, im } = sliceParts(frame);
    const slice: Slice = { axis, at, re, im, cal: { size: re.length, swHz: cal.swHz, origHz: cal.origHz, obsMhz: cal.obsMhz } };
    this.slices[axis] = slice;
    this.traces.setTrace(traceId(axis), {
      axis: axis === 0 ? "x" : "y",
      data: this.phasedData(slice) ?? re,
      color: COLORS[axis === 0 ? "x" : "y"],
      valueRange: this.valueRange(axis, at),
      along: this.alongFor(slice.cal, axis),
    });
  }

  removeSlice(axis: PhaseAxis): void {
    delete this.slices[axis];
    this.traces.removeTrace(traceId(axis));
  }

  clearSlices(): void {
    this.removeSlice(0);
    this.removeSlice(1);
  }

  /** Live phasing settings, or null to show the raw slices. Hot path: buffers and the HUD only. */
  setPhase(phase: PhaseSettings | null): void {
    this.phase = phase ? { ...phase } : null;
    if (phase) {
      const cal = this.slices[phase.axis]?.cal ?? this.camera.calibration?.[phase.axis] ?? null;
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
    if (!phase || phase.pivotPpm === null) {
      return undefined;
    }
    const cal = this.slices[phase.axis]?.cal ?? this.camera.calibration?.[phase.axis];
    return cal ? ppmToPoint(phase.pivotPpm, cal) : undefined;
  }

  /** Points in the vector `phase` acts on. */
  private vectorSize(axis: PhaseAxis): number {
    return this.slices[axis]?.re.length ?? this.camera.calibration?.[axis]?.size ?? 0;
  }

  /** `PS` values and text for `phase` (default: the live phase). */
  ps(phase: PhaseSettings | null = this.phase): { p0: number; p1: number; text: string } | null {
    if (!phase) {
      return null;
    }
    const { p0, p1 } = psFromPivot(phase.p0, phase.p1, this.pivotPoint(phase), this.vectorSize(phase.axis));
    return { p0, p1, text: psText(p0, p1, this.dsp) };
  }

  /** The pivot-relative phase that gives `PS -p0 ps0 -p1 p1`, keeping `base`'s pivot and axis. */
  phaseFromPs(ps0: number, p1: number, base: PhaseSettings): PhaseSettings {
    const pivot = this.pivotPoint(base);
    const n = this.vectorSize(base.axis);
    const p0 = pivot === undefined || n <= 0 ? ps0 : ps0 + (p1 * pivot) / n;
    return { ...base, p0: Math.round(p0 * 1e4) / 1e4, p1 };
  }

  /** Overlays a trial result. `cal` registers it on the plane's ppm axis; null spreads it over the view. */
  setTrial(data: Float32Array, cal: AxisCalibration | null, axis: PhaseAxis = 0): void {
    this.trial = { data, cal, axis };
    this.traces.setTrace("trial", {
      axis: axis === 0 ? "x" : "y",
      data,
      color: COLORS.trial,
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
    const pivot = this.pivotPoint(phase);
    return this.dsp.phase1d(slice.re, slice.im ?? undefined, phase.p0, phase.p1, pivot, phase.zfht);
  }

  private redrawPhased(): void {
    for (const axis of [0, 1] as const) {
      const slice = this.slices[axis];
      if (slice) {
        this.traces.setTraceData(traceId(axis), this.phasedData(slice) ?? slice.re);
      }
    }
  }

  /** Zero line on the slice's row/column, following the camera. */
  private valueRange(axis: PhaseAxis, at: number): [number, number] {
    const v = this.camera.view;
    const frac = axis === 0 ? (at - v.y0) / (v.y1 - v.y0) : (at - v.x0) / (v.x1 - v.x0);
    // The trace keeps its screen height while the other axis zooms.
    return baselineRange(Number.isFinite(frac) ? frac : 0.5, this.span);
  }

  /** The slice's own point range under the camera's view of the plane axis. */
  private alongFor(cal: AxisCalibration, axis: PhaseAxis): TraceAlong {
    const plane = this.camera.calibration?.[axis];
    if (!plane) {
      return axis === 0 ? "camera-x" : "camera-y";
    }
    const v = this.camera.view;
    const [a, b] = axis === 0 ? [v.x0, v.x1] : [v.y0, v.y1];
    return [ppmToPoint(pointToPpm(a, plane), cal), ppmToPoint(pointToPpm(b, plane), cal)];
  }

  private trialRange(): [number, number] {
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
      return this.alongFor(t.cal, t.axis);
    }
    return [-0.5, t.data.length - 0.5];
  }

  private updateRanges(): void {
    for (const axis of [0, 1] as const) {
      const slice = this.slices[axis];
      if (slice) {
        this.traces.updateTrace(traceId(axis), {
          valueRange: this.valueRange(axis, slice.at),
          along: this.alongFor(slice.cal, axis),
        });
      }
    }
    if (this.trial) {
      this.traces.updateTrace("trial", { valueRange: this.trialRange(), along: this.trialAlong() });
    }
  }
}

function traceId(axis: PhaseAxis): string {
  return axis === 0 ? "slice-x" : "slice-y";
}
