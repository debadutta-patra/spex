// MultiOverlayCompositor: renders N 2D spectra aligned in chemical-shift (ppm)
// space inside one WebGL2 viewport without CPU resampling (P2-02).
//
// Each layer carries its own TexturePool texture, AxisCalibration, contour
// levels, threshold multiplier, positive/negative HSV ramps, pixmap LUT,
// opacity, visibility, and draw mode. Alignment maps the base camera's shared
// ppm viewport into each layer's point coordinates via `mapPpmViewToLayer`.

import { type AxisCalibration, pointToPpm, ppmToPoint } from "./axis";
import { Camera2D, type ViewRect } from "./camera";
import { type ColorLut, DEFAULT_BACKGROUND, type HsvRamp, type Rgba } from "./color";
import type { ContextManager, Pane, PaneRect, PaneRenderContext } from "./context-manager";
import type { ContourLevels } from "./levels";
import type { PlaneDrawMode } from "./plane-pane";
import { Contour2DShader, Pixmap2DShader, type PixmapScale } from "./plane-shaders";
import type { PlaneSource, PlaneTexture } from "./texture-pool";

export interface OverlayLayerSpec {
  id: string;
  textureKey: string;
  calibration: [AxisCalibration, AxisCalibration];
  nuclei: [string, string];
  levels: ContourLevels;
  /** Scales the layer's base `levels.fhi` without mutating it. */
  thresholdMultiplier: number;
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
  opacity: number;
  visible: boolean;
  drawMode: PlaneDrawMode;
  pixmapLut?: ColorLut;
  pixmapScale?: PixmapScale;
}

/** Normalizes a nucleus label for compatibility checks (e.g. " 1H " / "HN" -> "HN"). */
export function normalizeNucleus(label: string): string {
  return label.trim().toUpperCase();
}

/**
 * Checks whether a candidate layer's X/Y nuclei match the base layer's nuclei.
 * Returns null if compatible, or a user-facing rejection message if not.
 */
export function checkNucleiCompatibility(
  base: readonly [string, string],
  candidate: readonly [string, string],
): string | null {
  const bx = normalizeNucleus(base[0]);
  const by = normalizeNucleus(base[1]);
  const cx = normalizeNucleus(candidate[0]);
  const cy = normalizeNucleus(candidate[1]);
  if (bx && cx && bx !== cx) {
    return `X-axis nucleus mismatch: base is ${base[0]}, layer is ${candidate[0]}`;
  }
  if (by && cy && by !== cy) {
    return `Y-axis nucleus mismatch: base is ${base[1]}, layer is ${candidate[1]}`;
  }
  return null;
}

/**
 * Maps a point-space view rectangle of the base layer into the point-space view
 * rectangle of `layerCal` covering the exact same chemical-shift (ppm) bounds.
 */
export function mapPpmViewToLayer(
  baseView: ViewRect,
  baseCal: readonly [AxisCalibration, AxisCalibration],
  layerCal: readonly [AxisCalibration, AxisCalibration],
): ViewRect {
  const ppmX0 = pointToPpm(baseView.x0, baseCal[0]);
  const ppmX1 = pointToPpm(baseView.x1, baseCal[0]);
  const ppmY0 = pointToPpm(baseView.y0, baseCal[1]);
  const ppmY1 = pointToPpm(baseView.y1, baseCal[1]);
  return {
    x0: ppmToPoint(ppmX0, layerCal[0]),
    x1: ppmToPoint(ppmX1, layerCal[0]),
    y0: ppmToPoint(ppmY0, layerCal[1]),
    y1: ppmToPoint(ppmY1, layerCal[1]),
  };
}

/** Imperative ppm crosshair emitter for independent side-by-side panes (zero React commits). */
export class CrosshairBus {
  private readonly listeners = new Set<(ppm: { x: number; y: number } | null) => void>();

