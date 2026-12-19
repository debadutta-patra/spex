// Contour2DShader and Pixmap2DShader: draw a PlaneTexture through a Camera2D.
//
// Both keep their parameters as plain fields and push them as uniforms at draw
// time. Setters only store values and request a frame: changing levels, ramps
// or LUT scaling never re-uploads plane data or recomputes anything on the CPU.

import type { Camera2D } from "./camera";
import {
  type ColorLut,
  DEFAULT_BACKGROUND,
  DEFAULT_NEGATIVE_RAMP,
  DEFAULT_POSITIVE_RAMP,
  type HsvRamp,
  type Rgba,
  hsvLut,
} from "./color";
import type { ContextManager, PaneRenderContext } from "./context-manager";
import { type ContourLevels, type PlaneLevels, validContourLevels } from "./levels";
import { CONTOUR_FRAGMENT_SHADER, PIXMAP_FRAGMENT_SHADER, TILE_VERTEX_SHADER } from "./shaders";
import type { PlaneTexture } from "./texture-pool";

type Uniforms<K extends string> = Record<K, WebGLUniformLocation | null>;

function locations<K extends string>(gl: WebGL2RenderingContext, program: WebGLProgram, names: readonly K[]) {
  const out = {} as Uniforms<K>;
  for (const name of names) {
    out[name] = gl.getUniformLocation(program, name);
  }
  return out;
}

const TILE_UNIFORMS = ["u_view", "u_quad", "u_plane", "u_origin"] as const;

