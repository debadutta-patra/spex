// NmrDrawWorkspace: the nmrDraw shell (toolbar, plane view, side panel,
// status bar) on the @spex/canvas engine.
//
// Cold state (Zustand): open spectra, plane selection, display settings,
// keymap mode, recent files. Hot state (PlaneController, refs): camera,
// rubber band, crosshair, cursor readout. Key presses resolve through the
// KeymapEngine in a native listener and call the controller directly.

import type { PlaneDrawMode } from "@spex/canvas";
import type { SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { KeyAction, KeymapMode } from "../../keymap/bindings";
import { isEditableTarget, KeymapEngine } from "../../keymap/engine";
import { SpexStoreProvider, useOptionalSpexStoreApi, useSpexStore, useSpexStoreApi } from "../../state/react";
import type { SpexStore } from "../../state/store";
import { ContourPanel } from "./ContourPanel";
import { PLOT_MARGINS, PlaneController } from "./plane-controller";

export interface NmrDrawWorkspaceProps {
  provider: SpectrumDataProvider;
  /** Opened on mount when given. */
  initialPath?: string;
  /** Share a store with the host; one is created per workspace otherwise. */
  store?: SpexStore;
  /** Dev/test only: exposes `window.spexNmrDraw` (pixels, view, store). */
  debugHandle?: boolean;
}

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; meta: SpectrumMetadata }
  | { kind: "error"; message: string };

export function NmrDrawWorkspace(props: NmrDrawWorkspaceProps) {
  const outer = useOptionalSpexStoreApi();
  if (props.store || !outer) {
    return (
      <SpexStoreProvider {...(props.store ? { store: props.store } : {})}>
        <Shell {...props} />
      </SpexStoreProvider>
    );
  }
  return <Shell {...props} />;
}

/** What `debugHandle` exposes on window, for the Playwright specs. */
export interface NmrDrawDebugHandle {
  store: SpexStore;
  pixels(): string;
  view(): { x0: number; x1: number; y0: number; y1: number };
  historyDepth(): number;
  mouseMode(): string;
}

declare global {
  interface Window {
    spexNmrDraw?: NmrDrawDebugHandle;
  }
}

