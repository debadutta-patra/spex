// StripGridPane: renders many narrow 3D/4D contour strips inside one WebGL2
// ContextManager with a shared Y (ppm) camera, horizontal virtual scrolling
// bounded to `visible + 4` resident textures, and a 2D HUD match line (P2-03).

import { type AxisCalibration, axisTicksInRange, niceTickStep, pointToPpm, ppmToPoint } from "./axis";
import { Camera2D } from "./camera";
import { type ContextManager, type Pane, type PaneRect, type PaneRenderContext, paneToDevice } from "./context-manager";
import { formatTick } from "./hud";
import { type ContourLevels } from "./levels";
import { Contour2DShader, type ContourStyle } from "./plane-shaders";
import type { PlaneSource, PlaneTexture } from "./texture-pool";

type StripRamps = Pick<ContourStyle, "positiveRamp" | "negativeRamp">;

export interface StripSlotMeta {
  /** Unique texture key for this strip slot. */
  key: string;
  /** Primary label (e.g. peak `ASS`). */
  label: string;
  /** Secondary label (e.g. `Z ppm` or spectrum tag). */
  subLabel: string;
  /** The spectrum the strip is of, when several are compared: its name stands once over its strips, in its colour. */
  spectrum?: { key: string; name: string; color: string };
  /** Contour colours of its own, and the factor between the pane's contour levels and its. */
  ramps?: StripRamps;
  levelScale?: number;
  /** The strip's own vertical axis, where it is not the pane's: more points, or another range. */
  yAxis?: AxisCalibration;
  /** Strips side by side with the same group belong to one peak: one label over them, fainter lines between them. */
  group?: string;
  /** The strip's X axis: printed under it, with the position it is centred on, where a line is drawn. */
  center?: StripCenter;
}

export interface StripCenter {
  /** What is printed under the strip: the position, and the axis (`8.863`, `HN`). */
  text: string;
  axis: string;
  /** The position as a 0-based point of the axis, and the axis' size. */
  point: number;
  size: number;
}

/**
 * Where `center` lies in a strip of `width` points, 0 at its left edge and 1 at its right one.
 * The strip starts where the backend cuts it (`constant_window` in spex-service's `strips.rs`),
 * so at the ends of the axis, and between two points, it is not the middle. Null outside of it.
 */
export function stripCenterFraction(center: Pick<StripCenter, "point" | "size">, width: number): number | null {
  const start = Math.max(0, Math.min(center.size - width, Math.round(center.point - width / 2)));
  const at = (center.point - start + 0.5) / width;
  return at >= 0 && at <= 1 ? at : null;
}

export interface StripWindowRange {
  firstVisible: number;
  lastVisible: number;
  visibleCount: number;
  /** Inclusive buffer window `[keepStart, keepEnd]` with at most `visibleCount + 4` items. */
  keepStart: number;
  keepEnd: number;
}

/** Pure virtual-scroll window calculation guaranteeing `keepEnd - keepStart + 1 <= visibleCount + 4`. */
export function computeStripWindow(
  totalStrips: number,
  viewportWidth: number,
  scrollLeft: number,
  stripPitchPx: number,
): StripWindowRange {
  if (totalStrips <= 0 || viewportWidth <= 0 || stripPitchPx <= 0) {
    return { firstVisible: 0, lastVisible: -1, visibleCount: 0, keepStart: 0, keepEnd: -1 };
  }
  const firstVisible = Math.max(0, Math.min(totalStrips - 1, Math.floor(scrollLeft / stripPitchPx)));
  const lastVisible = Math.max(
    firstVisible,
    Math.min(totalStrips - 1, Math.ceil((scrollLeft + viewportWidth) / stripPitchPx) - 1),
  );
  const visibleCount = lastVisible - firstVisible + 1;
  const keepStart = Math.max(0, firstVisible - 2);
  const keepEnd = Math.min(totalStrips - 1, lastVisible + 2);
  return { firstVisible, lastVisible, visibleCount, keepStart, keepEnd };
}

export const STRIP_MARGINS = { left: 58, right: 8, top: 34, bottom: 34 };

