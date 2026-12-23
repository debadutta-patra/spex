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

import { PathField } from "../../shell/PathField";
import { color, font, radius, space } from "../../shell/tokens";
import { useKeptState } from "../../state/drafts";
import { besideFile } from "../../state/paths";
import { useOptionalSpexStoreApi } from "../../state/react";
import { unless, useLimits } from "../../state/limits";
import { cellNumber, useQuantRunner } from "../quant/quant-job";
import { QuantNote } from "../quant/QuantNote";
import { frameFile, readFrames } from "../quant/stack-frames";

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

/** One of this repository's fixtures, for development and tests. */
const SAMPLE_STACK_PATH = "imagestack/frame%03d.ft3";
const CANVAS_W = 384;
const CANVAS_H = 384;
const DEFAULT_ROI: RoiShapeSpec = { kind: "box", x0: 4, y0: 4, x1: 16, y1: 16 };

type ViewLayer = "frame" | "pc1" | "pc2" | "classes";

/** Components computed, when the stack has as many frames. */
const N_COMPONENTS = 3;
const CLASS_COLORS: [number, number, number][] = [
  [56, 189, 248],
  [250, 204, 21],
  [244, 114, 182],
  [74, 222, 128],
  [251, 146, 60],
  [167, 139, 250],
  [248, 113, 113],
  [45, 212, 191],
];
const classColor = (c: number) => CLASS_COLORS[c % CLASS_COLORS.length]!;

/** A `pcaNMR` result, valid for one stack and one pair of options. */
interface NmrPipePca {
  key: string;
  nComponents: number;
  /** Fractions, as the native PCA's. */
  explainedVariance: number[];
  scores: Float32Array;
}

/** `imClassify`'s 1-based class of each pixel, and the pixels per class. */
interface ClassMap {
  stackPath: string;
  data: Float32Array;
  counts: number[];
}

