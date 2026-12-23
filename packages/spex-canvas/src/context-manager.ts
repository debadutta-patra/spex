// ContextManager: one WebGL2 context per canvas, any number of panes.
//
// Multi-pane layouts (main 2D view, X/Y projections, strip grids) all draw
// into this one context; each pane gets its own gl.viewport and gl.scissor
// (SYSTEM_ARCHITECTURE.md §4). Rendering is imperative and coalesced: any
// number of requestRender() calls within a frame produce one draw on the next
// requestAnimationFrame (AGENTS.md invariant 5).

import type { Rgba } from "./color";
import { TexturePool, type TexturePoolOptions } from "./texture-pool";
import { CANVAS_THEMES, type CanvasTheme } from "./theme";

export class WebGLUnavailableError extends Error {
  override name = "WebGLUnavailableError";
}

/** A pane's place on the canvas, in CSS pixels from the canvas's top-left corner. */
export interface PaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A pane's place in the drawing buffer: device pixels, GL's bottom-left origin. */
export interface DeviceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PaneRenderContext {
  gl: WebGL2RenderingContext;
  manager: ContextManager;
  /** The pane's viewport/scissor rect in device pixels. */
  device: DeviceRect;
  /** The pane's rect in CSS pixels. */
  rect: PaneRect;
  devicePixelRatio: number;
}

export interface Pane {
  readonly id: string;
  rect: PaneRect;
  /** Cleared inside the pane's scissor before render(); the canvas background shows without one. */
  background?: Rgba | null;
  visible?: boolean;
  render(ctx: PaneRenderContext): void;
}

export interface ContextManagerOptions extends TexturePoolOptions {
  /** Keep the drawing buffer after compositing (for readPixels/screenshots). Default false. */
  preserveDrawingBuffer?: boolean;
}

/**
 * Converts a CSS-pixel pane rect to a device-pixel GL rect. Each edge is
 * rounded on its own, so adjacent panes share an edge without gaps or overlap.
 */
