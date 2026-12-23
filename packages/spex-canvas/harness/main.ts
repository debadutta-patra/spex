// Visual test harness for the P1-06 engine (e2e/canvas-engine.spec.ts).
//
// One WebGL2 context, three panes (main 2D view, X projection above it, Y
// projection to its right) and a Canvas 2D HUD on top. The plane is synthetic
// and deterministic, so snapshots need no backend.
//
// Query parameters:
//   scene = contour | pixmap | both   (draw mode; default contour)
//   tile  = N                          (force tiles of at most N texels)
//   slices = 1                         (superimpose X and Y slices through the tallest peak)
//   pivot = 1                          (show an X phasing pivot line)

import {
  type AxisCalibration,
  Camera2D,
  ContextManager,
  divergingLut,
  HudOverlay2D,
  type Pane,
  type PaneRect,
  type PaneRenderContext,
  Plane2DPane,
  type PlaneDrawMode,
  stepContourLevels,
  Trace1DRenderer,
} from "../src/index";

const NX = 384;
const NY = 192;
const AXES: [AxisCalibration, AxisCalibration] = [
  // HN: 10.5 .. 6.0 ppm at 600 MHz.
  { size: NX, swHz: 4.5 * 600, origHz: 6.0 * 600, obsMhz: 600 },
  // N15: 135 .. 100 ppm at 60.8 MHz.
  { size: NY, swHz: 35 * 60.8, origHz: 100 * 60.8, obsMhz: 60.8 },
];

/** Deterministic 32-bit LCG in [0, 1). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Gaussian peaks (40 positive, 6 negative) on low uniform noise; noise MAD ~1. */
function syntheticPlane(): { data: Float32Array; peak: { x: number; y: number } } {
  const rand = lcg(20261213);
  const data = new Float32Array(NX * NY);
  for (let i = 0; i < data.length; i++) {
    data[i] = (rand() + rand() + rand() - 1.5) * 1.2;
  }
  let peak = { x: 0, y: 0, h: 0 };
  for (let p = 0; p < 46; p++) {
    const cx = 12 + rand() * (NX - 24);
    const cy = 8 + rand() * (NY - 16);
    const wx = 1.6 + rand() * 2.4;
    const wy = 1.2 + rand() * 2.0;
    const h = (p < 40 ? 1 : -1) * 40 * Math.exp(rand() * Math.log(30));
    if (h > peak.h) {
      peak = { x: Math.round(cx), y: Math.round(cy), h };
    }
    const x0 = Math.max(0, Math.floor(cx - 5 * wx));
    const x1 = Math.min(NX - 1, Math.ceil(cx + 5 * wx));
    const y0 = Math.max(0, Math.floor(cy - 5 * wy));
    const y1 = Math.min(NY - 1, Math.ceil(cy + 5 * wy));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / wx;
        const dy = (y - cy) / wy;
        data[y * NX + x]! += h * Math.exp(-0.5 * (dx * dx + dy * dy));
      }
    }
  }
  return { data, peak };
}

/** Skyline projection (largest magnitude, signed) along rows or columns. */
function projection(data: Float32Array, along: "x" | "y"): Float32Array {
  const out = new Float32Array(along === "x" ? NX : NY);
  for (let y = 0; y < NY; y++) {
    for (let x = 0; x < NX; x++) {
      const v = data[y * NX + x]!;
      const i = along === "x" ? x : y;
      if (Math.abs(v) > Math.abs(out[i]!)) {
        out[i] = v;
      }
    }
  }
  return out;
}

function extent(values: Float32Array): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return [lo, hi];
}

/** A pane that only draws traces, following the main camera. */
class TracePane implements Pane {
  background = [0.06, 0.075, 0.1, 1] as [number, number, number, number];
  constructor(
    readonly id: string,
    public rect: PaneRect,
    private readonly traces: Trace1DRenderer,
    private readonly camera: Camera2D,
  ) {}
  render(ctx: PaneRenderContext): void {
    this.traces.draw(ctx, this.camera);
  }
}

const params = new URLSearchParams(location.search);
const mode = (params.get("scene") ?? "contour") as PlaneDrawMode;
const tile = params.get("tile");

const glCanvas = document.getElementById("gl") as HTMLCanvasElement;
const hudCanvas = document.getElementById("hud") as HTMLCanvasElement;
const readout = document.getElementById("readout") as HTMLDivElement;

const manager = new ContextManager(glCanvas, tile ? { maxTileSize: Number(tile) } : {});
const camera = new Camera2D();
camera.setData(NX, NY, AXES);
const hud = new HudOverlay2D(hudCanvas, camera, {
  margins: { left: 64, right: 104, top: 104, bottom: 44 },
  labels: ["HN", "N15"],
});

const plot = hud.plotRect();
const overlay = new Trace1DRenderer(manager);
const main = new Plane2DPane(manager, { id: "main", rect: plot, mode, camera, traces: overlay });
main.pixmap.setLut(divergingLut(manager.theme.background, [1, 0.78, 0.3], [0.35, 0.75, 1]));
const xProjTraces = new Trace1DRenderer(manager);
const yProjTraces = new Trace1DRenderer(manager);
const xPane = new TracePane("x-proj", { x: plot.x, y: 16, width: plot.width, height: 80 }, xProjTraces, camera);
const yPane = new TracePane(
  "y-proj",
  { x: plot.x + plot.width + 16, y: plot.y, width: 80, height: plot.height },
  yProjTraces,
  camera,
);
manager.addPane(main);
manager.addPane(xPane);
manager.addPane(yPane);