/** A region of interest as the polygon a classification job takes. */
function roiPolygon(roi: RoiShapeSpec): { x: number; y: number }[] {
  if (roi.kind === "polygon") {
    return roi.vertices.map(([x, y]) => ({ x, y }));
  }
  const { x0, y0, x1, y1 } = roi;
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

export function ImageStackWorkspace({
  provider,
  initialStackPath,
  debugHandle = false,
}: ImageStackWorkspaceProps) {
  const limits = useLimits();
  // Kept while another workspace is shown: a running job puts its result here.
  const store = useOptionalSpexStoreApi();
  const [stackPath, setStackPath] = useKeptState(store, "stack:path", initialStackPath ?? (debugHandle ? SAMPLE_STACK_PATH : ""));
  const [frameCount, setFrameCount] = useState(0);
  const [viewLayer, setViewLayer] = useKeptState<ViewLayer>(store, "stack:layer", "frame");
  const [roiTool, setRoiTool] = useState<"box" | "polygon">("box");
  const [roi, setRoi] = useState<RoiShapeSpec>(DEFAULT_ROI);
  const [draftPoly, setDraftPoly] = useState<[number, number][]>([]);
  const [analysis, setAnalysis] = useState<ImageStackAnalysis | null>(null);
  const [status, setStatus] = useState("Loading image stack…");
  const [center, setCenter] = useKeptState(store, "stack:center", false);
  const [scale, setScale] = useKeptState(store, "stack:scale", false);
  const [outDir, setOutDir] = useKeptState(store, "stack:outDir", "");
  const [nmrPca, setNmrPca] = useKeptState<NmrPipePca | null>(store, "stack:pca", null);
  const [classes, setClasses] = useKeptState<RoiShapeSpec[]>(store, "stack:classes", []);
  const [classMap, setClassMap] = useKeptState<ClassMap | null>(store, "stack:classMap", null);
  const quant = useQuantRunner(provider, "stack");
  const pcaKey = JSON.stringify([stackPath, center, scale]);
  // Results of another stack or other options are not shown.
  const shownPca = nmrPca?.key === pcaKey ? nmrPca : (analysis?.pca ?? null);
  const shownClasses = classMap?.stackPath === stackPath ? classMap : null;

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
  const pcaRef = useRef<{ nComponents: number; scores: Float32Array | number[] } | null>(null);
  const classMapRef = useRef<ClassMap | null>(null);
  const pcaOptionsRef = useRef({ center, scale });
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
  useEffect(() => {
    pcaRef.current = shownPca;
    classMapRef.current = shownClasses;
  }, [shownPca, shownClasses]);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const sd = stackDataRef.current;
    if (!canvas || !sd) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { nx, ny, flat, globalMax } = sd;
    const planeLen = nx * ny;
    const layer = viewLayerRef.current;
    const pca = pcaRef.current;
    const classed = layer === "classes" && classMapRef.current?.data.length === planeLen ? classMapRef.current : null;

    let src: Float32Array | number[];
    let offset: number;
    let scaleMax = globalMax;
    let signed = false;

    if (classed) {
      src = classed.data;
      offset = 0;
    } else if ((layer === "pc1" || layer === "pc2") && pca && pca.scores.length >= planeLen) {
      const comp = layer === "pc1" ? 0 : Math.min(1, pca.nComponents - 1);
      src = pca.scores;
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
          const value = src[offset + (ny - 1 - iy) * nx + ix] ?? 0;
          const raw = value / Math.max(1e-9, scaleMax);
          const idx = (iy * nx + ix) * 4;
          if (classed) {
            [img.data[idx], img.data[idx + 1], img.data[idx + 2]] = value >= 1 ? classColor(value - 1) : [13, 17, 23];
          } else if (signed) {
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
      Math.min(N_COMPONENTS, sd.nFrames),
      pcaOptionsRef.current.center,
      pcaOptionsRef.current.scale,
    );
    setAnalysis(res);
  }, []);

  // Load stack frames on mount / stackPath change.
  useEffect(() => {
    let active = true;
    void (async () => {
      if (!stackPath) {
        setStatus("Choose an image stack");
        return;
      }
      try {
        setStatus(`Loading ${stackPath}…`);
        const planes = await readFrames(provider, stackPath);
        const nFrames = planes.length;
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
        if (sliderRef.current) {
          sliderRef.current.value = "0";
        }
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
  }, [roi, draftPoly, viewLayer, analysis, shownPca, shownClasses, drawCanvas]);

  const changeStack = (path: string) => {
    setStackPath(path);
    setClasses([]);
  };

  const changePcaOptions = (next: { center: boolean; scale: boolean }) => {
    pcaOptionsRef.current = next;
    setCenter(next.center);
    setScale(next.scale);
    runAnalysis(roiRef.current).catch((e: unknown) => setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`));
  };

  const jobDir = () => outDir || besideFile(stackPath, "spex_stack");

  const runPcaNmr = () => {
    const sd = stackDataRef.current;
    if (!sd) return;
    const nComponents = Math.min(N_COMPONENTS, sd.nFrames);
    const planeLen = sd.nx * sd.ny;
    quant.start(async (run, note) => {
      note("Running pcaNMR…");
      const plan = await run({ kind: "pca", stack: stackPath, components: nComponents, center, scale, outDir: jobDir() });
      const [summaryTab, , scoreTemplate] = plan.outputs;
      const summary = await provider.readGdbTable(summaryTab!);
      const explainedVariance: number[] = [];
      const scores = new Float32Array(nComponents * planeLen);
      for (let c = 0; c < nComponents; c++) {
        // The summary also has a row for component 0, the mean.
        const row = summary.rows.findIndex((_, i) => cellNumber(summary, i, "COMP", -1) === c + 1);
        if (row < 0) {
          throw new Error(`pcaNMR's summary has no component ${c + 1}`);
        }
        explainedVariance.push(cellNumber(summary, row, "EXPL") / 100);
        const meta = await provider.openSpectrum(frameFile(scoreTemplate!, c + 1)!);
        const plane = await provider.fetchPlane(meta.id, { xAxis: 0, yAxis: 1, fixedIndices: [0, 0, 0, 0], component: "real" });
        if (plane.data.length !== planeLen) {
          throw new Error("pcaNMR's score images do not match the stack");
        }
        scores.set(plane.data, c * planeLen);
      }
      setNmrPca({ key: pcaKey, nComponents, explainedVariance, scores });
      setStatus(`pcaNMR: ${nComponents} components, written to ${plan.cwd}`);
    });
  };

  const runClassify = () => {
    const count = classes.length;
    quant.start(async (run, note) => {
      note("Running imClassify…");
      const plan = await run({ kind: "classify", stack: stackPath, classes: classes.map(roiPolygon), outDir: jobDir() });
      const meta = await provider.openSpectrum(plan.outputs[0]!);
      const { data } = await provider.fetchPlane(meta.id, { xAxis: 0, yAxis: 1, fixedIndices: [0, 0, 0, 0], component: "real" });
      const counts = Array.from({ length: count }, (_, c) => data.reduce((n, v) => n + (v === c + 1 ? 1 : 0), 0));
      setClassMap({ stackPath, data, counts });
      setViewLayer("classes");
      setStatus(`imClassify: ${count} classes, written to ${plan.outputs[0]}`);
    });
  };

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
        <PathField
          label="Stack"
          value={stackPath}
          onCommit={changeStack}
          provider={provider}
          testId="imagestack-path"
          title="A cube, or a %03d series of 2D files (a chosen file opens alone: edit its number to %03d for the series)"
        />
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
            {shownClasses && <option value="classes">Class map</option>}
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
        <QuantNote quant={quant} />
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
            <svg width={320} height={110} style={{ background: color.inset, borderRadius: 4 }}>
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
                    <path d={pts} fill="none" stroke={color.dataPoint} strokeWidth={2} />
                    {ys.map((y, i) => {
                      const x = 20 + (i / Math.max(1, ys.length - 1)) * 285;
                      const py = 95 - (y / maxY) * 80;
                      return <circle key={i} cx={x} cy={py} r={3} fill={color.dataPoint} />;
                    })}
                  </>
                );
              })()}
            </svg>
          )}

          <h3 style={styles.panelTitle}>PCA Explained Variance</h3>
          <div style={styles.row}>
            <label style={styles.label}>
              <input type="checkbox" checked={center} data-testid="imagestack-pca-center" onChange={(e) => changePcaOptions({ center: e.target.checked, scale })} />
              Centre
            </label>
            <label style={styles.label}>
              <input type="checkbox" checked={scale} data-testid="imagestack-pca-scale" onChange={(e) => changePcaOptions({ center, scale: e.target.checked })} />
              Scale
            </label>
            <button type="button" {...unless(limits.jobs, quant.busy || !analysis)} data-testid="imagestack-run-pca" onClick={runPcaNmr}>
              Run pcaNMR
            </button>
            <span
              style={{ color: color.textMuted }}
              data-testid="imagestack-pca-source"
              title="Built in: each component's share of the eigenvalues. pcaNMR: its EXPL column, the drop in residual variance about the mean, so the two differ by a few percent."
            >
              {shownPca === nmrPca && nmrPca ? "pcaNMR" : "built in"}
            </span>
          </div>
          {analysis && shownPca && (
            <div style={{ fontSize: font.size.sm, display: "flex", flexDirection: "column", gap: 4 }}>
              {shownPca.explainedVariance.map((ev, i) => (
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

          <h3 style={styles.panelTitle}>Classes</h3>
          <div style={styles.row}>
            <button type="button" data-testid="imagestack-add-class" title="The mean of the region of interest in each frame is the class's reference" onClick={() => setClasses((prev) => [...prev, roi])}>
              Add ROI as class
            </button>
            <button type="button" {...unless(limits.jobs, quant.busy || classes.length < 2)} data-testid="imagestack-run-classify" onClick={runClassify}>
              Run imClassify
            </button>
          </div>
          {classes.map((_, i) => (
            <div key={i} style={styles.row} data-testid={`imagestack-class-${i + 1}`}>
              <span style={{ width: 10, height: 10, background: `rgb(${classColor(i).join(",")})` }} />
              Class {i + 1}
              {shownClasses && shownClasses.counts.length === classes.length ? `: ${shownClasses.counts[i]} pixels` : ""}
              <button
                type="button"
                aria-label={`Remove class ${i + 1}`}
                onClick={() => {
                  setClasses((prev) => prev.filter((_c, k) => k !== i));
                  setClassMap(null);
                }}
              >
                ×
              </button>
            </div>
          ))}
          <div style={styles.row}>
            <PathField label="Output folder" value={outDir} onCommit={setOutDir} provider={provider} directory placeholder="spex_stack" testId="imagestack-outdir" title="Created if missing; by default spex_stack beside the stack" />
          </div>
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
    border: `1px solid ${color.chosen}`,
  },
  label: { display: "flex", alignItems: "center", gap: 6, fontSize: font.size.sm },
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
  row: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: space.sm, fontSize: font.size.sm },
  panelTitle: { margin: 0, fontSize: font.size.md },
} satisfies Record<string, CSSProperties>;