export class StripGridPane implements Pane {
  readonly id: string;
  rect: PaneRect;
  visible = true;

  private readonly shader: Contour2DShader;
  private readonly sharedCamera = new Camera2D();
  private readonly viewBuf = new Float32Array(4);
  private slots: StripSlotMeta[] = [];
  private readonly textures = new Map<string, PlaneTexture>();
  private yCal: AxisCalibration | null = null;
  private yPoints = 1;
  private yView: [number, number] = [-0.5, 0.5];
  private scrollLeft = 0;
  private stripWidthPx = 92;
  private gapPx = 4;
  private matchLineY: number | null = null;
  /** The theme's until set. */
  private ramps: StripRamps | null = null;
  private defaultLevels: ContourLevels = { fhi: 5, mult: 1.4, plev: 14, nlev: 14 };

  constructor(
    private readonly manager: ContextManager,
    options: { id?: string; rect?: PaneRect; stripWidthPx?: number; gapPx?: number } = {},
  ) {
    this.id = options.id ?? "strip-grid";
    this.rect = options.rect ? { ...options.rect } : { x: 0, y: 0, width: 1, height: 1 };
    this.stripWidthPx = options.stripWidthPx ?? 92;
    this.gapPx = options.gapPx ?? 4;
    this.shader = new Contour2DShader(manager);
  }

  get pitchPx(): number {
    return this.stripWidthPx + this.gapPx;
  }

  setStripWidth(px: number): void {
    if (px !== this.stripWidthPx) {
      this.stripWidthPx = px;
      this.evictOutsideWindow();
      this.manager.requestRender();
    }
  }

  get totalContentWidth(): number {
    return this.slots.length * this.pitchPx;
  }

  get residentTextureCount(): number {
    return this.textures.size;
  }

  get stripCount(): number {
    return this.slots.length;
  }

  setContourRamps({ positiveRamp, negativeRamp }: StripRamps): void {
    this.ramps = { positiveRamp, negativeRamp };
    this.manager.requestRender();
  }

  setRect(rect: PaneRect): void {
    this.rect = { ...rect };
    this.evictOutsideWindow();
    this.manager.requestRender();
  }

  setYAxis(cal: AxisCalibration, resetView = true): void {
    this.yCal = { ...cal };
    this.yPoints = Math.max(1, cal.size);
    if (resetView) {
      this.yView = [-0.5, this.yPoints - 0.5];
    }
    this.manager.requestRender();
  }

  setDefaultLevels(levels: ContourLevels): void {
    this.defaultLevels = { ...levels };
    this.manager.requestRender();
  }

  setSlots(slots: StripSlotMeta[]): void {
    this.slots = slots.map((s) => ({ ...s }));
    const validKeys = new Set(this.slots.map((s) => s.key));
    for (const key of [...this.textures.keys()]) {
      if (!validKeys.has(key)) {
        this.manager.textures.release(key);
        this.textures.delete(key);
      }
    }
    this.evictOutsideWindow();
    this.manager.requestRender();
  }

  setScrollLeft(px: number): StripWindowRange {
    this.scrollLeft = Math.max(0, px);
    const win = this.evictOutsideWindow();
    this.manager.requestRender();
    return win;
  }

  /** Zooms the shared Y axis around a CSS pixel coordinate inside the plot area. */
  zoomYAt(plotY: number, factor: number): void {
    const plotH = Math.max(1, this.rect.height);
    const frac = 1 - Math.max(0, Math.min(1, plotY / plotH));
    const [y0, y1] = this.yView;
    const anchor = y0 + frac * (y1 - y0);
    const span = Math.max(2, Math.min(this.yPoints, (y1 - y0) * factor));
    let ny0 = anchor - frac * span;
    let ny1 = ny0 + span;
    if (ny0 < -0.5) {
      ny0 = -0.5;
      ny1 = Math.min(this.yPoints - 0.5, ny0 + span);
    }
    if (ny1 > this.yPoints - 0.5) {
      ny1 = this.yPoints - 0.5;
      ny0 = Math.max(-0.5, ny1 - span);
    }
    this.yView = [ny0, ny1];
    this.manager.requestRender();
  }