export function paneToDevice(rect: PaneRect, canvasHeightPx: number, dpr: number): DeviceRect {
  const left = Math.round(rect.x * dpr);
  const right = Math.round((rect.x + rect.width) * dpr);
  const top = Math.round(rect.y * dpr);
  const bottom = Math.round((rect.y + rect.height) * dpr);
  return {
    x: left,
    y: canvasHeightPx - bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export class ContextManager {
  readonly gl: WebGL2RenderingContext;
  readonly textures: TexturePool;
  /** An empty VAO for attribute-less draws (gl_VertexID quads). */
  readonly emptyVao: WebGLVertexArrayObject;
  private readonly panes: Pane[] = [];
  private readonly programs = new Map<string, WebGLProgram>();
  private readonly afterRender = new Set<() => void>();
  private currentTheme: CanvasTheme = CANVAS_THEMES.dark;
  private dpr = 1;
  private frameRequest: number | null = null;
  private disposed = false;
  private lost = false;
  /** Frames drawn so far (for tests and diagnostics). */
  frameCount = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    options: ContextManagerOptions = {},
  ) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    if (!gl) {
      throw new WebGLUnavailableError("WebGL2 is not available in this browser");
    }
    this.gl = gl;
    this.textures = new TexturePool(gl, options);
    this.emptyVao = gl.createVertexArray();
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
  }

  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
  }

  get devicePixelRatio(): number {
    return this.dpr;
  }

  get contextLost(): boolean {
    return this.lost;
  }

  // ---- panes ----

  addPane(pane: Pane): void {
    if (this.panes.some((p) => p.id === pane.id)) {
      throw new Error(`Pane ${pane.id} already exists`);
    }
    this.panes.push(pane);
    this.requestRender();
  }

  removePane(id: string): void {
    const i = this.panes.findIndex((p) => p.id === id);
    if (i >= 0) {
      this.panes.splice(i, 1);
      this.requestRender();
    }
  }

  getPane(id: string): Pane | undefined {
    return this.panes.find((p) => p.id === id);
  }

  get paneIds(): string[] {
    return this.panes.map((p) => p.id);
  }

  setPaneRect(id: string, rect: PaneRect): void {
    const pane = this.getPane(id);
    if (pane) {
      pane.rect = { ...rect };
      this.requestRender();
    }
  }

  /** The colours the panes draw with; dark until {@link setTheme}. */
  get theme(): CanvasTheme {
    return this.currentTheme;
  }

  setTheme(theme: CanvasTheme): void {
    this.currentTheme = theme;
    this.requestRender();
  }

  /** Called after every frame; HUD overlays hook in here. */
  onAfterRender(listener: () => void): () => void {
    this.afterRender.add(listener);
    return () => this.afterRender.delete(listener);
  }

  // ---- shared GL resources ----

  /** A linked program, compiled once per key for this context. */
  program(key: string, vertexSource: string, fragmentSource: string): WebGLProgram {
    let program = this.programs.get(key);
    if (!program) {
      program = linkProgram(this.gl, vertexSource, fragmentSource);
      this.programs.set(key, program);
    }
    return program;
  }

  // ---- frame loop ----

  /** Matches the drawing buffer to the canvas's CSS size times devicePixelRatio. */
  resize(devicePixelRatio = globalThis.devicePixelRatio || 1): void {
    this.dpr = devicePixelRatio;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * devicePixelRatio));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * devicePixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.requestRender();
  }

  /** Schedules at most one draw per animation frame. */
  requestRender(): void {
    if (this.frameRequest !== null || this.disposed) {
      return;
    }
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = null;
      this.render();
    });
  }

  /** Draws every visible pane now. */
  render(): void {
    if (this.disposed || this.lost) {
      return;
    }
    if (this.frameRequest !== null) {
      cancelAnimationFrame(this.frameRequest);
      this.frameRequest = null;
    }
    const { gl } = this;
    const [r, g, b, a] = this.currentTheme.background;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(r, g, b, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    for (const pane of this.panes) {
      if (pane.visible === false) {
        continue;
      }
      const device = paneToDevice(pane.rect, gl.drawingBufferHeight, this.dpr);
      if (device.width <= 0 || device.height <= 0) {
        continue;
      }
      gl.viewport(device.x, device.y, device.width, device.height);
      gl.scissor(device.x, device.y, device.width, device.height);
      if (pane.background) {
        const [pr, pg, pb, pa] = pane.background;
        gl.clearColor(pr, pg, pb, pa);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      pane.render({ gl, manager: this, device, rect: pane.rect, devicePixelRatio: this.dpr });
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    this.frameCount++;
    for (const listener of this.afterRender) {
      listener();
    }
  }

  /** Drains and returns pending WebGL error codes (empty when all is well). */
  takeErrors(): number[] {
    const errors: number[] = [];
    for (let e = this.gl.getError(); e !== this.gl.NO_ERROR; e = this.gl.getError()) {
      errors.push(e);
      if (e === this.gl.CONTEXT_LOST_WEBGL || errors.length > 16) {
        break;
      }
    }
    return errors;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.frameRequest !== null) {
      cancelAnimationFrame(this.frameRequest);
    }
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.textures.dispose();
    for (const program of this.programs.values()) {
      this.gl.deleteProgram(program);
    }
    this.programs.clear();
    this.gl.deleteVertexArray(this.emptyVao);
    this.panes.length = 0;
    this.afterRender.clear();
  }

  private readonly onContextLost = (event: Event) => {
    // Lets the browser restore the context; resources must then be re-created
    // by the owner (Phase 1 owners rebuild by re-creating the manager).
    event.preventDefault();
    this.lost = true;
  };

  private readonly onContextRestored = () => {
    this.lost = false;
  };
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("gl.createShader failed");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log ?? "no log"}`);
  }
  return shader;
}

export function linkProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Program link failed: ${log ?? "no log"}`);
  }
  return program;
}
