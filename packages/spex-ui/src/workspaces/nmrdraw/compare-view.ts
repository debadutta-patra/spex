// The compare pane (P1-30, P1-33): a second, read-only plane drawn beside the
// main view, as nmrDraw's resampling mode is used (the reconstruction of
// subsampled data next to the full-data spectrum, docs/specs/P1_NUS.md §0.2).
//
// It owns its own WebGL2 context, pane and HUD, and draws with the store's
// contour colours and levels (nmrDraw's ramps), as the main view does. With
// `follow`, it shows the same ppm region as the main view, and on 3D/4D data
// the plane nearest the main view's (by ppm, on the same two axes). All of it happens in
// camera and store listeners: uniforms, a camera window or a plane fetch, no
// React render (invariant 5).

import {
  type AxisCalibration,
  Camera2D,
  type ContourLevels,
  CANVAS_THEMES,
  ContextManager,
  defaultContourLevels,
  HudOverlay2D,
  Plane2DPane,
  pointToPpm,
  ppmToPoint,
  type ViewRect,
} from "@spex/canvas";
import type { AxisMetadata, PlaneFrame, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";

import { canvasThemeOf } from "../../state/canvas-theme";
import { drawnLevels } from "../../state/contour";
import { planeLabel, samePlane } from "../../state/plane-axes";
import { DEFAULT_PLANE, type PlaneSelection, type SpexData, type SpexStore } from "../../state/store";
import { NMRDRAW_FACTOR, PLOT_MARGINS } from "./plane-controller";
import { planeRequest } from "./plane-stepper";

/** `view` (points of `from`) as points of `to`, through ppm. */
export function mapView(view: ViewRect, from: [AxisCalibration, AxisCalibration], to: [AxisCalibration, AxisCalibration]): ViewRect {
  const x = [view.x0, view.x1].map((p) => ppmToPoint(pointToPpm(p, from[0]), to[0]));
  const y = [view.y0, view.y1].map((p) => ppmToPoint(pointToPpm(p, from[1]), to[1]));
  return { x0: Math.min(x[0]!, x[1]!), x1: Math.max(x[0]!, x[1]!), y0: Math.min(y[0]!, y[1]!), y1: Math.max(y[0]!, y[1]!) };
}

/**
 * The plane index of `to` that matches plane `index` of `from` along one
 * axis: the nearest by ppm when both are frequency axes, the same index
 * otherwise; always inside `to` (0 when `to` has no such axis).
 */
export function matchPlaneIndex(index: number, from: AxisMetadata | undefined, to: AxisMetadata | undefined): number {
  if (!to || to.size <= 1) {
    return 0;
  }
  const mapped =
    from && from.domain !== "time" && to.domain !== "time" && from.obsMhz && to.obsMhz && from.swHz && to.swHz
      ? ppmToPoint(pointToPpm(index, from), to)
      : index;
  return Math.min(Math.max(0, Math.round(Number.isFinite(mapped) ? mapped : 0)), to.size - 1);
}

/**
 * The plane of `to` that matches the main view's selection on `from`: the
 * same two axes (the first two when `to` has not both), at the matching
 * positions along the others.
 */
export function matchPlane(sel: PlaneSelection, from: SpectrumMetadata | null, to: SpectrumMetadata): PlaneSelection {
  if (to.dims < 3) {
    return { ...DEFAULT_PLANE };
  }
  const at = (position: number, axis: number) => matchPlaneIndex(position, from?.axes[axis], to.axes[axis]);
  const both = !!to.axes[sel.xAxis] && !!to.axes[sel.yAxis];
  return {
    xAxis: both ? sel.xAxis : 0,
    yAxis: both ? sel.yAxis : 1,
    x: at(sel.x, 0),
    y: at(sel.y, 1),
    z: at(sel.z, 2),
    a: at(sel.a, 3),
  };
}

export class CompareView {
  readonly camera = new Camera2D();
  readonly manager: ContextManager;
  readonly pane: Plane2DPane;
  readonly hud: HudOverlay2D;
  private unfollow: (() => void) | null = null;
  private unbind: (() => void) | null = null;
  private readonly observer: ResizeObserver;
  private meta: SpectrumMetadata | null = null;
  private frame: PlaneFrame | null = null;
  /** The plane shown, of the compared spectrum. */
  private shown: PlaneSelection = { ...DEFAULT_PLANE };
  /** Takes over the main view's region (while following). */
  private sync: (() => void) | null = null;
  /** Bumped by every plane request: an older answer is dropped. */
  private ticket = 0;
  private disposed = false;
  private store: SpexStore | null = null;
  private provider: Pick<SpectrumDataProvider, "fetchPlane"> | null = null;

  constructor(
    container: HTMLElement,
    private readonly glCanvas: HTMLCanvasElement,
    hudCanvas: HTMLCanvasElement,
  ) {
    this.manager = new ContextManager(glCanvas);
    this.pane = new Plane2DPane(this.manager, { id: "compare", rect: { x: 0, y: 0, width: 1, height: 1 }, camera: this.camera });
    this.manager.addPane(this.pane);
    this.hud = new HudOverlay2D(hudCanvas, this.camera, { margins: PLOT_MARGINS });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.resize();
  }

  /** The plane shown, of the compared spectrum. */
  get plane(): PlaneSelection {
    return { ...this.shown };
  }

  /** Shows `frame`, the plane `at` of `meta`, at full extent unless following. */
  setPlane(meta: SpectrumMetadata, frame: PlaneFrame, at: PlaneSelection = DEFAULT_PLANE): void {
    const ax = meta.axes[at.xAxis];
    const ay = meta.axes[at.yAxis];
    if (!ax || !ay || frame.flags & 1 || frame.data.length !== frame.width * frame.height) {
      throw new Error(`${meta.path}: not a real 2D plane`);
    }
    const first = this.meta?.id !== meta.id;
    const otherAxes = first || at.xAxis !== this.shown.xAxis || at.yAxis !== this.shown.yAxis;
    this.meta = meta;
    this.frame = frame;
    this.shown = { ...at };
    this.glCanvas.dataset.plane = planeLabel(at);
    this.camera.setData(frame.width, frame.height, [ax, ay]);
    this.pane.setPlane(`compare:${meta.id}`, frame, { resetLevels: false });
    if (first) {
      // Until the store has levels (it has once the main view shows a plane).
      this.pane.setContourLevels(defaultContourLevels(frame, NMRDRAW_FACTOR));
    }
    if (otherAxes) {
      this.hud.setLabels([ax.label, ay.label]);
      this.camera.setView(this.camera.dataBounds);
      this.sync?.();
    }
    this.manager.requestRender();
  }

  /**
   * Draws with the store's contour colours and levels from now on, and with
   * `follow` on, fetches the plane matching the main view's
   * whenever it changes. Store listeners only: no React render.
   */
  bind(store: SpexStore, provider: Pick<SpectrumDataProvider, "fetchPlane">): void {
    this.unbind?.();
    const apply = (s: SpexData, prev: SpexData | null) => {
      const canvas = canvasThemeOf(s);
      if (!prev || canvas !== canvasThemeOf(prev)) {
        this.manager.setTheme(CANVAS_THEMES[canvas]);
        this.hud.setTheme(CANVAS_THEMES[canvas]);
      }
      if (!prev || s.contour.positiveRamp !== prev.contour.positiveRamp || s.contour.negativeRamp !== prev.contour.negativeRamp) {
        this.pane.contour.setStyle({ positiveRamp: s.contour.positiveRamp, negativeRamp: s.contour.negativeRamp });
        this.manager.requestRender();
      }
      if (s.contour.levels && (!prev || s.contour.levels !== prev.contour.levels || s.contour.signs !== prev.contour.signs)) {
        this.setLevels(drawnLevels(s.contour.levels, s.contour.signs));
      }
      if (this.unfollow && (!prev || s.plane !== prev.plane || s.activeId !== prev.activeId || s.spectra !== prev.spectra)) {
        void this.followPlane(s, provider);
      }
    };
    this.unbind = store.subscribe((s, prev) => apply(s, prev));
    this.store = store;
    this.provider = provider;
    apply(store.getState(), null);
  }

  private setLevels(levels: ContourLevels): void {
    this.pane.setContourLevels(levels);
    this.manager.requestRender();
  }

  /** Fetches and shows the plane matching the main view's (3D/4D); latest request wins. */
  private async followPlane(s: SpexData, provider: Pick<SpectrumDataProvider, "fetchPlane">): Promise<void> {
    const meta = this.meta;
    if (!meta || meta.dims < 3) {
      return;
    }
    const main = s.activeId ? (s.spectra[s.activeId] ?? null) : null;
    const want = matchPlane(s.plane, main, meta);
    if (samePlane(want, this.shown)) {
      this.ticket++;
      return;
    }
    const ticket = ++this.ticket;
    try {
      const frame = await provider.fetchPlane(meta.id, planeRequest(want));
      if (ticket === this.ticket && !this.disposed && this.meta === meta) {
        this.setPlane(meta, frame, want);
        delete this.glCanvas.dataset.error;
      }
    } catch (e) {
      if (ticket === this.ticket && !this.disposed) {
        this.glCanvas.dataset.error = e instanceof Error ? e.message : String(e);
      }
    }
  }

  /** Shows the same ppm region (and on 3D data the same plane) as `main` from now on; null stops. */
  follow(main: Camera2D | null): void {
    this.unfollow?.();
    this.unfollow = null;
    this.sync = null;
    if (!main) {
      return;
    }
    const sync = () => {
      const from = main.calibration;
      const to = this.camera.calibration;
      if (from && to) {
        this.camera.setView(mapView(main.view, from, to));
      }
    };
    this.sync = sync;
    this.unfollow = main.subscribe(sync);
    sync();
    if (this.store && this.provider) {
      void this.followPlane(this.store.getState(), this.provider);
    }
  }

  /** The frame shown (read only), or null before the first. */
  get planeFrame(): PlaneFrame | null {
    return this.frame;
  }

  private resize(): void {
    const plot = this.hud.plotRect();
    this.pane.setRect({ x: 0, y: 0, width: plot.width, height: plot.height });
    const dpr = globalThis.devicePixelRatio || 1;
    this.manager.resize(dpr);
    this.hud.resize(dpr);
  }

  dispose(): void {
    this.disposed = true;
    this.unfollow?.();
    this.unbind?.();
    this.observer.disconnect();
    this.hud.dispose();
    this.pane.dispose();
    this.manager.dispose();
  }
}