  subscribe(fn: (ppm: { x: number; y: number } | null) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(ppm: { x: number; y: number } | null): void {
    for (const fn of this.listeners) {
      fn(ppm);
    }
  }
}

interface LayerRuntime {
  spec: OverlayLayerSpec;
  texture: PlaneTexture;
  contour: Contour2DShader;
  pixmap: Pixmap2DShader;
}

export class MultiOverlayCompositor implements Pane {
  readonly id: string;
  rect: PaneRect;
  background: Rgba = DEFAULT_BACKGROUND;
  visible = true;
  readonly camera: Camera2D;

  private readonly layers: LayerRuntime[] = [];
  private readonly viewBuf = new Float32Array(4);
  private readonly unsubscribe: () => void;

  constructor(
    private readonly manager: ContextManager,
    options: { id?: string; rect?: PaneRect; camera?: Camera2D } = {},
  ) {
    this.id = options.id ?? "overlay";
    this.rect = options.rect ? { ...options.rect } : { x: 0, y: 0, width: 1, height: 1 };
    this.camera = options.camera ?? new Camera2D();
    this.camera.setViewport(this.rect.width, this.rect.height);
    this.unsubscribe = this.camera.subscribe(() => manager.requestRender());
  }

  setRect(rect: PaneRect): void {
    this.rect = { ...rect };
    this.camera.setViewport(rect.width, rect.height);
    this.manager.requestRender();
  }

  get layerCount(): number {
    return this.layers.length;
  }

  getLayers(): readonly OverlayLayerSpec[] {
    return this.layers.map((l) => l.spec);
  }

  /**
   * Adds or updates a layer. Throws if the layer's nuclei conflict with the
   * base (first) layer.
   */
  upsertLayer(spec: OverlayLayerSpec, source: PlaneSource): void {
    const existingIdx = this.layers.findIndex((l) => l.spec.id === spec.id);
    if (this.layers.length > 0 && existingIdx !== 0) {
      const base = this.layers[0]!.spec;
      const err = checkNucleiCompatibility(base.nuclei, spec.nuclei);
      if (err) {
        throw new Error(err);
      }
    }
    const texture = this.manager.textures.upload(spec.textureKey, source);
    if (existingIdx >= 0) {
      const rt = this.layers[existingIdx]!;
      rt.spec = { ...spec };
      rt.texture = texture;
      this.syncShaders(rt);
    } else {
      const rt: LayerRuntime = {
        spec: { ...spec },
        texture,
        contour: new Contour2DShader(this.manager),
        pixmap: new Pixmap2DShader(this.manager, spec.pixmapLut),
      };
      this.syncShaders(rt);
      this.layers.push(rt);
      if (this.layers.length === 1) {
        this.camera.setData(source.width, source.height, spec.calibration);
      }
    }
    this.manager.requestRender();
  }

  /** Updates styling/visibility uniforms of an existing layer without re-uploading texture data. */
  updateLayerStyle(id: string, patch: Partial<Omit<OverlayLayerSpec, "id" | "textureKey" | "calibration" | "nuclei">>): void {
    const rt = this.layers.find((l) => l.spec.id === id);
    if (!rt) {
      return;
    }
    rt.spec = { ...rt.spec, ...patch };
    this.syncShaders(rt);
    this.manager.requestRender();
  }

  /** Reorders layers to match `orderedIds`. */
  reorderLayers(orderedIds: readonly string[]): void {
    const map = new Map(this.layers.map((l) => [l.spec.id, l]));
    const next: LayerRuntime[] = [];
    for (const id of orderedIds) {
      const rt = map.get(id);
      if (rt) {
        next.push(rt);
        map.delete(id);
      }
    }
    for (const rt of map.values()) {
      next.push(rt);
    }
    this.layers.length = 0;
    this.layers.push(...next);
    if (this.layers.length > 0) {
      const base = this.layers[0]!;
      const prevPpmX0 = this.camera.calibration ? pointToPpm(this.camera.view.x0, this.camera.calibration[0]) : null;
      const prevPpmX1 = this.camera.calibration ? pointToPpm(this.camera.view.x1, this.camera.calibration[0]) : null;
      const prevPpmY0 = this.camera.calibration ? pointToPpm(this.camera.view.y0, this.camera.calibration[1]) : null;
      const prevPpmY1 = this.camera.calibration ? pointToPpm(this.camera.view.y1, this.camera.calibration[1]) : null;
      this.camera.setData(base.texture.width, base.texture.height, base.spec.calibration);
      if (prevPpmX0 !== null && prevPpmX1 !== null && prevPpmY0 !== null && prevPpmY1 !== null) {
        this.camera.setView({
          x0: ppmToPoint(prevPpmX0, base.spec.calibration[0]),
          x1: ppmToPoint(prevPpmX1, base.spec.calibration[0]),
          y0: ppmToPoint(prevPpmY0, base.spec.calibration[1]),
          y1: ppmToPoint(prevPpmY1, base.spec.calibration[1]),
        });
      }
    }
    this.manager.requestRender();
  }

