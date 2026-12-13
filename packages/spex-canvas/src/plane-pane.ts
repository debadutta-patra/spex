// Plane2DPane: a ready-made Pane that shows one plane through a Camera2D as
// contours, a pixmap, or both, with optional superimposed 1D traces.

import { Camera2D } from "./camera";
import { DEFAULT_BACKGROUND, type Rgba } from "./color";
import type { ContextManager, Pane, PaneRect, PaneRenderContext } from "./context-manager";
import { type ContourLevels, defaultContourLevels, defaultLevels } from "./levels";
import { Contour2DShader, Pixmap2DShader } from "./plane-shaders";
import type { PlaneSource, PlaneTexture } from "./texture-pool";
import type { Trace1DRenderer } from "./trace-renderer";

export type PlaneDrawMode = "contour" | "pixmap" | "both";

export interface Plane2DPaneOptions {
  id: string;
  rect: PaneRect;
  mode?: PlaneDrawMode;
  background?: Rgba;
  camera?: Camera2D;
  /** Traces drawn on top of the plane, sharing this pane's camera. */
  traces?: Trace1DRenderer;
}

export class Plane2DPane implements Pane {
  readonly id: string;
  rect: PaneRect;
  background: Rgba;
  visible = true;
  readonly camera: Camera2D;
  readonly contour: Contour2DShader;
  readonly pixmap: Pixmap2DShader;
  traces: Trace1DRenderer | null;
  private plane: PlaneTexture | null = null;
  private drawMode: PlaneDrawMode;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly manager: ContextManager,
    options: Plane2DPaneOptions,
  ) {
    this.id = options.id;
    this.rect = { ...options.rect };
    this.background = options.background ?? DEFAULT_BACKGROUND;
    this.drawMode = options.mode ?? "contour";
    this.camera = options.camera ?? new Camera2D();
    this.camera.setViewport(this.rect.width, this.rect.height);
    this.contour = new Contour2DShader(manager);
    this.pixmap = new Pixmap2DShader(manager);
    this.traces = options.traces ?? null;
    this.unsubscribe = this.camera.subscribe(() => manager.requestRender());
  }

  get mode(): PlaneDrawMode {
    return this.drawMode;
  }

  setMode(mode: PlaneDrawMode): void {
    this.drawMode = mode;
    this.manager.requestRender();
  }

  /** Moves/resizes the pane; the camera follows the new size. */
  setRect(rect: PaneRect): void {
    this.rect = { ...rect };
    this.camera.setViewport(rect.width, rect.height);
    this.manager.requestRender();
  }

  get texture(): PlaneTexture | null {
    return this.plane;
  }

  /**
   * Uploads a plane under `key` in the shared pool and, with `resetLevels`,
   * picks default contour levels and pixmap scaling for it.
   */
  setPlane(
    key: string,
    source: PlaneSource & { noiseMad?: number | null },
    { resetLevels = true }: { resetLevels?: boolean } = {},
  ): void {
    this.plane = this.manager.textures.upload(key, source);
    const { nx, ny } = this.camera.dataSize;
    if (nx !== source.width || ny !== source.height) {
      this.camera.setData(source.width, source.height, this.camera.calibration);
    }
    if (resetLevels) {
      const frame = { data: source.data, noiseMad: source.noiseMad ?? null };
      this.contour.setLevels(defaultContourLevels(frame));
      const { threshold, maxAbs } = defaultLevels(frame);
      this.pixmap.setScale({ threshold, maxAbs });
    }
    this.manager.requestRender();
  }

  setContourLevels(levels: ContourLevels): void {
    this.contour.setLevels(levels);
  }

  render(ctx: PaneRenderContext): void {
    if (this.plane) {
      if (this.drawMode !== "contour") {
        this.pixmap.draw(ctx, this.plane, this.camera);
      }
      if (this.drawMode !== "pixmap") {
        this.contour.draw(ctx, this.plane, this.camera);
      }
    }
    this.traces?.draw(ctx, this.camera);
  }

  dispose(): void {
    this.unsubscribe();
    this.pixmap.dispose();
  }
}
