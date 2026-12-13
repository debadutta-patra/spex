// Phase 0 "Hello Plane" workspace: open a 2D spectrum and show its plane.
//
// Cold state (React): the path field, load status and spectrum metadata.
// Hot state (refs only, AGENTS.md invariant 5): the WebGL viewer, canvas size
// and the cursor readout. Pointer moves never re-render React.

import { type AxisCalibration, PlaneViewer, axisTicks, pointToPpm, viewportToPoint } from "@spex/canvas";
import type { SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import {
  type CSSProperties,
  type FormEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export interface PlaneWorkspaceProps {
  provider: SpectrumDataProvider;
  /** Opened on mount when given. */
  initialPath?: string;
}

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; meta: SpectrumMetadata }
  | { kind: "error"; message: string };

/** Margins (CSS px) around the plot for axis ticks and labels. */
const MARGIN = { left: 64, bottom: 44, top: 12, right: 16 };

export function PlaneWorkspace({ provider, initialPath }: PlaneWorkspaceProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<PlaneViewer | null>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const axesRef = useRef<[AxisCalibration, AxisCalibration] | null>(null);
  const planeSizeRef = useRef<[number, number]>([0, 0]);
  const requestRef = useRef(0);

  const [path, setPath] = useState(initialPath ?? "");
  const [status, setStatus] = useState<Status>(initialPath ? { kind: "loading" } : { kind: "idle" });

  // Create the viewer once per canvas and keep it sized to the element.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    let viewer: PlaneViewer;
    try {
      viewer = new PlaneViewer(canvas);
    } catch (e) {
      canvas.dataset.state = "error";
      canvas.dataset.error = e instanceof Error ? e.message : String(e);
      return;
    }
    viewerRef.current = viewer;
    viewer.resize();
    const observer = new ResizeObserver(() => viewer.resize());
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      viewer.dispose();
      viewerRef.current = null;
    };
  }, []);

  /** Opens and draws `target`. Resolves to the new status, or null when a
   * newer load superseded this one. */
  const load = useCallback(
    async (target: string): Promise<Status | null> => {
      const request = ++requestRef.current;
      const canvas = canvasRef.current;
      try {
        const meta = await provider.openSpectrum(target);
        const plane = await provider.fetchPlane(meta.id);
        if (request !== requestRef.current) {
          return null; // A newer load started meanwhile.
        }
        const viewer = viewerRef.current;
        if (!viewer || !canvas) {
          throw new Error("WebGL2 viewer is not available");
        }
        const [x, y] = meta.axes;
        if (!x || !y) {
          throw new Error(`${meta.path} is ${meta.dims}D; the plane view needs a 2D spectrum`);
        }
        viewer.setPlane(plane);
        viewer.render();
        const errors = viewer.takeErrors();
        axesRef.current = [x, y];
        planeSizeRef.current = [plane.width, plane.height];
        canvas.dataset.glErrors = String(errors.length);
        if (errors.length) {
          throw new Error(`WebGL reported errors: ${errors.join(", ")}`);
        }
        canvas.dataset.state = "ready";
        return { kind: "ready", meta };
      } catch (e) {
        if (request !== requestRef.current) {
          return null;
        }
        if (canvas) {
          canvas.dataset.state = "error";
        }
        return { kind: "error", message: e instanceof Error ? e.message : String(e) };
      }
    },
    [provider],
  );

  const apply = useCallback((next: Status | null) => {
    if (next) {
      setStatus(next);
    }
  }, []);

  useEffect(() => {
    if (initialPath) {
      void load(initialPath).then(apply);
    }
  }, [initialPath, load, apply]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setStatus({ kind: "loading" });
    void load(path).then(apply);
  };

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const axes = axesRef.current;
    const readout = readoutRef.current;
    if (!axes || !readout) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const [w, h] = planeSizeRef.current;
    const p = viewportToPoint(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height, w, h);
    const xPpm = pointToPpm(p.x, axes[0]);
    const yPpm = pointToPpm(p.y, axes[1]);
    readout.textContent = `${xPpm.toFixed(3)} ppm, ${yPpm.toFixed(2)} ppm`;
  };

  const onPointerLeave = () => {
    if (readoutRef.current) {
      readoutRef.current.textContent = "";
    }
  };

  const meta = status.kind === "ready" ? status.meta : null;

  return (
    <section style={styles.root}>
      <form onSubmit={onSubmit} style={styles.toolbar}>
        <label style={styles.label}>
          File
          <input
            aria-label="Spectrum path"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="path/to/spectrum.ft2"
            style={styles.input}
          />
        </label>
        <button type="submit" disabled={!path || status.kind === "loading"}>
          Open
        </button>
        <span role="status" style={styles.status}>
          {status.kind === "loading" && "Loading…"}
          {status.kind === "error" && status.message}
          {meta && `${meta.path}: ${meta.axes.map((a) => `${a.label} ${a.size}`).join(" × ")}`}
        </span>
        <span ref={readoutRef} style={styles.readout} data-testid="spex-cursor-readout" />
      </form>

      <div style={styles.plot}>
        <canvas
          ref={canvasRef}
          data-testid="spex-plane-canvas"
          data-state="idle"
          style={styles.canvas}
          onPointerMove={onPointerMove}
          onPointerLeave={onPointerLeave}
        />
        {meta?.axes[0] && meta.axes[1] && <AxisLabels x={meta.axes[0]} y={meta.axes[1]} />}
      </div>
    </section>
  );
}