  removeLayer(id: string): void {
    const idx = this.layers.findIndex((l) => l.spec.id === id);
    if (idx < 0) {
      return;
    }
    const [removed] = this.layers.splice(idx, 1);
    removed?.pixmap.dispose();
    if (idx === 0 && this.layers.length > 0) {
      const base = this.layers[0]!;
      this.camera.setData(base.texture.width, base.texture.height, base.spec.calibration);
    }
    this.manager.requestRender();
  }

  /** Screen coordinates of `(xPpm, yPpm)` in a specific layer's mapped space (for alignment verification). */
  ppmToLayerScreen(layerId: string, xPpm: number, yPpm: number): { x: number; y: number } | null {
    const base = this.layers[0];
    const target = this.layers.find((l) => l.spec.id === layerId);
    if (!base || !target) {
      return null;
    }
    const mapped = mapPpmViewToLayer(this.camera.view, base.spec.calibration, target.spec.calibration);
    const lx = ppmToPoint(xPpm, target.spec.calibration[0]);
    const ly = ppmToPoint(yPpm, target.spec.calibration[1]);
    const { width, height } = this.camera.viewportSize;
    const fx = (lx - mapped.x0) / (mapped.x1 - mapped.x0);
    const fy = (ly - mapped.y0) / (mapped.y1 - mapped.y0);
    return { x: fx * width, y: (1 - fy) * height };
  }

  render(ctx: PaneRenderContext): void {
    if (this.layers.length === 0) {
      return;
    }
    const base = this.layers[0]!;
    const baseView = this.camera.view;
    const baseCal = base.spec.calibration;

    for (let i = 0; i < this.layers.length; i++) {
      const rt = this.layers[i]!;
      if (!rt.spec.visible) {
        continue;
      }
      const viewRect = i === 0 ? baseView : mapPpmViewToLayer(baseView, baseCal, rt.spec.calibration);
      this.viewBuf[0] = viewRect.x0;
      this.viewBuf[1] = viewRect.y0;
      this.viewBuf[2] = viewRect.x1;
      this.viewBuf[3] = viewRect.y1;
      if (rt.spec.drawMode !== "contour") {
        rt.pixmap.draw(ctx, rt.texture, this.camera, this.viewBuf);
      }
      if (rt.spec.drawMode !== "pixmap") {
        rt.contour.draw(ctx, rt.texture, this.camera, this.viewBuf);
      }
    }
  }

  dispose(): void {
    this.unsubscribe();
    for (const rt of this.layers) {
      rt.pixmap.dispose();
    }
    this.layers.length = 0;
  }

  private syncShaders(rt: LayerRuntime): void {
    const mult = rt.spec.thresholdMultiplier > 0 && Number.isFinite(rt.spec.thresholdMultiplier) ? rt.spec.thresholdMultiplier : 1;
    rt.contour.setLevels({
      ...rt.spec.levels,
      fhi: rt.spec.levels.fhi * mult,
    });
    rt.contour.setStyle({
      positiveRamp: rt.spec.positiveRamp,
      negativeRamp: rt.spec.negativeRamp,
      opacity: rt.spec.opacity,
    });
    if (rt.spec.pixmapLut) {
      rt.pixmap.setLut(rt.spec.pixmapLut);
    }
    if (rt.spec.pixmapScale) {
      rt.pixmap.setScale(rt.spec.pixmapScale);
    }
  }
}