  panYBy(deltaPx: number): void {
    const plotH = Math.max(1, this.rect.height);
    const span = this.yView[1] - this.yView[0];
    const dy = (deltaPx / plotH) * span;
    let ny0 = this.yView[0] + dy;
    let ny1 = this.yView[1] + dy;
    if (ny0 < -0.5) {
      ny0 = -0.5;
      ny1 = ny0 + span;
    }
    if (ny1 > this.yPoints - 0.5) {
      ny1 = this.yPoints - 0.5;
      ny0 = ny1 - span;
    }
    this.yView = [ny0, ny1];
    this.manager.requestRender();
  }

  resetYView(): void {
    this.yView = [-0.5, this.yPoints - 0.5];
    this.manager.requestRender();
  }

  setMatchLineY(plotY: number | null): void {
    this.matchLineY = plotY;
  }

  visibleWindow(): StripWindowRange {
    return computeStripWindow(this.slots.length, this.rect.width, this.scrollLeft, this.pitchPx);
  }

  hasTexture(key: string): boolean {
    return this.textures.has(key);
  }

  /** Uploads a strip texture and enforces the `visible + 4` residency bound. */
  setStripData(key: string, source: PlaneSource): void {
    const tex = this.manager.textures.upload(key, source);
    this.textures.set(key, tex);
    this.evictOutsideWindow();
    this.manager.requestRender();
  }

  /** Returns the strip slot index at CSS coordinate `plotX` inside the strip area, or `-1`. */
  hitStripIndex(plotX: number): number {
    if (plotX < 0 || plotX > this.rect.width || this.slots.length === 0) {
      return -1;
    }
    const idx = Math.floor((this.scrollLeft + plotX) / this.pitchPx);
    return idx >= 0 && idx < this.slots.length ? idx : -1;
  }

  /** Evicts any textures outside `[keepStart, keepEnd]` (bounded by `visible + 4`). */
  evictOutsideWindow(): StripWindowRange {
    const win = this.visibleWindow();
    const keep = new Set<string>();
    if (win.lastVisible >= win.firstVisible) {
      for (let i = win.keepStart; i <= win.keepEnd; i++) {
        const slot = this.slots[i];
        if (slot) {
          keep.add(slot.key);
        }
      }
    }
    for (const key of [...this.textures.keys()]) {
      if (!keep.has(key)) {
        this.manager.textures.release(key);
        this.textures.delete(key);
      }
    }
    return win;
  }

  /** The vertical range shown, in the points of the strip's own axis: the same ppm in all strips. */
  private viewOf(slot: StripSlotMeta): [number, number] {
    const { yCal, yView } = this;
    const own = slot.yAxis;
    if (!own || !yCal || !yCal.obsMhz || !yCal.swHz || !own.obsMhz || !own.swHz) {
      return yView;
    }
    return [ppmToPoint(pointToPpm(yView[0], yCal), own), ppmToPoint(pointToPpm(yView[1], yCal), own)];
  }

  /** The first and last of the strips next to `i` that `same` holds for. */
  private run(i: number, same: (other: StripSlotMeta) => boolean): [first: number, last: number] {
    let first = i;
    let last = i;
    while (first > 0 && same(this.slots[first - 1]!)) {
      first--;
    }
    while (last < this.slots.length - 1 && same(this.slots[last + 1]!)) {
      last++;
    }
    return [first, last];
  }

