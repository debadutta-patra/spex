// PeakLayer: instanced WebGL2 peak markers (cross for positive, circle for
// negative) paired with crisp 2D HUD labels and ppm-space hit-testing (P2-01).
//
// Hover, selection and drag positions live in typed arrays on this object so
// pointer moves and peak drags mutate GPU buffers directly with zero React
// state updates (AGENTS.md invariant 5).

import { ppmToPoint } from "./axis";
import type { Camera2D } from "./camera";
import type { ContextManager, PaneRenderContext } from "./context-manager";

/** Bit flags per peak in the `flags` Uint8Array. */
export const PEAK_FLAG_NEGATIVE = 1 << 0;
export const PEAK_FLAG_SELECTED = 1 << 1;
export const PEAK_FLAG_HOVERED = 1 << 2;

export interface PeakLayerStyle {
  /** Marker radius in CSS pixels. */
  radiusPx: number;
  positiveColor: [number, number, number, number];
  negativeColor: [number, number, number, number];
  selectedColor: [number, number, number, number];
  hoveredColor: [number, number, number, number];
  labelColor: string;
  labelFont: string;
  labelOffsetX: number;
  labelOffsetY: number;
}

export const DEFAULT_PEAK_STYLE: PeakLayerStyle = {
  radiusPx: 6,
  positiveColor: [0.95, 0.84, 0.28, 0.95],
  negativeColor: [0.98, 0.45, 0.55, 0.95],
  selectedColor: [0.32, 0.95, 0.52, 1.0],
  hoveredColor: [1.0, 1.0, 1.0, 1.0],
  labelColor: "#f0f6fc",
  labelFont: "11px sans-serif",
  labelOffsetX: 7,
  labelOffsetY: -6,
};

/** One peak snapshot for vector export (P2-04). */
export interface ExportPeak {
  xPoint: number;
  yPoint: number;
  xPpm: number;
  yPpm: number;
  negative: boolean;
  label: string;
}

const PEAK_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_centerPt;
layout(location = 1) in float a_flags;

uniform vec4 u_view;       // [x0, y0, x1, y1] in point coords
uniform vec2 u_viewport;   // [width, height] in CSS px
uniform float u_radiusPx;

out vec2 v_local;
out float v_flags;

void main() {
  vec2 corner = vec2(
    (gl_VertexID & 1) == 0 ? -1.0 : 1.0,
    (gl_VertexID & 2) == 0 ? -1.0 : 1.0
  );
  vec2 ndc = vec2(
    (a_centerPt.x - u_view.x) / (u_view.z - u_view.x) * 2.0 - 1.0,
    (a_centerPt.y - u_view.y) / (u_view.w - u_view.y) * 2.0 - 1.0
  );
  vec2 offsetNdc = corner * (u_radiusPx * 2.0 / max(u_viewport, vec2(1.0)));
  gl_Position = vec4(ndc + offsetNdc, 0.0, 1.0);
  v_local = corner;
  v_flags = a_flags;
}
`;

const PEAK_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_local;
in float v_flags;

uniform vec4 u_posColor;
uniform vec4 u_negColor;
uniform vec4 u_selColor;
uniform vec4 u_hovColor;

out vec4 outColor;

void main() {
  int f = int(v_flags + 0.5);
  bool isNeg = (f & 1) != 0;
  bool isSel = (f & 2) != 0;
  bool isHov = (f & 4) != 0;

  vec2 p = abs(v_local);
  float alpha = 0.0;
  if (isNeg) {
    float r = length(v_local);
    float ring = abs(r - 0.72);
    alpha = 1.0 - smoothstep(0.14, 0.24, ring);
  } else {
    float bar = min(p.x, p.y);
    float lim = max(p.x, p.y);
    float crossMask = (1.0 - smoothstep(0.15, 0.26, bar)) * (1.0 - smoothstep(0.88, 1.0, lim));
    alpha = crossMask;
  }

  if (isSel) {
    float box = max(p.x, p.y);
    float border = 1.0 - smoothstep(0.10, 0.20, abs(box - 0.90));
    alpha = max(alpha, border * 0.9);
  }

  if (alpha < 0.02) {
    discard;
  }

  vec4 col = isNeg ? u_negColor : u_posColor;
  if (isSel) col = u_selColor;
  if (isHov) col = mix(col, u_hovColor, 0.65);
  outColor = vec4(col.rgb, col.a * alpha);
}
`;

export class PeakLayer {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly centerBuf: WebGLBuffer;
  private readonly flagBuf: WebGLBuffer;
  private readonly uView: WebGLUniformLocation | null;
  private readonly uViewport: WebGLUniformLocation | null;
  private readonly uRadius: WebGLUniformLocation | null;
  private readonly uPosColor: WebGLUniformLocation | null;
  private readonly uNegColor: WebGLUniformLocation | null;
  private readonly uSelColor: WebGLUniformLocation | null;
  private readonly uHovColor: WebGLUniformLocation | null;

