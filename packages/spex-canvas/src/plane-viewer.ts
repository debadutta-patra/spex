// Minimal WebGL2 viewer for one real 2D plane (Phase 0).
//
// Everything here is imperative: callers update levels or size by calling
// methods, which change uniforms or the viewport and schedule one redraw.
// Nothing in this class touches React (AGENTS.md invariant 5).

import type { PlaneFrame } from "@spex/protocol";

import { defaultLevels, type PlaneLevels } from "./levels";
import { PLANE_FRAGMENT_SHADER, PLANE_VERTEX_SHADER } from "./shaders";

export class WebGLUnavailableError extends Error {
  override name = "WebGLUnavailableError";
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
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

function link(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compile(gl, gl.VERTEX_SHADER, PLANE_VERTEX_SHADER);
  const fs = compile(gl, gl.FRAGMENT_SHADER, PLANE_FRAGMENT_SHADER);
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

export class PlaneViewer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly uThreshold: WebGLUniformLocation | null;
  private readonly uMaxAbs: WebGLUniformLocation | null;
  private texture: WebGLTexture | null = null;
  private plane: { width: number; height: number } | null = null;
  private levels: PlaneLevels = { threshold: 0, maxAbs: 0 };
  private frameRequest: number | null = null;
  private disposed = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false });
    if (!gl) {
      throw new WebGLUnavailableError("WebGL2 is not available in this browser");
    }
    this.gl = gl;
    this.program = link(gl);
    this.vao = gl.createVertexArray();
    this.uThreshold = gl.getUniformLocation(this.program, "u_threshold");
    this.uMaxAbs = gl.getUniformLocation(this.program, "u_maxAbs");
    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, "u_plane"), 0);
  }

  /** Largest plane edge this GPU accepts in one texture. */
  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
  }

  /** Uploads a real plane as an R32F texture and resets levels to {@link defaultLevels}. */
  setPlane(frame: PlaneFrame): void {
    const { gl } = this;
    if (frame.flags & 1) {
      throw new Error("Complex-interleaved planes are not supported yet");
    }
    if (frame.data.length !== frame.width * frame.height) {
      throw new Error(`Plane has ${frame.data.length} values, expected ${frame.width * frame.height}`);
    }
    const max = this.maxTextureSize;
    if (frame.width > max || frame.height > max) {
      throw new Error(`Plane ${frame.width}x${frame.height} exceeds MAX_TEXTURE_SIZE ${max}`);
    }
    if (!this.texture) {
      this.texture = gl.createTexture();
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    // Row 0 is uploaded first, so it is texture row 0: the bottom of the view.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, frame.width, frame.height, 0, gl.RED, gl.FLOAT, frame.data);
    this.plane = { width: frame.width, height: frame.height };
    this.setLevels(defaultLevels(frame));
  }

  getLevels(): PlaneLevels {
    return { ...this.levels };
  }

  /** Changes the intensity mapping: a uniform update and one redraw. */
  setLevels(levels: PlaneLevels): void {
    this.levels = { ...levels };
    this.requestRender();
  }

  /** Matches the drawing buffer to the canvas's CSS size times devicePixelRatio. */
  resize(devicePixelRatio = globalThis.devicePixelRatio || 1): void {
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

  /** Draws immediately. */
  render(): void {
    if (this.disposed) {
      return;
    }
    const { gl } = this;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0.043, 0.055, 0.078, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.plane || !this.texture) {
      return;
    }
    gl.useProgram(this.program);
    gl.uniform1f(this.uThreshold, this.levels.threshold);
    gl.uniform1f(this.uMaxAbs, this.levels.maxAbs);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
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
    const { gl } = this;
    gl.deleteTexture(this.texture);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
