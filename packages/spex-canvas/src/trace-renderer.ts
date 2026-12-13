// Trace1DRenderer: superimposed 1D slices (X/Y/Z/A) as instanced polylines.
//
// Each trace keeps its samples in a GPU buffer; every segment is one instance
// expanded to a quad in the vertex shader, so lines have a real width and a
// one-pixel anti-aliased edge. Colour, value range and along-axis range are
// uniforms; only setTraceData() touches the buffer (bufferSubData when the
// length is unchanged, e.g. live-phased slices at 60 FPS).

import type { Camera2D } from "./camera";
import type { Rgba } from "./color";
import type { ContextManager, PaneRenderContext } from "./context-manager";
import { TRACE_FRAGMENT_SHADER, TRACE_VERTEX_SHADER } from "./shaders";

export type TraceAxis = "x" | "y" | "z" | "a";

/**
 * Point-index range across the pane's along axis: `[start, end]` are the
 * point coordinates at the left/bottom and right/top edges. "camera-x" and
 * "camera-y" follow the camera passed to draw(), so a slice superimposed on
 * the 2D view stays registered with it while zooming.
 */
export type TraceAlong = [number, number] | "camera-x" | "camera-y";

export interface TraceSpec {
  axis: TraceAxis;
  data: Float32Array;
  color: Rgba;
  /** Values at the across-axis start (bottom, or left when vertical) and end. */
  valueRange: [number, number];
  /** Default: horizontal, except Y slices, which run bottom to top. */
  orientation?: "horizontal" | "vertical";
  /** Default: the camera's matching axis for X/Y slices, else the whole trace. */
  along?: TraceAlong;
  /** Point index of data[0]. Default 0. */
  firstIndex?: number;
  /** CSS pixels. Default 1.25. */
  lineWidth?: number;
  visible?: boolean;
}

interface TraceState {
  spec: TraceSpec;
  buffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  length: number;
}

const UNIFORMS = [
  "u_paneSize",
  "u_along",
  "u_values",
  "u_firstIndex",
  "u_vertical",
  "u_halfWidth",
  "u_color",
] as const;

/** Resolves a trace's along-axis range in point coordinates. */
export function resolveAlong(spec: TraceSpec, camera: Camera2D | null): [number, number] {
  const along = spec.along ?? (spec.axis === "x" ? "camera-x" : spec.axis === "y" ? "camera-y" : null);
  if (Array.isArray(along)) {
    return along;
  }
  if (along && camera) {
    const v = camera.view;
    return along === "camera-x" ? [v.x0, v.x1] : [v.y0, v.y1];
  }
  const first = spec.firstIndex ?? 0;
  return [first - 0.5, first + spec.data.length - 0.5];
}

export function traceOrientation(spec: TraceSpec): "horizontal" | "vertical" {
  return spec.orientation ?? (spec.axis === "y" ? "vertical" : "horizontal");
}

export class Trace1DRenderer {
  private readonly program: WebGLProgram;
  private readonly u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  private readonly aV0: number;
  private readonly aV1: number;
  private readonly traces = new Map<string, TraceState>();

  constructor(private readonly manager: ContextManager) {
    const { gl } = manager;
    this.program = manager.program("spex.trace1d", TRACE_VERTEX_SHADER, TRACE_FRAGMENT_SHADER);
    this.u = {} as typeof this.u;
    for (const name of UNIFORMS) {
      this.u[name] = gl.getUniformLocation(this.program, name);
    }
    this.aV0 = gl.getAttribLocation(this.program, "a_v0");
    this.aV1 = gl.getAttribLocation(this.program, "a_v1");
  }

  get ids(): string[] {
    return [...this.traces.keys()];
  }

  getTrace(id: string): TraceSpec | undefined {
    return this.traces.get(id)?.spec;
  }

  /** Adds or replaces a trace (uploads its data). */
  setTrace(id: string, spec: TraceSpec): void {
    const { gl } = this.manager;
    let state = this.traces.get(id);
    if (!state) {
      const buffer = gl.createBuffer();
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(this.aV0);
      gl.vertexAttribPointer(this.aV0, 1, gl.FLOAT, false, 4, 0);
      gl.vertexAttribDivisor(this.aV0, 1);
      gl.enableVertexAttribArray(this.aV1);
      gl.vertexAttribPointer(this.aV1, 1, gl.FLOAT, false, 4, 4);
      gl.vertexAttribDivisor(this.aV1, 1);
      gl.bindVertexArray(null);
      state = { spec, buffer, vao, length: -1 };
      this.traces.set(id, state);
    }
    state.spec = { ...spec };
    this.upload(state, spec.data);
    this.manager.requestRender();
  }

  /** Uniform-only changes: colour, ranges, width, visibility. */
  updateTrace(id: string, patch: Partial<Omit<TraceSpec, "data">>): void {
    const state = this.traces.get(id);
    if (state) {
      state.spec = { ...state.spec, ...patch };
      this.manager.requestRender();
    }
  }

  /** Replaces a trace's samples (bufferSubData when the length is unchanged). */
  setTraceData(id: string, data: Float32Array): void {
    const state = this.traces.get(id);
    if (state) {
      state.spec = { ...state.spec, data };
      this.upload(state, data);
      this.manager.requestRender();
    }
  }

  removeTrace(id: string): void {
    const state = this.traces.get(id);
    if (state) {
      this.manager.gl.deleteBuffer(state.buffer);
      this.manager.gl.deleteVertexArray(state.vao);
      this.traces.delete(id);
      this.manager.requestRender();
    }
  }

  /** Draws every visible trace into the current pane. */
  draw(ctx: PaneRenderContext, camera: Camera2D | null = null): void {
    const { gl } = ctx;
    if (this.traces.size === 0) {
      return;
    }
    gl.useProgram(this.program);
    gl.uniform2f(this.u.u_paneSize, ctx.device.width, ctx.device.height);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const state of this.traces.values()) {
      const { spec } = state;
      if (spec.visible === false || state.length < 2 || spec.valueRange[0] === spec.valueRange[1]) {
        continue;
      }
      const along = resolveAlong(spec, camera);
      if (along[0] === along[1]) {
        continue;
      }
      gl.uniform2f(this.u.u_along, along[0], along[1]);
      gl.uniform2f(this.u.u_values, spec.valueRange[0], spec.valueRange[1]);
      gl.uniform1f(this.u.u_firstIndex, spec.firstIndex ?? 0);
      gl.uniform1i(this.u.u_vertical, traceOrientation(spec) === "vertical" ? 1 : 0);
      gl.uniform1f(this.u.u_halfWidth, ((spec.lineWidth ?? 1.25) * ctx.devicePixelRatio) / 2);
      gl.uniform4fv(this.u.u_color, spec.color);
      gl.bindVertexArray(state.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, state.length - 1);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  dispose(): void {
    for (const id of [...this.traces.keys()]) {
      this.removeTrace(id);
    }
  }

  private upload(state: TraceState, data: Float32Array): void {
    const { gl } = this.manager;
    gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
    if (state.length === data.length) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      state.length = data.length;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
}