  private xyPpm = new Float32Array(0);
  private flags = new Uint8Array(0);
  private labels: string[] = [];
  private count = 0;

  private centerPts = new Float32Array(0);
  private flagsFloat = new Float32Array(0);
  private dirtyGpu = true;
  private lastCalKey = "";

  visible = true;
  showLabels = true;
  private style: PeakLayerStyle = { ...DEFAULT_PEAK_STYLE };
  private onChanged: (() => void) | null = null;

  constructor(private readonly manager: ContextManager) {
    const { gl } = manager;
    this.program = manager.program("spex.peaks2d", PEAK_VERTEX_SHADER, PEAK_FRAGMENT_SHADER);
    this.uView = gl.getUniformLocation(this.program, "u_view");
    this.uViewport = gl.getUniformLocation(this.program, "u_viewport");
    this.uRadius = gl.getUniformLocation(this.program, "u_radiusPx");
    this.uPosColor = gl.getUniformLocation(this.program, "u_posColor");
    this.uNegColor = gl.getUniformLocation(this.program, "u_negColor");
    this.uSelColor = gl.getUniformLocation(this.program, "u_selColor");
    this.uHovColor = gl.getUniformLocation(this.program, "u_hovColor");

    const vao = gl.createVertexArray();
    const centerBuf = gl.createBuffer();
    const flagBuf = gl.createBuffer();
    if (!vao || !centerBuf || !flagBuf) {
      throw new Error("Could not allocate WebGL2 buffers for PeakLayer");
    }
    this.vao = vao;
    this.centerBuf = centerBuf;
    this.flagBuf = flagBuf;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, centerBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, flagBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** Optional callback (e.g. `hud.requestRender()`) notified whenever markers/labels change. */
  setChangeListener(fn: (() => void) | null): void {
    this.onChanged = fn;
  }

  get peakCount(): number {
    return this.count;
  }

  getPositionsPpm(): Float32Array {
    return this.xyPpm;
  }

  getFlags(): Uint8Array {
    return this.flags;
  }

  getLabels(): readonly string[] {
    return this.labels;
  }

  /** Replaces all peaks in one batch (`xyPpm` has `2 * N` floats, `flags` has `N` bytes). */
  setPeaks(xyPpm: Float32Array, flags: Uint8Array, labels: readonly string[]): void {
    const n = Math.min(Math.floor(xyPpm.length / 2), flags.length);
    this.count = n;
    this.xyPpm = new Float32Array(xyPpm.subarray(0, n * 2));
    this.flags = new Uint8Array(flags.subarray(0, n));
    this.labels = Array.from({ length: n }, (_, i) => labels[i] ?? "");
    this.centerPts = new Float32Array(n * 2);
    this.flagsFloat = new Float32Array(n);
    this.dirtyGpu = true;
    this.notify();
  }

  /** Hot-path drag update for one peak (zero React state). */
  setPeakPosition(index: number, xPpm: number, yPpm: number): void {
    if (index < 0 || index >= this.count) {
      return;
    }
    this.xyPpm[index * 2] = xPpm;
    this.xyPpm[index * 2 + 1] = yPpm;
    this.dirtyGpu = true;
    this.notify();
  }

  /** Hot-path selection update in the typed `flags` array. */
  setSelected(index: number): void {
    let changed = false;
    for (let i = 0; i < this.count; i++) {
      const prev = this.flags[i]!;
      const next = i === index ? prev | PEAK_FLAG_SELECTED : prev & ~PEAK_FLAG_SELECTED;
      if (next !== prev) {
        this.flags[i] = next;
        changed = true;
      }
    }
    if (changed) {
      this.dirtyGpu = true;
      this.notify();
    }
  }

  /** Hot-path hover update in the typed `flags` array. */
  setHovered(index: number): void {
    let changed = false;
    for (let i = 0; i < this.count; i++) {
      const prev = this.flags[i]!;
      const next = i === index ? prev | PEAK_FLAG_HOVERED : prev & ~PEAK_FLAG_HOVERED;
      if (next !== prev) {
        this.flags[i] = next;
        changed = true;
      }
    }
    if (changed) {
      this.dirtyGpu = true;
      this.notify();
    }
  }

  setVisible(visible: boolean): void {
    if (this.visible !== visible) {
      this.visible = visible;
      this.notify();
    }
  }

  setShowLabels(show: boolean): void {
    if (this.showLabels !== show) {
      this.showLabels = show;
      this.notify();
    }
  }

  setStyle(patch: Partial<PeakLayerStyle>): void {
    this.style = { ...this.style, ...patch };
    this.notify();
  }

  /**
   * Hit-tests peaks in ppm space projected onto the plot viewport.
   * Returns the index of the closest peak within `radiusPx` CSS pixels, or `-1`.
   */
  hitTest(plotX: number, plotY: number, camera: Camera2D, radiusPx = 10): number {
    if (!this.visible || this.count === 0) {
      return -1;
    }
    const cal = camera.calibration;
    if (!cal) {
      return -1;
    }
    const r2 = radiusPx * radiusPx;
    let best = -1;
    let bestDist2 = r2;
    for (let i = 0; i < this.count; i++) {
      const xPt = ppmToPoint(this.xyPpm[i * 2]!, cal[0]);
      const yPt = ppmToPoint(this.xyPpm[i * 2 + 1]!, cal[1]);
      const sc = camera.pointToScreen(xPt, yPt);
      const dx = sc.x - plotX;
      const dy = sc.y - plotY;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestDist2) {
        bestDist2 = d2;
        best = i;
      }
    }
    return best;
  }

