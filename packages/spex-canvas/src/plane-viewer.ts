// PlaneViewer: the Phase 0 single-plane viewer, now a thin wrapper over the
// P1-06 engine (ContextManager + TexturePool + Pixmap2DShader + Camera2D).
//
// It keeps the Phase 0 API and look (a log-scaled two-colour pixmap of the
// whole plane filling the canvas), and gains tiling above MAX_TEXTURE_SIZE.
// New code should compose the engine directly (see Plane2DPane).

import type { PlaneFrame } from "@spex/protocol";

import { classicLut } from "./color";
import { ContextManager } from "./context-manager";
import { defaultLevels, type PlaneLevels } from "./levels";
import { Plane2DPane } from "./plane-pane";

export { WebGLUnavailableError } from "./context-manager";

const PLANE_KEY = "plane-viewer";

export class PlaneViewer {
  readonly manager: ContextManager;
  readonly pane: Plane2DPane;
  private levels: PlaneLevels = { threshold: 0, maxAbs: 0 };

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.manager = new ContextManager(canvas);
    this.pane = new Plane2DPane(this.manager, {
      id: "plane",
      rect: { x: 0, y: 0, width: 1, height: 1 },
      mode: "pixmap",
    });
    this.pane.pixmap.setLut(classicLut());
    this.manager.addPane(this.pane);
  }

  /** Largest texture edge this GPU accepts; larger planes are tiled. */
  get maxTextureSize(): number {
    return this.manager.maxTextureSize;
  }

  /** Uploads a real plane and resets levels to {@link defaultLevels}. */
  setPlane(frame: PlaneFrame): void {
    if (frame.flags & 1) {
      throw new Error("Complex-interleaved planes are not supported yet");
    }
    if (frame.data.length !== frame.width * frame.height) {
      throw new Error(`Plane has ${frame.data.length} values, expected ${frame.width * frame.height}`);
    }
    this.pane.setPlane(PLANE_KEY, frame, { resetLevels: false });
    this.pane.camera.setView(this.pane.camera.dataBounds);
    this.setLevels(defaultLevels(frame));
  }

  getLevels(): PlaneLevels {
    return { ...this.levels };
  }

  /** Changes the intensity mapping: a uniform update and one redraw. */
  setLevels(levels: PlaneLevels): void {
    this.levels = { ...levels };
    this.pane.pixmap.setScale({ ...levels, log: true });
  }

  /** Matches the drawing buffer to the canvas's CSS size times devicePixelRatio. */
  resize(devicePixelRatio = globalThis.devicePixelRatio || 1): void {
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    this.pane.setRect({ x: 0, y: 0, width, height });
    this.manager.resize(devicePixelRatio);
  }

  requestRender(): void {
    this.manager.requestRender();
  }

  /** Draws immediately. */
  render(): void {
    this.manager.render();
  }

  takeErrors(): number[] {
    return this.manager.takeErrors();
  }

  dispose(): void {
    this.pane.dispose();
    this.manager.dispose();
  }
}
