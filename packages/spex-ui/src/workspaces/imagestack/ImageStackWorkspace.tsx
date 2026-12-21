// ImageStackWorkspace: Multi-frame Image Stack Scrubber, Box/Polygon ROI
// Inspector, and Native/pcaNMR PCA Workspace (`imageView.tcl`) — P3-04.
//
// Hot-path invariant (AGENTS.md §1.5): scrubbing the frame slider mutates
// imperative refs and redraws the 2D canvas directly via requestAnimationFrame
// with ZERO React state updates or React tree commits during scrubbing.

import { canvasToData, drawRoiOverlay, type RoiShapeSpec, type RoiViewport } from "@spex/canvas";
import { type ImageStackAnalysis, loadDsp } from "@spex/dsp-wasm";
import type { SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, type MouseEvent as ReactMouseEvent, useCallback, useEffect, useRef, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";

export interface ImageStackWorkspaceProps {
  provider: SpectrumDataProvider;
  initialStackPath?: string | undefined;
  debugHandle?: boolean | undefined;
}

export interface ImageStackDebugHandle {
  frameCount(): number;
  activeFrame(): number;
  scrubFrame(index: number): void;
  setRoi(roi: RoiShapeSpec): void;
  analysis(): ImageStackAnalysis | null;
}

declare global {
  interface Window {
    spexImageStack?: ImageStackDebugHandle;
  }
}

const DEFAULT_STACK_PATH = "imagestack/frame%03d.ft3";
const CANVAS_W = 384;
const CANVAS_H = 384;
const DEFAULT_ROI: RoiShapeSpec = { kind: "box", x0: 4, y0: 4, x1: 16, y1: 16 };

type ViewLayer = "frame" | "pc1" | "pc2";

export function ImageStackWorkspace({
  provider,
  initialStackPath = DEFAULT_STACK_PATH,
  debugHandle = false,
}: ImageStackWorkspaceProps) {
  const [stackPath, setStackPath] = useState(initialStackPath);
  const [frameCount, setFrameCount] = useState(0);
  const [viewLayer, setViewLayer] = useState<ViewLayer>("frame");
  const [roiTool, setRoiTool] = useState<"box" | "polygon">("box");
  const [roi, setRoi] = useState<RoiShapeSpec>(DEFAULT_ROI);
  const [draftPoly, setDraftPoly] = useState<[number, number][]>([]);
  const [analysis, setAnalysis] = useState<ImageStackAnalysis | null>(null);
  const [status, setStatus] = useState("Loading image stack…");

  // Imperative refs for 60 FPS zero-commit frame scrubbing.
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameLabelRef = useRef<HTMLSpanElement | null>(null);
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const activeFrameRef = useRef(0);
  const stackDataRef = useRef<{
    nFrames: number;
    nx: number;
    ny: number;
    flat: Float32Array;
    xAxis: Float32Array;
    yAxis: Float32Array;
    globalMax: number;
  } | null>(null);
  const roiRef = useRef<RoiShapeSpec>(roi);
  const draftRef = useRef<[number, number][]>(draftPoly);
  const viewLayerRef = useRef<ViewLayer>(viewLayer);
  const analysisRef = useRef<ImageStackAnalysis | null>(analysis);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    roiRef.current = roi;
  }, [roi]);
  useEffect(() => {
    draftRef.current = draftPoly;
  }, [draftPoly]);
  useEffect(() => {
    viewLayerRef.current = viewLayer;
  }, [viewLayer]);
  useEffect(() => {
    analysisRef.current = analysis;
  }, [analysis]);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const sd = stackDataRef.current;
    if (!canvas || !sd) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { nx, ny, flat, globalMax } = sd;
    const planeLen = nx * ny;
    const layer = viewLayerRef.current;
    const an = analysisRef.current;

    let src: Float32Array | number[];
    let offset: number;
    let scaleMax = globalMax;
    let signed = false;

    if ((layer === "pc1" || layer === "pc2") && an && an.pca.scores.length >= planeLen) {
      const comp = layer === "pc1" ? 0 : Math.min(1, an.pca.nComponents - 1);
      src = an.pca.scores;
      offset = comp * planeLen;
      let m = 1e-9;
      for (let i = 0; i < planeLen; i++) {
        m = Math.max(m, Math.abs(src[offset + i] ?? 0));
      }
      scaleMax = m;
      signed = true;
    } else {
      const f = Math.max(0, Math.min(sd.nFrames - 1, activeFrameRef.current));
      src = flat;
      offset = f * planeLen;
    }

    const off = document.createElement("canvas");
    off.width = nx;
    off.height = ny;
    const octx = off.getContext("2d");
    if (octx) {
      const img = octx.createImageData(nx, ny);
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          const raw = (src[offset + (ny - 1 - iy) * nx + ix] ?? 0) / Math.max(1e-9, scaleMax);
          const idx = (iy * nx + ix) * 4;
          if (signed) {
            img.data[idx] = raw < 0 ? Math.round(-raw * 255) : 18;
            img.data[idx + 1] = Math.round(Math.abs(raw) * 120);
            img.data[idx + 2] = raw > 0 ? Math.round(raw * 255) : 28;
          } else {
            const v = Math.max(0, Math.min(1, raw));
            img.data[idx] = Math.round(v * 255);
            img.data[idx + 1] = Math.round(Math.pow(v, 0.75) * 210);
            img.data[idx + 2] = Math.round(35 + Math.pow(v, 0.45) * 220);
          }
          img.data[idx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0, CANVAS_W, CANVAS_H);
    }

    const vp: RoiViewport = {
      left: 0,
      top: 0,
      width: CANVAS_W,
      height: CANVAS_H,
      xLeft: 0,
      xRight: nx - 1,
      yBottom: 0,
      yTop: ny - 1,
    };
    drawRoiOverlay(ctx, vp, roiRef.current, draftRef.current);
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      drawCanvas();
    });
  }, [drawCanvas]);

  // Imperative zero-commit frame scrubber (AGENTS.md §1.5).
  const scrubFrameImperative = useCallback(
    (nextFrame: number) => {
      const sd = stackDataRef.current;
      const clamped = sd ? Math.max(0, Math.min(sd.nFrames - 1, Math.round(nextFrame))) : 0;
      activeFrameRef.current = clamped;
      if (sliderRef.current) {
        sliderRef.current.value = String(clamped);
      }
      if (frameLabelRef.current && sd) {
        frameLabelRef.current.textContent = `Frame ${clamped + 1} / ${sd.nFrames}`;
      }
      scheduleDraw();
    },
    [scheduleDraw],
  );

  const runAnalysis = useCallback(async (shape: RoiShapeSpec) => {
    const sd = stackDataRef.current;
    if (!sd) return;
    const dsp = await loadDsp();
    const res = dsp.analyzeImageStack(
      sd.flat,
      sd.nFrames,
      sd.nx,
      sd.ny,
      sd.xAxis,
      sd.yAxis,
      shape,
      activeFrameRef.current,
      Math.min(3, sd.nFrames),
      false,
      false,
    );
    setAnalysis(res);
  }, []);

  // Load stack frames on mount / stackPath change.
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        setStatus(`Loading ${stackPath}…`);
        const meta = await provider.openSpectrum(stackPath);
        const nFrames = Math.max(1, meta.axes[2]?.size ?? 1);
        const planes = await Promise.all(
          Array.from({ length: nFrames }, (_, k) =>
            provider.fetchPlane(meta.id, {
              xAxis: 0,
              yAxis: 1,
              fixedIndices: [0, 0, k, 0],
              component: "real",
            }),
          ),
        );
        if (!active || planes.length === 0) return;
        const nx = planes[0]!.width;
        const ny = planes[0]!.height;
        const flat = new Float32Array(nFrames * nx * ny);
        let globalMax = 1e-9;
        planes.forEach((p, k) => {
          flat.set(p.data, k * nx * ny);
          for (const v of p.data) {
            if (Math.abs(v) > globalMax) globalMax = Math.abs(v);
          }
        });
        const xAxis = Float32Array.from({ length: nx }, (_, i) => i);
        const yAxis = Float32Array.from({ length: ny }, (_, i) => i);
        stackDataRef.current = { nFrames, nx, ny, flat, xAxis, yAxis, globalMax };
        activeFrameRef.current = 0;
        setFrameCount(nFrames);
        if (frameLabelRef.current) {
          frameLabelRef.current.textContent = `Frame 1 / ${nFrames}`;
        }
        await runAnalysis(roiRef.current);
        drawCanvas();
        setStatus(`Loaded ${nFrames} frames (${nx}×${ny})`);
      } catch (err) {
        if (active) {
          setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    })();
    return () => {
      active = false;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [provider, stackPath, runAnalysis, drawCanvas]);

  useEffect(() => {
    drawCanvas();
  }, [roi, draftPoly, viewLayer, analysis, drawCanvas]);

  const handleCanvasClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const sd = stackDataRef.current;
    const canvas = canvasRef.current;
    if (!sd || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
    const py = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
    const vp: RoiViewport = {
      left: 0,
      top: 0,
      width: CANVAS_W,
      height: CANVAS_H,
      xLeft: 0,
      xRight: sd.nx - 1,
      yBottom: 0,
      yTop: sd.ny - 1,
    };
    const pt = canvasToData(vp, px, py);
    if (roiTool === "polygon") {
      setDraftPoly((prev) => [...prev, pt]);
    } else {
      const next: RoiShapeSpec = {
        kind: "box",
        x0: Math.max(0, pt[0] - 5),
        y0: Math.max(0, pt[1] - 5),
        x1: Math.min(sd.nx - 1, pt[0] + 5),
        y1: Math.min(sd.ny - 1, pt[1] + 5),
      };
      setRoi(next);
      void runAnalysis(next);
    }
  };

  const finishPolygon = () => {
    if (draftPoly.length < 3) return;
    const next: RoiShapeSpec = { kind: "polygon", vertices: draftPoly };
    setRoi(next);
    setDraftPoly([]);
    void runAnalysis(next);
  };

  useEffect(() => {
    if (!debugHandle) return;
    window.spexImageStack = {
      frameCount: () => stackDataRef.current?.nFrames ?? 0,
      activeFrame: () => activeFrameRef.current,
      scrubFrame: (index) => scrubFrameImperative(index),
      setRoi: (next) => {
        setRoi(next);
        void runAnalysis(next);
      },
      analysis: () => analysisRef.current,
    };
    return () => {
      delete window.spexImageStack;
    };
  }, [debugHandle, scrubFrameImperative, runAnalysis]);

  return (
    <div style={styles.root} data-testid="imagestack-workspace">
      <div style={styles.toolbar}>
        <label style={styles.label}>
          Stack:
          <input
            type="text"
            value={stackPath}
            onChange={(e) => setStackPath(e.target.value)}
            style={styles.input}
          />
        </label>
        <label style={styles.label}>
          <span ref={frameLabelRef} data-testid="imagestack-frame-label">
            Frame 1 / {Math.max(1, frameCount)}
          </span>
          <input
            ref={sliderRef}
            type="range"
            min={0}
            max={Math.max(0, frameCount - 1)}
            defaultValue={0}
            data-testid="imagestack-frame-slider"
            onInput={(e) => scrubFrameImperative(Number((e.target as HTMLInputElement).value))}
            style={{ width: 140 }}
          />
        </label>
        <label style={styles.label}>
          Layer:
          <select
            value={viewLayer}
            onChange={(e) => setViewLayer(e.target.value as ViewLayer)}
            style={styles.select}
            data-testid="imagestack-layer"
          >
            <option value="frame">Stack Frame</option>
            <option value="pc1">PCA Score PC1</option>
            <option value="pc2">PCA Score PC2</option>
          </select>
        </label>
        <div style={styles.tabGroup}>
          <button
            type="button"
            data-testid="imagestack-tool-box"
            style={{ ...styles.tabBtn, ...(roiTool === "box" ? styles.tabBtnActive : {}) }}
            onClick={() => setRoiTool("box")}
          >
            Box ROI
          </button>
          <button
            type="button"
            data-testid="imagestack-tool-polygon"
            style={{ ...styles.tabBtn, ...(roiTool === "polygon" ? styles.tabBtnActive : {}) }}
            onClick={() => setRoiTool("polygon")}
          >
            Polygon ROI
          </button>
          {draftPoly.length >= 3 && (
            <button type="button" data-testid="imagestack-finish-poly" onClick={finishPolygon}>
              Close Polygon ({draftPoly.length})
            </button>
          )}
        </div>
        <span style={styles.status} data-testid="imagestack-status">
          {status}
        </span>
      </div>

      <div style={styles.split}>
        <div style={styles.canvasWrap}>
          <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            onClick={handleCanvasClick}
            data-testid="imagestack-canvas"
            style={styles.canvas}
          />
        </div>
        <div style={styles.sidePanel}>
          <h3 style={styles.panelTitle}>ROI Intensity Trace</h3>
          {analysis && (
            <svg width={320} height={110} style={{ background: "#0d1117", borderRadius: 4 }}>
              {(() => {
                const ys = analysis.roiStats.map((s) => s.mean);
                const maxY = Math.max(1e-6, ...ys);
                const pts = ys
                  .map((y, i) => {
                    const x = 20 + (i / Math.max(1, ys.length - 1)) * 285;
                    const py = 95 - (y / maxY) * 80;
                    return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${py.toFixed(1)}`;
                  })
                  .join(" ");
                return (
                  <>
                    <path d={pts} fill="none" stroke="#22d3ee" strokeWidth={2} />
                    {ys.map((y, i) => {
                      const x = 20 + (i / Math.max(1, ys.length - 1)) * 285;
                      const py = 95 - (y / maxY) * 80;
                      return <circle key={i} cx={x} cy={py} r={3} fill="#38bdf8" />;
                    })}
                  </>
                );
              })()}
            </svg>
          )}

          <h3 style={styles.panelTitle}>PCA Explained Variance &amp; Loadings</h3>
          {analysis && (
            <div style={{ fontSize: font.size.sm, display: "flex", flexDirection: "column", gap: 4 }}>
              {analysis.pca.explainedVariance.map((ev, i) => (
                <div key={i} data-testid={`imagestack-pca-pc${i + 1}`}>
                  PC{i + 1}: <strong>{(ev * 100).toFixed(2)}%</strong>
                </div>
              ))}
              <div style={{ color: color.textMuted }}>
                ROI Pixels: {analysis.roiStats[0]?.pixelCount ?? 0} | Frame 1 Mean:{" "}
                {(analysis.roiStats[0]?.mean ?? 0).toFixed(2)}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const styles = {
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    background: color.bg,
    color: color.text,
    fontFamily: font.ui,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space.md,
    padding: `${space.sm}px ${space.md}px`,
    background: color.surface,
    borderBottom: `1px solid ${color.border}`,
  },
  tabGroup: { display: "flex", gap: 4 },
  tabBtn: {
    background: "transparent",
    color: color.textMuted,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "3px 8px",
    fontSize: font.size.sm,
    cursor: "pointer",
  },
  tabBtnActive: {
    background: color.chrome,
    color: color.text,
    borderColor: "#38bdf8",
  },
  label: { display: "flex", alignItems: "center", gap: 6, fontSize: font.size.sm },
  input: {
    width: 175,
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 6px",
    fontSize: font.size.sm,
  },
  select: {
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 6px",
    fontSize: font.size.sm,
  },
  status: { marginLeft: "auto", fontSize: font.size.sm, color: color.textMuted },
  split: { flex: 1, minHeight: 0, display: "flex", gap: space.md, padding: space.md },
  canvasWrap: { flex: 1, display: "flex", alignItems: "flex-start", justifyContent: "center" },
  canvas: {
    width: CANVAS_W,
    height: CANVAS_H,
    cursor: "crosshair",
    borderRadius: 6,
    border: `1px solid ${color.border}`,
  },
  sidePanel: {
    width: 360,
    flexShrink: 0,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    padding: space.md,
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    overflowY: "auto",
  },
  panelTitle: { margin: 0, fontSize: font.size.md },
} satisfies Record<string, CSSProperties>;