  /** Returns peaks converted to point coordinates for vector export (`P2-04`). */
  getExportPeaks(camera: Camera2D): ExportPeak[] {
    const cal = camera.calibration;
    if (!this.visible || !cal || this.count === 0) {
      return [];
    }
    const out: ExportPeak[] = [];
    for (let i = 0; i < this.count; i++) {
      const xPpm = this.xyPpm[i * 2]!;
      const yPpm = this.xyPpm[i * 2 + 1]!;
      out.push({
        xPoint: ppmToPoint(xPpm, cal[0]),
        yPoint: ppmToPoint(yPpm, cal[1]),
        xPpm,
        yPpm,
        negative: (this.flags[i]! & PEAK_FLAG_NEGATIVE) !== 0,
        label: this.labels[i] ?? "",
      });
    }
    return out;
  }

  /** Draws instanced peak markers into the active WebGL2 pane. */
  draw(ctx: PaneRenderContext, camera: Camera2D): void {
    if (!this.visible || this.count === 0) {
      return;
    }
    const cal = camera.calibration;
    if (!cal) {
      return;
    }
    const calKey = `${cal[0].size}:${cal[0].swHz}:${cal[0].origHz}:${cal[0].obsMhz}|${cal[1].size}:${cal[1].swHz}:${cal[1].origHz}:${cal[1].obsMhz}`;
    const { gl } = ctx;
    if (this.dirtyGpu || calKey !== this.lastCalKey) {
      for (let i = 0; i < this.count; i++) {
        this.centerPts[i * 2] = ppmToPoint(this.xyPpm[i * 2]!, cal[0]);
        this.centerPts[i * 2 + 1] = ppmToPoint(this.xyPpm[i * 2 + 1]!, cal[1]);
        this.flagsFloat[i] = this.flags[i]!;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.centerBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.centerPts, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flagBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.flagsFloat, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this.dirtyGpu = false;
      this.lastCalKey = calKey;
    }

    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform4fv(this.uView, camera.viewUniform());
    gl.uniform2f(this.uViewport, Math.max(1, ctx.rect.width), Math.max(1, ctx.rect.height));
    gl.uniform1f(this.uRadius, this.style.radiusPx);
    gl.uniform4fv(this.uPosColor, this.style.positiveColor);
    gl.uniform4fv(this.uNegColor, this.style.negativeColor);
    gl.uniform4fv(this.uSelColor, this.style.selectedColor);
    gl.uniform4fv(this.uHovColor, this.style.hoveredColor);

    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    gl.bindVertexArray(null);
  }

  /** Draws peak assignment labels into `HudOverlay2D`'s 2D canvas context. */
  drawLabels(
    ctx: CanvasRenderingContext2D,
    camera: Camera2D,
    plot: { x: number; y: number; width: number; height: number },
  ): void {
    if (!this.visible || !this.showLabels || this.count === 0) {
      return;
    }
    const cal = camera.calibration;
    if (!cal) {
      return;
    }
    ctx.save();
    ctx.font = this.style.labelFont;
    ctx.fillStyle = this.style.labelColor;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    for (let i = 0; i < this.count; i++) {
      const label = this.labels[i];
      if (!label || label === "None") {
        continue;
      }
      const xPt = ppmToPoint(this.xyPpm[i * 2]!, cal[0]);
      const yPt = ppmToPoint(this.xyPpm[i * 2 + 1]!, cal[1]);
      const sc = camera.pointToScreen(xPt, yPt);
      if (sc.x < -16 || sc.x > plot.width + 16 || sc.y < -16 || sc.y > plot.height + 16) {
        continue;
      }
      const selected = (this.flags[i]! & PEAK_FLAG_SELECTED) !== 0;
      if (selected) {
        ctx.fillStyle = "#52f285";
      } else {
        ctx.fillStyle = this.style.labelColor;
      }
      ctx.fillText(label, plot.x + sc.x + this.style.labelOffsetX, plot.y + sc.y + this.style.labelOffsetY);
    }
    ctx.restore();
  }

  dispose(): void {
    const { gl } = this.manager;
    gl.deleteBuffer(this.centerBuf);
    gl.deleteBuffer(this.flagBuf);
    gl.deleteVertexArray(this.vao);
  }

  private notify(): void {
    this.manager.requestRender();
    this.onChanged?.();
  }
}