function AxisLabels({ x, y }: { x: AxisCalibration & { label: string }; y: AxisCalibration & { label: string } }) {
  return (
    <>
      {axisTicks(x).map((t) => (
        <span
          key={`x${t.ppm}`}
          style={{ ...styles.tick, left: `calc(${MARGIN.left}px + (100% - ${MARGIN.left + MARGIN.right}px) * ${t.fraction})`, bottom: MARGIN.bottom - 18, transform: "translateX(-50%)" }}
        >
          {t.ppm}
        </span>
      ))}
      {axisTicks(y).map((t) => (
        <span
          key={`y${t.ppm}`}
          style={{ ...styles.tick, right: `calc(100% - ${MARGIN.left - 6}px)`, bottom: `calc(${MARGIN.bottom}px + (100% - ${MARGIN.top + MARGIN.bottom}px) * ${t.fraction})`, transform: "translateY(50%)" }}
        >
          {t.ppm}
        </span>
      ))}
      <span style={{ ...styles.axisTitle, bottom: 2, left: "50%", transform: "translateX(-50%)" }}>
        {x.label} (ppm)
      </span>
      <span style={{ ...styles.axisTitle, left: 2, top: "50%", transform: "rotate(-90deg) translateX(50%)", transformOrigin: "left top" }}>
        {y.label} (ppm)
      </span>
    </>
  );
}

const styles = {
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: 8 },
  toolbar: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  label: { display: "flex", alignItems: "center", gap: 6 },
  input: { width: "24rem", maxWidth: "60vw", fontFamily: "monospace" },
  status: { opacity: 0.8 },
  readout: { marginLeft: "auto", fontFamily: "monospace", minWidth: "16rem", textAlign: "right" },
  plot: { position: "relative", flex: 1, minHeight: 240 },
  canvas: {
    position: "absolute",
    left: MARGIN.left,
    right: MARGIN.right,
    top: MARGIN.top,
    bottom: MARGIN.bottom,
    width: `calc(100% - ${MARGIN.left + MARGIN.right}px)`,
    height: `calc(100% - ${MARGIN.top + MARGIN.bottom}px)`,
    cursor: "crosshair",
  },
  tick: { position: "absolute", fontSize: 12, fontFamily: "monospace", whiteSpace: "nowrap" },
  axisTitle: { position: "absolute", fontSize: 13 },
} satisfies Record<string, CSSProperties>;
