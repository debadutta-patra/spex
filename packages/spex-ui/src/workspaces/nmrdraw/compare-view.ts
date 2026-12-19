// The compare pane (P1-30): a second, read-only plane drawn beside the main
// view, as nmrDraw's resampling mode is used (the reconstruction of
// subsampled data next to the full-data spectrum, docs/specs/P1_NUS.md §0.2).
//
// It owns its own WebGL2 context, pane and HUD. With `follow`, it shows the
// same ppm region as the main view: the main camera's listener maps the view
// through ppm into this plane's points and sets this camera directly (hot
// path: no React, no store; invariant 5).

import {
  type AxisCalibration,
  Camera2D,
  ContextManager,
  defaultContourLevels,
  HudOverlay2D,
  Plane2DPane,
  pointToPpm,
  ppmToPoint,
  type ViewRect,
} from "@spex/canvas";
import type { PlaneFrame, SpectrumMetadata } from "@spex/protocol";

import { NMRDRAW_FACTOR, PLOT_MARGINS } from "./plane-controller";

/** `view` (points of `from`) as points of `to`, through ppm. */
export function mapView(view: ViewRect, from: [AxisCalibration, AxisCalibration], to: [AxisCalibration, AxisCalibration]): ViewRect {
  const x = [view.x0, view.x1].map((p) => ppmToPoint(pointToPpm(p, from[0]), to[0]));
  const y = [view.y0, view.y1].map((p) => ppmToPoint(pointToPpm(p, from[1]), to[1]));
  return { x0: Math.min(x[0]!, x[1]!), x1: Math.max(x[0]!, x[1]!), y0: Math.min(y[0]!, y[1]!), y1: Math.max(y[0]!, y[1]!) };
}

export class CompareView {
  readonly camera = new Camera2D();
  readonly manager: ContextManager;
  readonly pane: Plane2DPane;
  readonly hud: HudOverlay2D;
  private unfollow: (() => void) | null = null;
  private readonly observer: ResizeObserver;

  constructor(container: HTMLElement, glCanvas: HTMLCanvasElement, hudCanvas: HTMLCanvasElement) {
    this.manager = new ContextManager(glCanvas);
    this.pane = new Plane2DPane(this.manager, { id: "compare", rect: { x: 0, y: 0, width: 1, height: 1 }, camera: this.camera });
    this.manager.addPane(this.pane);
    this.hud = new HudOverlay2D(hudCanvas, this.camera, { margins: PLOT_MARGINS });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.resize();
  }

  /** Shows `frame` of `meta` (its first two axes), at full extent unless following. */
  setPlane(meta: SpectrumMetadata, frame: PlaneFrame): void {
    const [ax, ay] = meta.axes;
    if (!ax || !ay || frame.flags & 1 || frame.data.length !== frame.width * frame.height) {
      throw new Error(`${meta.path}: not a real 2D plane`);
    }
    this.camera.setData(frame.width, frame.height, [ax, ay]);
    this.pane.setPlane(`compare:${meta.id}`, frame, { resetLevels: false });
    this.pane.setContourLevels(defaultContourLevels(frame, NMRDRAW_FACTOR));
    this.hud.setLabels([ax.label, ay.label]);
    this.camera.setView(this.camera.dataBounds);
    this.manager.requestRender();
  }

  /** Shows the same ppm region as `main` from now on; null stops. */
  follow(main: Camera2D | null): void {
    this.unfollow?.();
    this.unfollow = null;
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
    this.unfollow = main.subscribe(sync);
    sync();
  }

  private resize(): void {
    const plot = this.hud.plotRect();
    this.pane.setRect({ x: 0, y: 0, width: plot.width, height: plot.height });
    const dpr = globalThis.devicePixelRatio || 1;
    this.manager.resize(dpr);
    this.hud.resize(dpr);
  }

  dispose(): void {
    this.unfollow?.();
    this.observer.disconnect();
    this.hud.dispose();
    this.pane.dispose();
    this.manager.dispose();
  }
}
