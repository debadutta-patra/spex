// NmrDrawPane: the nmrDraw plot pane. Like @spex/canvas Plane2DPane it draws
// one plane as contours, a pixmap, or both, with superimposed 1D traces; it
// also shows a texture that is already in the shared TexturePool, so planes
// prefetched by PlaneStepper are drawn without a second upload.

import {
  type Camera2D,
  type ContextManager,
  Contour2DShader,
  type ContourLevels,
  DEFAULT_BACKGROUND,
  type Pane,
  type PaneRect,
  type PaneRenderContext,
  PeakLayer,
  Pixmap2DShader,
  type PlaneDrawMode,
  type PlaneSource,
  type PlaneTexture,
  type Rgba,
  type Trace1DRenderer,
} from "@spex/canvas";

export class NmrDrawPane implements Pane {
  readonly id: string;
  rect: PaneRect;
  background: Rgba = DEFAULT_BACKGROUND;
  visible = true;
  readonly contour: Contour2DShader;
  readonly pixmap: Pixmap2DShader;
  readonly peaks: PeakLayer;
  private plane: PlaneTexture | null = null;
  private drawMode: PlaneDrawMode = "contour";
  private readonly unsubscribe: () => void;

  constructor(
    private readonly manager: ContextManager,
    readonly camera: Camera2D,
    readonly traces: Trace1DRenderer,
    id = "main",
  ) {
    this.id = id;
    this.rect = { x: 0, y: 0, width: 1, height: 1 };
    this.contour = new Contour2DShader(manager);
    this.pixmap = new Pixmap2DShader(manager);
    this.peaks = new PeakLayer(manager);
    this.unsubscribe = camera.subscribe(() => manager.requestRender());
  }

  get mode(): PlaneDrawMode {
    return this.drawMode;
  }

  setMode(mode: PlaneDrawMode): void {
    this.drawMode = mode;
    this.manager.requestRender();
  }

  setRect(rect: PaneRect): void {
    this.rect = { ...rect };
    this.camera.setViewport(rect.width, rect.height);
    this.manager.requestRender();
  }

  get texture(): PlaneTexture | null {
    return this.plane;
  }

  /** Uploads `source` under `key` in the shared pool and shows it. */
  setPlane(key: string, source: PlaneSource): PlaneTexture {
    const texture = this.manager.textures.upload(key, source);
    this.showTexture(texture);
    return texture;
  }

  /** Shows a texture already in the pool (null shows nothing). */
  showTexture(texture: PlaneTexture | null): void {
    this.plane = texture;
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
    this.traces.draw(ctx, this.camera);
    this.peaks.draw(ctx, this.camera);
  }

  dispose(): void {
    this.unsubscribe();
    this.peaks.dispose();
    this.traces.dispose();
    this.pixmap.dispose();
  }
}