/** Draws every tile of `plane` with `program` already in use. */
function drawTiles(
  gl: WebGL2RenderingContext,
  manager: ContextManager,
  u: Uniforms<(typeof TILE_UNIFORMS)[number]>,
  plane: PlaneTexture,
  camera: Camera2D,
  viewOverride?: Float32Array,
): void {
  const view = viewOverride ?? camera.viewUniform();
  const minX = Math.min(view[0]!, view[2]!);
  const maxX = Math.max(view[0]!, view[2]!);
  const minY = Math.min(view[1]!, view[3]!);
  const maxY = Math.max(view[1]!, view[3]!);
  gl.uniform4fv(u.u_view, view);
  gl.uniform1i(u.u_plane, 0);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindVertexArray(manager.emptyVao);
  for (const tile of plane.tiles) {
    // Skip tiles entirely outside the view.
    if (tile.quad[2] <= minX || tile.quad[0] >= maxX || tile.quad[3] <= minY || tile.quad[1] >= maxY) {
      continue;
    }
    gl.uniform4f(u.u_quad, tile.quad[0], tile.quad[1], tile.quad[2], tile.quad[3]);
    gl.uniform2f(u.u_origin, tile.originX, tile.originY);
    gl.bindTexture(gl.TEXTURE_2D, tile.texture);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  gl.bindVertexArray(null);
  gl.bindTexture(gl.TEXTURE_2D, null);
}

export interface ContourStyle {
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
  /** Line width in CSS pixels. */
  lineWidth: number;
  opacity: number;
}

export const DEFAULT_CONTOUR_STYLE: ContourStyle = {
  positiveRamp: DEFAULT_POSITIVE_RAMP,
  negativeRamp: DEFAULT_NEGATIVE_RAMP,
  lineWidth: 1.25,
  opacity: 1,
};

const CONTOUR_UNIFORMS = [
  ...TILE_UNIFORMS,
  "u_fhi",
  "u_logMult",
  "u_plev",
  "u_nlev",
  "u_posRamp",
  "u_negRamp",
  "u_posRampEnd",
  "u_negRampEnd",
  "u_lineWidth",
  "u_opacity",
] as const;

/** Logarithmic positive/negative iso-contours with HSV ramps, blended over the pane. */
export class Contour2DShader {
  private readonly program: WebGLProgram;
  private readonly u: Uniforms<(typeof CONTOUR_UNIFORMS)[number]>;
  private levels: ContourLevels = { fhi: 1, mult: 1.4, plev: 0, nlev: 0 };
  private style: ContourStyle = { ...DEFAULT_CONTOUR_STYLE };

  constructor(private readonly manager: ContextManager) {
    this.program = manager.program("spex.contour2d", TILE_VERTEX_SHADER, CONTOUR_FRAGMENT_SHADER);
    this.u = locations(manager.gl, this.program, CONTOUR_UNIFORMS);
  }

  getLevels(): ContourLevels {
    return { ...this.levels };
  }

  /** Uniform-only update; requests one frame. */
  setLevels(levels: ContourLevels): void {
    this.levels = { ...levels };
    this.manager.requestRender();
  }

  getStyle(): ContourStyle {
    return { ...this.style };
  }

  /** Uniform-only update; requests one frame. */
  setStyle(style: Partial<ContourStyle>): void {
    this.style = { ...this.style, ...style };
    this.manager.requestRender();
  }

  draw(ctx: PaneRenderContext, plane: PlaneTexture, camera: Camera2D, viewOverride?: Float32Array): void {
    const { gl } = ctx;
    const { levels, style } = this;
    if (!validContourLevels(levels) || (levels.plev < 1 && levels.nlev < 1)) {
      return;
    }
    gl.useProgram(this.program);
    const u = this.u;
    gl.uniform1f(u.u_fhi, levels.fhi);
    gl.uniform1f(u.u_logMult, Math.log(levels.mult));
    gl.uniform1f(u.u_plev, Math.floor(levels.plev));
    gl.uniform1f(u.u_nlev, Math.floor(levels.nlev));
    const p = style.positiveRamp;
    const n = style.negativeRamp;
    gl.uniform4f(u.u_posRamp, p.hueStart, p.hueEnd, p.saturation, p.value);
    gl.uniform4f(u.u_negRamp, n.hueStart, n.hueEnd, n.saturation, n.value);
    gl.uniform2f(u.u_posRampEnd, p.saturationEnd ?? p.saturation, p.valueEnd ?? p.value);
    gl.uniform2f(u.u_negRampEnd, n.saturationEnd ?? n.saturation, n.valueEnd ?? n.value);
    gl.uniform1f(u.u_lineWidth, style.lineWidth * ctx.devicePixelRatio);
    gl.uniform1f(u.u_opacity, style.opacity);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    drawTiles(gl, this.manager, u, plane, camera, viewOverride);
    gl.disable(gl.BLEND);
  }
}

export interface PixmapScale extends PlaneLevels {
  /** Log scaling between threshold and maximum (default) or linear. */
  log: boolean;
  /** Absolute-value scale: negative values take the positive colours (a FID). */
  abs?: boolean;
}

const PIXMAP_UNIFORMS = [...TILE_UNIFORMS, "u_lut", "u_threshold", "u_maxAbs", "u_logScale", "u_abs", "u_background"] as const;

/** Continuous raster (`-pix`) rendering through a two-row colour LUT texture. */
export class Pixmap2DShader {
  private readonly program: WebGLProgram;
  private readonly u: Uniforms<(typeof PIXMAP_UNIFORMS)[number]>;
  private readonly lutTexture: WebGLTexture;
  private scale: PixmapScale = { threshold: 0, maxAbs: 0, log: true };
  private background: Rgba = DEFAULT_BACKGROUND;

  constructor(
    private readonly manager: ContextManager,
    lut: ColorLut = hsvLut(),
  ) {
    const { gl } = manager;
    this.program = manager.program("spex.pixmap2d", TILE_VERTEX_SHADER, PIXMAP_FRAGMENT_SHADER);
    this.u = locations(gl, this.program, PIXMAP_UNIFORMS);
    this.lutTexture = gl.createTexture();
    this.setLut(lut);
  }

  /** Replaces the colour map (a tiny RGBA8 upload; plane data is untouched). */
  setLut(lut: ColorLut): void {
    const { gl } = this.manager;
    if (lut.rgba.length !== lut.size * 2 * 4) {
      throw new Error(`LUT has ${lut.rgba.length} bytes, expected ${lut.size * 8}`);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, lut.size, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.rgba);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.manager.requestRender();
  }

  getScale(): PixmapScale {
    return { ...this.scale };
  }

  /** Uniform-only update; requests one frame. */
  setScale(scale: Partial<PixmapScale>): void {
    this.scale = { ...this.scale, ...scale };
    this.manager.requestRender();
  }

  /** Colour below the threshold. */
  setBackground(background: Rgba): void {
    this.background = background;
    this.manager.requestRender();
  }

  draw(ctx: PaneRenderContext, plane: PlaneTexture, camera: Camera2D, viewOverride?: Float32Array): void {
    const { gl } = ctx;
    gl.useProgram(this.program);
    const u = this.u;
    gl.uniform1f(u.u_threshold, this.scale.threshold);
    gl.uniform1f(u.u_maxAbs, this.scale.maxAbs);
    gl.uniform1i(u.u_logScale, this.scale.log ? 1 : 0);
    gl.uniform1i(u.u_abs, this.scale.abs ? 1 : 0);
    gl.uniform4fv(u.u_background, this.background);
    gl.uniform1i(u.u_lut, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
    drawTiles(gl, this.manager, u, plane, camera, viewOverride);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    this.manager.gl.deleteTexture(this.lutTexture);
  }
}