  render(ctx: PaneRenderContext): void {
    const win = this.visibleWindow();
    if (win.lastVisible < win.firstVisible) {
      return;
    }
    const { gl, devicePixelRatio } = ctx;
    const canvasH = gl.drawingBufferHeight;

    for (let i = win.firstVisible; i <= win.lastVisible; i++) {
      const slot = this.slots[i];
      if (!slot) {
        continue;
      }
      const tex = this.textures.get(slot.key);
      if (!tex) {
        continue;
      }
      const { theme } = this.manager;
      const sx = this.rect.x + i * this.pitchPx - this.scrollLeft;
      const sw = this.stripWidthPx;
      // Clip to outer pane bounds
      const clipX0 = Math.max(this.rect.x, sx);
      const clipX1 = Math.min(this.rect.x + this.rect.width, sx + sw);
      if (clipX1 <= clipX0) {
        continue;
      }
      const subRect: PaneRect = { x: sx, y: this.rect.y, width: sw, height: this.rect.height };
      const dev = paneToDevice(subRect, canvasH, devicePixelRatio);
      const scissorDev = paneToDevice(
        { x: clipX0, y: this.rect.y, width: clipX1 - clipX0, height: this.rect.height },
        canvasH,
        devicePixelRatio,
      );
      gl.viewport(dev.x, dev.y, Math.max(1, dev.width), Math.max(1, dev.height));
      gl.scissor(scissorDev.x, scissorDev.y, Math.max(1, scissorDev.width), Math.max(1, scissorDev.height));

      const { positiveRamp, negativeRamp } = slot.ramps ?? this.ramps ?? theme;
      this.shader.setLevels({ ...this.defaultLevels, fhi: this.defaultLevels.fhi * (slot.levelScale ?? 1) });
      this.shader.setStyle({ positiveRamp, negativeRamp, opacity: 1 });
      const [y0, y1] = this.viewOf(slot);
      this.viewBuf[0] = -0.5;
      this.viewBuf[1] = y0;
      this.viewBuf[2] = tex.width - 0.5;
      this.viewBuf[3] = y1;
      this.shader.draw(
        { ...ctx, rect: subRect, device: dev },
        tex,
        this.sharedCamera,
        this.viewBuf,
      );
    }
  }