function Shell({ provider, initialPath, debugHandle }: NmrDrawWorkspaceProps) {
  const store = useSpexStoreApi();
  const rootRef = useRef<HTMLElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const hintRef = useRef<HTMLSpanElement>(null);
  const messageRef = useRef<HTMLSpanElement>(null);
  const pathRef = useRef<HTMLInputElement>(null);
  const controllerRef = useRef<PlaneController | null>(null);
  const requestRef = useRef(0);
  const keymap = useMemo(() => new KeymapEngine(store.getState().keymapMode), [store]);

  const [path, setPath] = useState(initialPath ?? "");
  const [status, setStatus] = useState<Status>(initialPath ? { kind: "loading" } : { kind: "idle" });

  const drawMode = useSpexStore((s) => s.drawMode);
  const keymapMode = useSpexStore((s) => s.keymapMode);
  const aspectLock = useSpexStore((s) => s.aspectLock);
  const recentFiles = useSpexStore((s) => s.recentFiles);
  const actions = useSpexStore((s) => s.actions);

  const getController = useCallback(() => controllerRef.current, []);

  const flash = useCallback((text: string) => {
    if (messageRef.current) {
      messageRef.current.textContent = text;
    }
  }, []);

  // The engine: created once per mounted canvas.
  useEffect(() => {
    const container = viewerRef.current;
    const glCanvas = glRef.current;
    const hudCanvas = hudRef.current;
    if (!container || !glCanvas || !hudCanvas) {
      return;
    }
    let controller: PlaneController;
    try {
      controller = new PlaneController({
        container,
        glCanvas,
        hudCanvas,
        store,
        readout: readoutRef.current,
        modeHint: hintRef.current,
      });
    } catch (e) {
      glCanvas.dataset.state = "error";
      glCanvas.dataset.error = e instanceof Error ? e.message : String(e);
      return;
    }
    controllerRef.current = controller;
    if (debugHandle) {
      window.spexNmrDraw = {
        store,
        pixels: () => controller.pixels(),
        view: () => controller.camera.view,
        historyDepth: () => controller.camera.historyDepth,
        mouseMode: () => controller.mouseMode,
      };
    }
    return () => {
      controller.dispose();
      controllerRef.current = null;
      if (debugHandle) {
        delete window.spexNmrDraw;
      }
    };
  }, [store, debugHandle]);

  // Keep the keymap engine's mode in step with the store.
  useEffect(() => keymap.setMode(keymapMode), [keymap, keymapMode]);

  /** Opens and draws `target`. Resolves to the new status, or null when superseded. */
  const load = useCallback(
    async (target: string, { keepView = false }: { keepView?: boolean } = {}): Promise<Status | null> => {
      const request = ++requestRef.current;
      const canvas = glRef.current;
      try {
        const meta = await provider.openSpectrum(target);
        const plane = await provider.fetchPlane(meta.id);
        if (request !== requestRef.current) {
          return null;
        }
        const controller = controllerRef.current;
        if (!controller || !canvas) {
          throw new Error("WebGL2 viewer is not available");
        }
        const sameSpectrum = store.getState().activeId === meta.id;
        store.getState().actions.openSpectrum(meta);
        controller.setPlane(meta, plane, { resetView: !(keepView && sameSpectrum) });
        const errors = controller.renderNow();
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
    [provider, store],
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

  const open = useCallback(
    (target: string) => {
      if (!target) {
        return;
      }
      setStatus({ kind: "loading" });
      void load(target).then(apply);
    },
    [load, apply],
  );

  const reload = useCallback(() => {
    const meta = store.getState().activeId ? store.getState().spectra[store.getState().activeId!] : undefined;
    if (meta) {
      void load(meta.path, { keepView: true }).then(apply);
    }
  }, [load, apply, store]);

  // Keyboard: one native listener on the workspace root.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    const handlers: Partial<Record<KeyAction, () => void>> = {
      drawContours: () => store.getState().actions.setDrawMode("contour"),
      drawPixmap: () => store.getState().actions.setDrawMode("pixmap"),
      drawBoth: () => store.getState().actions.setDrawMode("both"),
      fullView: () => controllerRef.current?.fullView(),
      zoomBack: () => controllerRef.current?.back(),
      contourUp: () => controllerRef.current?.stepContour(1),
      contourDown: () => controllerRef.current?.stepContour(-1),
      estimateNoise: () => controllerRef.current?.estimateNoise(),
      updateDisplay: () => controllerRef.current?.requestRender(),
      toggleAspectLock: () => store.getState().actions.setAspectLock(!store.getState().aspectLock),
      panLeft: () => controllerRef.current?.panByFraction(-0.1, 0),
      panRight: () => controllerRef.current?.panByFraction(0.1, 0),
      panUp: () => controllerRef.current?.panByFraction(0, 0.1),
      panDown: () => controllerRef.current?.panByFraction(0, -0.1),
      mouseZoom2D: () => controllerRef.current?.setMouseMode("zoom"),
      mouseLocation2D: () => controllerRef.current?.setMouseMode("location"),
      mouseExit: () => controllerRef.current?.setMouseMode("none"),
      cancel: () => controllerRef.current?.cancelDrag(),
      read: reload,
      selectFile: () => pathRef.current?.focus(),
      colors2D: () => rootRef.current?.querySelector<HTMLElement>('[name="positive.hueStart"]')?.focus(),
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) {
        return;
      }
      const binding = keymap.resolveBinding(event);
      if (!binding) {
        return;
      }
      event.preventDefault();
      const handler = handlers[binding.action];
      if (handler) {
        flash("");
        handler();
      } else {
        flash(`${binding.label}: not available yet`);
      }
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [keymap, store, reload, flash]);

  // nmrDraw takes keys while the pointer is over the graphics area.
  const focusViewer = () => {
    if (!isEditableTarget(document.activeElement)) {
      viewerRef.current?.focus({ preventScroll: true });
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    open(path);
  };

  const meta = status.kind === "ready" ? status.meta : null;

  return (
    <section ref={rootRef} style={styles.root} data-testid="spex-nmrdraw" data-keymap={keymapMode} data-draw-mode={drawMode}>
      <form onSubmit={onSubmit} style={styles.toolbar} aria-label="Toolbar">
        <label style={styles.label}>
          File
          <input
            ref={pathRef}
            aria-label="Spectrum path"
            value={path}
            list="spex-recent-files"
            onChange={(e) => setPath(e.target.value)}
            placeholder="path/to/spectrum.ft2"
            style={styles.input}
          />
          <datalist id="spex-recent-files">
            {recentFiles.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </label>
        <button type="submit" disabled={!path || status.kind === "loading"}>
          Open
        </button>
        <span style={styles.sep} />
        <label style={styles.label}>
          Draw
          <select
            aria-label="Draw mode"
            value={drawMode}
            onChange={(e) => actions.setDrawMode(e.target.value as PlaneDrawMode)}
          >
            <option value="contour">Contours</option>
            <option value="pixmap">PixMap</option>
            <option value="both">Both</option>
          </select>
        </label>
        <button type="button" onClick={() => controllerRef.current?.fullView()} title="2D Full (f)">
          Full
        </button>
        <button type="button" onClick={() => controllerRef.current?.back()} title="Previous view (Backspace)">
          Back
        </button>
        <label style={styles.label} title="Same ppm per pixel on both axes">
          <input type="checkbox" checked={aspectLock} onChange={(e) => actions.setAspectLock(e.target.checked)} />
          Aspect
        </label>
        <span style={styles.sep} />
        <label style={styles.label}>
          Keys
          <select
            aria-label="Keymap mode"
            value={keymapMode}
            onChange={(e) => actions.setKeymapMode(e.target.value as KeymapMode)}
          >
            <option value="classic">Classic nmrDraw</option>
            <option value="modern">Modern</option>
          </select>
        </label>
      </form>

      <div style={styles.body}>
        <div
          ref={viewerRef}
          style={styles.viewer}
          tabIndex={0}
          aria-label="Spectrum view"
          data-testid="spex-viewer"
          onPointerEnter={focusViewer}
          onPointerDown={focusViewer}
        >
          <canvas ref={glRef} data-testid="spex-plane-canvas" data-state="idle" style={styles.gl} />
          <canvas ref={hudRef} data-testid="spex-hud-canvas" style={styles.hud} />
        </div>
        <ContourPanel store={store} controller={getController} />
      </div>

      <footer style={styles.statusBar}>
        <span role="status" style={styles.status}>
          {status.kind === "loading" && "Loading…"}
          {status.kind === "error" && status.message}
          {meta && `${meta.path}: ${meta.axes.map((a) => `${a.label} ${a.size}`).join(" × ")}`}
        </span>
        <span ref={messageRef} style={styles.message} data-testid="spex-message" />
        <span ref={hintRef} style={styles.hint} data-testid="spex-mouse-mode" />
        <span ref={readoutRef} style={styles.readout} data-testid="spex-cursor-readout" />
      </footer>
    </section>
  );
}

const styles = {
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: 6 },
  toolbar: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  label: { display: "flex", alignItems: "center", gap: 6 },
  input: { width: "20rem", maxWidth: "50vw", fontFamily: "monospace" },
  sep: { width: 1, alignSelf: "stretch", background: "#2d333b" },
  body: { display: "flex", flex: 1, minHeight: 0, gap: 8 },
  viewer: { position: "relative", flex: 1, minWidth: 0, minHeight: 240, outline: "none", cursor: "crosshair" },
  gl: {
    position: "absolute",
    left: PLOT_MARGINS.left,
    top: PLOT_MARGINS.top,
    width: `calc(100% - ${PLOT_MARGINS.left + PLOT_MARGINS.right}px)`,
    height: `calc(100% - ${PLOT_MARGINS.top + PLOT_MARGINS.bottom}px)`,
  },
  hud: { position: "absolute", inset: 0, width: "100%", height: "100%" },
  statusBar: { display: "flex", alignItems: "center", gap: 12, fontSize: 13, minHeight: 20 },
  status: { opacity: 0.85 },
  message: { color: "#d29922" },
  hint: { marginLeft: "auto", opacity: 0.7 },
  readout: { fontFamily: "monospace", minWidth: "16rem", textAlign: "right" },
} satisfies Record<string, CSSProperties>;