const { data, peak } = syntheticPlane();
main.setPlane("synthetic", { width: NX, height: NY, data, noiseMad: 1 });

const xProj = projection(data, "x");
const yProj = projection(data, "y");
const [xlo, xhi] = extent(xProj);
const [ylo, yhi] = extent(yProj);
const pad = (lo: number, hi: number): [number, number] => [lo - 0.08 * (hi - lo), hi + 0.08 * (hi - lo)];
xProjTraces.setTrace("x", { axis: "x", data: xProj, color: [0.9, 0.75, 0.35, 1], valueRange: pad(xlo, xhi) });
yProjTraces.setTrace("y", { axis: "y", data: yProj, color: [0.45, 0.8, 1, 1], valueRange: pad(ylo, yhi) });

if (params.get("slices") === "1") {
  const row = data.slice(peak.y * NX, (peak.y + 1) * NX);
  const col = new Float32Array(NY);
  for (let y = 0; y < NY; y++) {
    col[y] = data[y * NX + peak.x]!;
  }
  const [rlo, rhi] = extent(row);
  const [clo, chi] = extent(col);
  // The X slice sits in the lower third of the pane, the Y slice in the left third.
  overlay.setTrace("x-slice", {
    axis: "x",
    data: row,
    color: [0.3, 1, 0.5, 0.9],
    valueRange: [rlo - 0.1 * (rhi - rlo), rlo + 3 * (rhi - rlo)],
    lineWidth: 1.5,
  });
  overlay.setTrace("y-slice", {
    axis: "y",
    data: col,
    color: [1, 0.45, 0.85, 0.9],
    valueRange: [clo - 0.1 * (chi - clo), clo + 3 * (chi - clo)],
    lineWidth: 1.5,
  });
}
if (params.get("pivot") === "1") {
  hud.setPivot({ axis: "x", ppm: 9.3 });
}

manager.resize(1);
hud.resize(1);

// ---- interaction: rubber band, wheel zoom, crosshair (all imperative) ----

let drag: { x0: number; y0: number; x1: number; y1: number } | null = null;

function plotPoint(event: MouseEvent): { x: number; y: number } {
  const r = hudCanvas.getBoundingClientRect();
  return hud.toPlot(event.clientX - r.left, event.clientY - r.top);
}

function inside(p: { x: number; y: number }): boolean {
  return p.x >= 0 && p.y >= 0 && p.x <= plot.width && p.y <= plot.height;
}

hudCanvas.addEventListener("mousedown", (event) => {
  const p = plotPoint(event);
  if (event.button === 0 && inside(p)) {
    drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  }
});
window.addEventListener("mousemove", (event) => {
  const p = plotPoint(event);
  if (drag) {
    drag.x1 = Math.min(Math.max(p.x, 0), plot.width);
    drag.y1 = Math.min(Math.max(p.y, 0), plot.height);
    hud.setRubberBand(drag);
  }
  if (inside(p)) {
    hud.setCursor(p);
    const ppm = camera.screenToPpm(p.x, p.y);
    readout.textContent = `${ppm.x.toFixed(3)} ppm, ${ppm.y.toFixed(2)} ppm`;
  } else {
    hud.setCursor(null);
  }
});
window.addEventListener("mouseup", () => {
  if (drag) {
    camera.zoomToRect(drag.x0, drag.y0, drag.x1, drag.y1);
    drag = null;
    hud.setRubberBand(null);
  }
});
hudCanvas.addEventListener(
  "wheel",
  (event) => {
    const p = plotPoint(event);
    if (inside(p)) {
      event.preventDefault();
      camera.zoomAt(p.x, p.y, Math.exp(-event.deltaY * 0.002));
    }
  },
  { passive: false },
);
window.addEventListener("keydown", (event) => {
  if (event.key === "f") {
    camera.fullView();
  } else if (event.key === "b") {
    camera.back();
  } else if (event.key === "+" || event.key === "-") {
    main.contour.setLevels(stepContourLevels(main.contour.getLevels(), event.key === "+" ? 1 : -1));
  }
});

// ---- test hooks ----

/** Draws now and returns the main pane's pixels, base64-encoded RGBA rows. */
function mainPanePixels(): string {
  manager.render();
  const gl = manager.gl;
  const w = Math.round(plot.width);
  const h = Math.round(plot.height);
  const pixels = new Uint8Array(w * h * 4);
  gl.readPixels(plot.x, glCanvas.height - plot.y - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let s = "";
  for (let i = 0; i < pixels.length; i += 0x8000) {
    s += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

const harness = {
  manager,
  camera,
  hud,
  main,
  peak,
  plot,
  mainPanePixels,
  renderNow(): void {
    manager.render();
    hud.render();
  },
  errors: (): number[] => manager.takeErrors(),
  stats: () => ({
    frames: manager.frameCount,
    uploads: manager.textures.stats.uploads,
    texturesCreated: manager.textures.stats.texturesCreated,
    tiles: main.texture?.tiles.length ?? 0,
    panes: manager.paneIds,
    maxTextureSize: manager.maxTextureSize,
  }),
};

declare global {
  interface Window {
    spexHarness?: typeof harness;
  }
}

window.spexHarness = harness;
harness.renderNow();
const errors = manager.takeErrors();
glCanvas.dataset.glErrors = String(errors.length);
glCanvas.dataset.state = errors.length ? "error" : "ready";