  /** Draws shared Y ppm axis, per-strip labels, separators, and imperative match line on 2D HUD. */
  drawHud(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    ctx.clearRect(0, 0, width, height);
    const { theme } = this.manager;
    const { x: plotX, y: plotY, width: plotW, height: plotH } = this.rect;
    const bottom = plotY + plotH;

    // Frame
    ctx.strokeStyle = theme.frame;
    ctx.lineWidth = 1;
    ctx.strokeRect(plotX - 0.5, plotY - 0.5, plotW + 1, plotH + 1);

    // Shared Y ticks
    if (this.yCal) {
      const yTicks = axisTicksInRange(this.yCal, this.yView[0], this.yView[1], 7, "ppm");
      const step = yTicks.length > 1 ? Math.abs(yTicks[1]!.value - yTicks[0]!.value) : niceTickStep(1, 1);
      ctx.font = "11px sans-serif";
      ctx.fillStyle = theme.text;
      ctx.strokeStyle = theme.muted;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.beginPath();
      for (const t of yTicks) {
        const y = Math.round(bottom - t.fraction * plotH) + 0.5;
        ctx.moveTo(plotX, y);
        ctx.lineTo(plotX - 5, y);
      }
      ctx.stroke();
      for (const t of yTicks) {
        ctx.fillText(formatTick(t.value, step), plotX - 7, bottom - t.fraction * plotH);
      }
    }

    // Visible strip headers and dividers
    const win = this.visibleWindow();
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, 0, plotW, height);
    ctx.clip();
    for (let i = win.firstVisible; i <= win.lastVisible; i++) {
      const slot = this.slots[i];
      if (!slot) {
        continue;
      }
      const sx = plotX + i * this.pitchPx - this.scrollLeft;
      const cx = sx + this.stripWidthPx / 2;
      const before = this.slots[i - 1];
      const joined = slot.group !== undefined && before?.group === slot.group;
      const sameSpectrum = joined && before?.spectrum?.key === slot.spectrum?.key;

      // Divider
      ctx.strokeStyle = theme.muted;
      ctx.globalAlpha = sameSpectrum ? 0.2 : joined ? 0.35 : 0.7;
      ctx.beginPath();
      ctx.moveTo(Math.round(sx) + 0.5, plotY);
      ctx.lineTo(Math.round(sx) + 0.5, bottom);
      ctx.stroke();

      // The position the strip is centred on: a line through it, and its ppm and axis below.
      const width = this.textures.get(slot.key)?.width;
      const at = slot.center && width ? stripCenterFraction(slot.center, width) : null;
      if (at !== null) {
        const x = Math.round(sx + at * this.stripWidthPx) + 0.5;
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.moveTo(x, plotY);
        ctx.lineTo(x, bottom);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.textAlign = "center";
      if (slot.center) {
        ctx.font = "11px monospace";
        ctx.fillStyle = theme.text;
        ctx.textBaseline = "top";
        ctx.fillText(slot.center.text, cx, bottom + 5, this.stripWidthPx - 2);
        ctx.font = "10px sans-serif";
        ctx.fillStyle = theme.muted;
        ctx.fillText(slot.center.axis, cx, bottom + 19, this.stripWidthPx - 2);
      }

      // Header text: a group's label once, over the middle of its strips.
      ctx.textBaseline = "top";
      /** `text` once, over the middle of the strips from `first` to `last`. */
      const over = ([first, last]: [number, number], text: string, y: number) => {
        const span = (last - first + 1) * this.pitchPx - this.gapPx;
        ctx.fillText(text, plotX + first * this.pitchPx - this.scrollLeft + span / 2, y, span - 4);
      };
      const { group, spectrum } = slot;
      if (!joined || i === win.firstVisible) {
        ctx.font = "600 11px sans-serif";
        ctx.fillStyle = theme.strong;
        over(group === undefined ? [i, i] : this.run(i, (s) => s.group === group), slot.label, 4);
      }
      if (spectrum && (!sameSpectrum || i === win.firstVisible)) {
        ctx.font = "11px sans-serif";
        ctx.fillStyle = spectrum.color;
        over(this.run(i, (s) => s.group === group && s.spectrum?.key === spectrum.key), spectrum.name, 18);
      }
      if (slot.subLabel) {
        ctx.font = "10px monospace";
        ctx.fillStyle = theme.muted;
        ctx.fillText(slot.subLabel, cx, 18, this.stripWidthPx - 4);
      }
    }

    // Imperative horizontal match line across all visible strips
    if (this.matchLineY !== null && this.matchLineY >= 0 && this.matchLineY <= plotH) {
      const my = Math.round(plotY + this.matchLineY) + 0.5;
      ctx.strokeStyle = theme.matchLine;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(plotX, my);
      ctx.lineTo(plotX + plotW, my);
      ctx.stroke();
      ctx.setLineDash([]);
      if (this.yCal) {
        const frac = 1 - this.matchLineY / Math.max(1, plotH);
        const yPt = this.yView[0] + frac * (this.yView[1] - this.yView[0]);
        const ppm = pointToPpm(yPt, this.yCal);
        const badge = `${ppm.toFixed(2)} ppm`;
        ctx.fillStyle = theme.panel;
        ctx.fillRect(plotX + 4, my - 15, 68, 14);
        ctx.fillStyle = theme.matchLine;
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.font = "10px monospace";
        ctx.fillText(badge, plotX + 7, my - 13);
      }
    }
    ctx.restore();
  }

  /** The point of the vertical axis at `plotY`, a pixel of the plot area; null without strips. */
  plotYToPoint(plotY: number): number | null {
    if (!this.yCal) {
      return null;
    }
    const frac = 1 - plotY / Math.max(1, this.rect.height);
    const point = Math.round(this.yView[0] + frac * (this.yView[1] - this.yView[0]));
    return Math.max(0, Math.min(this.yPoints - 1, point));
  }

  /** Converts a Y ppm coordinate into the current view's plotY CSS pixel. */
  yPpmToPlotY(ppm: number): number | null {
    if (!this.yCal) {
      return null;
    }
    const pt = ppmToPoint(ppm, this.yCal);
    const frac = (pt - this.yView[0]) / Math.max(1e-9, this.yView[1] - this.yView[0]);
    return (1 - frac) * this.rect.height;
  }

  dispose(): void {
    for (const key of [...this.textures.keys()]) {
      this.manager.textures.release(key);
    }
    this.textures.clear();
  }
}
