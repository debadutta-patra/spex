// NmrDrawWorkspace: the nmrDraw shell (toolbar, plane view, side panel,
// drawers, status bar) on the @spex/canvas engine.
//
// Cold state (Zustand): open spectra, plane selection, display settings,
// keymap mode, recent files, settled phasing and the `.com` path. Hot state
// (PlaneController, SliceOverlay, refs): camera, rubber band, crosshair,
// cursor readout, Z/A scrubbing, slices, live phasing. Key presses resolve
// through the KeymapEngine in a native listener and call the controller
// directly.

import type { PlaneDrawMode } from "@spex/canvas";
import { type Dsp, loadDsp } from "@spex/dsp-wasm";
import type { SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { KeyAction, KeymapMode } from "../../keymap/bindings";
import { isEditableTarget, KeymapEngine } from "../../keymap/engine";
import type { PhaseAxis } from "../../state/nmrdraw";
import { SpexStoreProvider, useOptionalSpexStoreApi, useSpexStore, useSpexStoreApi } from "../../state/react";
import { activeSpectrum, DEFAULT_PLANE, type PlaneSelection, type SpexStore } from "../../state/store";
import { dirname, joinPath } from "./com-script";
import { ContourPanel } from "./ContourPanel";
import { JobLog } from "./job-log";
import { MacroEditor } from "./MacroEditor";
import { PhasingDrawer } from "./PhasingDrawer";
import { type MouseMode, PLOT_MARGINS, PlaneController } from "./plane-controller";
import { clampSelection, PlaneStepper } from "./plane-stepper";
import { errorText, LatestQueue, type NmrDrawTools, Slot } from "./tools";
import { TrialPanel } from "./TrialPanel";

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

/** The script phasing and the macro editor use unless one was chosen: `nmrproc.com` beside the data. */
export const DEFAULT_COM_SCRIPT = "nmrproc.com";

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
  /** Pool keys of the resident planes, least recently used first. */
  residentPlanes(): string[];
  /** Ids of the traces drawn over the plane. */
  traces(): string[];
  /** Samples of a trace (e.g. "slice-x"), or null. */
  traceData(id: string): number[] | null;
  /** The macro editor's text, or null when it is closed. */
  comText(): string | null;
}

declare global {
  interface Window {
    spexNmrDraw?: NmrDrawDebugHandle;
  }
}

type Drawer = "phase" | "trial" | "macro";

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
  const zSliderRef = useRef<HTMLInputElement>(null);
  const zLabelRef = useRef<HTMLSpanElement>(null);
  const aSliderRef = useRef<HTMLInputElement>(null);
  const aLabelRef = useRef<HTMLSpanElement>(null);
  const controllerRef = useRef<PlaneController | null>(null);
  const stepperRef = useRef<PlaneStepper | null>(null);
  const requestRef = useRef(0);
  const planeRequestRef = useRef(0);
  /** The spectrum and selection on screen. */
  const shownRef = useRef<{ id: string; sel: PlaneSelection } | null>(null);
  /** Where the last slices were taken (plane points). */
  const slicePointRef = useRef<{ x: number; y: number } | null>(null);
  const dspRef = useRef<Promise<Dsp | null> | null>(null);
  const keymap = useMemo(() => new KeymapEngine(store.getState().keymapMode), [store]);
  const jobLog = useMemo(() => new JobLog(), []);

  const [path, setPath] = useState(initialPath ?? "");
  const [status, setStatus] = useState<Status>(initialPath ? { kind: "loading" } : { kind: "idle" });
  const [drawers, setDrawers] = useState<Record<Drawer, boolean>>({ phase: false, trial: false, macro: false });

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

  const toggleDrawer = useCallback((d: Drawer, open?: boolean) => {
    setDrawers((prev) => ({ ...prev, [d]: open ?? !prev[d] }));
  }, []);

  // ---- slices ----

  const sliceQueue = useMemo(() => new LatestQueue(), []);

  /** Fetches slices through `point` (plane points) along `axes` and draws them. */
  const fetchSlicesNow = useCallback(
    async (point: { x: number; y: number }, axes: PhaseAxis[]) => {
      const s = store.getState();
      const meta = activeSpectrum(s);
      const controller = controllerRef.current;
      if (!meta || !controller) {
        return;
      }
      const sel = s.plane;
      for (const axis of axes) {
        const physical = axis === 0 ? sel.xAxis : sel.yAxis;
        const coords = [0, 0, sel.z, sel.a];
        coords[sel.xAxis] = point.x;
        coords[sel.yAxis] = point.y;
        try {
          const frame = await provider.fetchSlice1D(meta.id, { axis: physical, coords, complex: true });
          const cal = meta.axes[physical];
          if (cal && store.getState().activeId === meta.id) {
            controller.slices.setSlice(axis, axis === 0 ? point.y : point.x, frame, cal);
          }
        } catch (e) {
          flash(`Slice: ${errorText(e)}`);
        }
      }
    },
    [provider, store, flash],
  );

  /** Slice fetches run one at a time; during a drag only the latest waits. */
  const fetchSlices = useCallback(
    (point: { x: number; y: number }, axes: PhaseAxis[]) => sliceQueue.run(() => fetchSlicesNow(point, axes)),
    [sliceQueue, fetchSlicesNow],
  );

  const pickSlices = useCallback(
    (point: { x: number; y: number }, axes: PhaseAxis[]) => {
      const prev = slicePointRef.current;
      // Keep the other slice's position when only one axis is picked.
      slicePointRef.current = {
        x: axes.includes(1) || !prev ? point.x : prev.x,
        y: axes.includes(0) || !prev ? point.y : prev.y,
      };
      void fetchSlices(point, axes);
    },
    [fetchSlices],
  );

  /** Refetches the shown slices (another plane, or new data). */
  const refreshSlices = useCallback(() => {
    const c = controllerRef.current;
    const point = slicePointRef.current;
    if (!c || !point) {
      return Promise.resolve();
    }
    const axes = ([0, 1] as const).filter((a) => c.slices.getSlice(a));
    return axes.length ? fetchSlices(point, [...axes]) : Promise.resolve();
  }, [fetchSlices]);

  const ensureSlice = useCallback(
    async (axis: PhaseAxis) => {
      const c = controllerRef.current;
      if (!c || !c.hasPlane || c.slices.getSlice(axis)) {
        return;
      }
      const center = c.viewCenter();
      const prev = slicePointRef.current;
      const point = { x: prev?.x ?? center.x, y: prev?.y ?? center.y };
      slicePointRef.current = point;
      await fetchSlices(point, [axis]);
    },
    [fetchSlices],
  );

  // ---- tools shared with the drawers ----

  const tools = useMemo<NmrDrawTools>(
    () => ({
      provider,
      store,
      controller: () => controllerRef.current,
      ensureSlice,
      loadDsp: () => {
        dspRef.current ??= loadDsp().catch((e: unknown) => {
          flash(`Phasing needs @spex/dsp-wasm: ${errorText(e)}`);
          dspRef.current = null;
          return null;
        });
        return dspRef.current;
      },
      runJob: async (title, req) => {
        jobLog.start(title);
        try {
          const handle = await provider.runJob(req, (ev) => jobLog.event(title, ev));
          return await handle.done;
        } catch (e) {
          jobLog.error(title, errorText(e));
          return null;
        }
      },
      log: jobLog,
      editor: new Slot(),
      pivotListener: new Slot(),
      flash,
    }),
    [provider, store, ensureSlice, jobLog, flash],
  );

  // ---- the engine: created once per mounted canvas ----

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
        onSlicePick: (point, axes) => pickSlices(point, axes),
        onPivotDrag: (ppm, settled) => tools.pivotListener.get()?.(ppm, settled),
      });
    } catch (e) {
      glCanvas.dataset.state = "error";
      glCanvas.dataset.error = errorText(e);
      return;
    }
    controllerRef.current = controller;
    const stepper = new PlaneStepper(provider, controller.manager.textures);
    stepperRef.current = stepper;
    if (debugHandle) {
      window.spexNmrDraw = {
        store,
        pixels: () => controller.pixels(),
        view: () => controller.camera.view,
        historyDepth: () => controller.camera.historyDepth,
        mouseMode: () => controller.mouseMode,
        residentPlanes: () => stepper.residentKeys(),
        traces: () => controller.traces.ids,
        traceData: (id) => {
          const data = controller.traces.getTrace(id)?.data;
          return data ? Array.from(data) : null;
        },
        comText: () => tools.editor.get()?.text() ?? null,
      };
    }
    return () => {
      stepper.clear();
      stepperRef.current = null;
      shownRef.current = null;
      controller.dispose();
      controllerRef.current = null;
      if (debugHandle) {
        delete window.spexNmrDraw;
      }
    };
  }, [store, provider, debugHandle, tools, pickSlices]);

  // Keep the keymap engine's mode in step with the store.
  useEffect(() => keymap.setMode(keymapMode), [keymap, keymapMode]);

  /** Writes the Z/A controls from a selection (DOM only). */
  const showPlaneControls = useCallback((meta: SpectrumMetadata | null, sel: PlaneSelection) => {
    const pairs: [HTMLInputElement | null, HTMLSpanElement | null, number, number][] = [
      [zSliderRef.current, zLabelRef.current, 2, sel.z],
      [aSliderRef.current, aLabelRef.current, 3, sel.a],
    ];
    for (const [slider, label, axis, index] of pairs) {
      const size = meta?.axes[axis]?.size ?? 1;
      if (slider) {
        slider.max = String(Math.max(0, size - 1));
        slider.value = String(index);
        slider.disabled = size <= 1;
      }
      if (label) {
        label.textContent = size > 1 ? `${index + 1}/${size}` : "–";
      }
    }
  }, []);

  /** Shows `sel` of the active spectrum (cached texture, or fetched), keeping the view. */
  const showSelection = useCallback(
    async (sel: PlaneSelection): Promise<void> => {
      const meta = activeSpectrum(store.getState());
      const controller = controllerRef.current;
      const stepper = stepperRef.current;
      if (!meta || !controller || !stepper) {
        return;
      }
      const request = ++planeRequestRef.current;
      try {
        const entry = await stepper.get(meta, sel);
        if (request !== planeRequestRef.current || store.getState().activeId !== meta.id) {
          return;
        }
        controller.showPlane(meta, entry.frame, entry.texture, { resetView: false });
        shownRef.current = { id: meta.id, sel: { ...sel } };
        if (glRef.current) {
          glRef.current.dataset.plane = `${sel.z},${sel.a}`;
        }
        void refreshSlices();
        void stepper.prefetch(meta, sel);
      } catch (e) {
        if (request === planeRequestRef.current) {
          flash(`Plane: ${errorText(e)}`);
        }
      }
    },
    [store, refreshSlices, flash],
  );

  /** Opens and draws `target`. Resolves to the new status, or null when superseded. */
  const load = useCallback(
    async (target: string, { keepView = false }: { keepView?: boolean } = {}): Promise<Status | null> => {
      const request = ++requestRef.current;
      const canvas = glRef.current;
      try {
        const meta = await provider.openSpectrum(target);
        const controller = controllerRef.current;
        const stepper = stepperRef.current;
        if (!controller || !stepper || !canvas) {
          throw new Error("WebGL2 viewer is not available");
        }
        const state = store.getState();
        const sameSpectrum = state.activeId === meta.id;
        // A new spectrum starts at its first plane (the store resets it on open).
        const sel = clampSelection(meta, sameSpectrum ? state.plane : DEFAULT_PLANE);
        const entry = await stepper.get(meta, sel);
        if (request !== requestRef.current) {
          return null;
        }
        planeRequestRef.current++;
        store.getState().actions.openSpectrum(meta);
        if (!store.getState().nmrdraw.comPath) {
          store.getState().actions.setComPath(joinPath(dirname(meta.path), DEFAULT_COM_SCRIPT));
        }
        if (!sameSpectrum) {
          controller.slices.clearSlices();
          controller.slices.clearTrial();
          slicePointRef.current = null;
        }
        controller.showPlane(meta, entry.frame, entry.texture, { resetView: !(keepView && sameSpectrum) });
        shownRef.current = { id: meta.id, sel };
        stepper.dropStale();
        showPlaneControls(meta, sel);
        const errors = controller.renderNow();
        canvas.dataset.glErrors = String(errors.length);
        if (errors.length) {
          throw new Error(`WebGL reported errors: ${errors.join(", ")}`);
        }
        canvas.dataset.state = "ready";
        canvas.dataset.plane = `${sel.z},${sel.a}`;
        canvas.dataset.loads = String(Number(canvas.dataset.loads ?? 0) + 1);
        void refreshSlices();
        void stepper.prefetch(meta, sel);
        return { kind: "ready", meta };
      } catch (e) {
        if (request !== requestRef.current) {
          return null;
        }
        if (canvas) {
          canvas.dataset.state = "error";
        }
        return { kind: "error", message: errorText(e) };
      }
    },
    [provider, store, showPlaneControls, refreshSlices],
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
    const meta = activeSpectrum(store.getState());
    if (meta) {
      void load(meta.path, { keepView: true }).then(apply);
    }
  }, [load, apply, store]);

  // Plane selection changes from keys or other store writers: show them.
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.plane === prev.plane) {
          return;
        }
        const shown = shownRef.current;
        if (!shown || shown.id !== s.activeId || prev.activeId !== s.activeId) {
          return;
        }
        showPlaneControls(activeSpectrum(s), s.plane);
        const same = shown.sel;
        if (same.z !== s.plane.z || same.a !== s.plane.a || same.xAxis !== s.plane.xAxis || same.yAxis !== s.plane.yAxis) {
          void showSelection(s.plane);
        }
      }),
    [store, showSelection, showPlaneControls],
  );

  // Z/A sliders: scrubbing is hot (shows planes, no store writes); release commits.
  useEffect(() => {
    const sliders: [HTMLInputElement | null, "z" | "a"][] = [
      [zSliderRef.current, "z"],
      [aSliderRef.current, "a"],
    ];
    const cleanups: (() => void)[] = [];
    for (const [slider, field] of sliders) {
      if (!slider) {
        continue;
      }
      const label = field === "z" ? zLabelRef.current : aLabelRef.current;
      const selection = (): PlaneSelection => ({ ...store.getState().plane, [field]: Number(slider.value) });
      const onInput = () => {
        const meta = activeSpectrum(store.getState());
        const size = meta?.axes[field === "z" ? 2 : 3]?.size ?? 1;
        if (label) {
          label.textContent = `${Number(slider.value) + 1}/${size}`;
        }
        void showSelection(selection());
      };
      const onChange = () => store.getState().actions.selectPlane({ [field]: Number(slider.value) });
      slider.addEventListener("input", onInput);
      slider.addEventListener("change", onChange);
      cleanups.push(() => {
        slider.removeEventListener("input", onInput);
        slider.removeEventListener("change", onChange);
      });
    }
    return () => cleanups.forEach((c) => c());
  }, [store, showSelection]);

  /** Steps the plane by whole points along Z and A (one store write). */
  const stepPlane = useCallback(
    (dz: number, da: number) => {
      const s = store.getState();
      const meta = activeSpectrum(s);
      const axis = dz ? 2 : 3;
      if (!meta || (meta.axes[axis]?.size ?? 1) <= 1) {
        flash(`${meta?.path ?? "This spectrum"} has no ${dz ? "Z" : "A"} planes`);
        return;
      }
      const next = clampSelection(meta, { ...s.plane, z: s.plane.z + dz, a: s.plane.a + da });
      flash("");
      s.actions.selectPlane({ z: next.z, a: next.a });
    },
    [store, flash],
  );

  // A replaced file (job output, external nmrPipe run) reloads the view and keeps the camera.
  useEffect(
    () =>
      provider.subscribeFileChanges((ev) => {
        const id = store.getState().activeId;
        if (id && ev.spectrumIds.includes(id)) {
          stepperRef.current?.invalidate(id);
          reload();
        }
      }),
    [provider, store, reload],
  );

  // Keyboard: one native listener on the workspace root.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    const mouse = (mode: MouseMode) => () => controllerRef.current?.setMouseMode(mode);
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
      mouseZoom2D: mouse("zoom"),
      mouseLocation2D: mouse("location"),
      mouseExit: mouse("none"),
      slice1DHorizontal: mouse("sliceH"),
      slice1DVertical: mouse("sliceV"),
      slice1DBoth: mouse("sliceBoth"),
      delete1D: () => {
        controllerRef.current?.slices.clearSlices();
        controllerRef.current?.slices.clearTrial();
        slicePointRef.current = null;
      },
      planeNextZ: () => stepPlane(1, 0),
      planePrevZ: () => stepPlane(-1, 0),
      planeNextA: () => stepPlane(0, 1),
      planePrevA: () => stepPlane(0, -1),
      phaseSettings: () => toggleDrawer("phase"),
      autoProcess1D: () => toggleDrawer("trial"),
      macroEdit: () => toggleDrawer("macro"),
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
  }, [keymap, store, reload, flash, stepPlane, toggleDrawer]);

  // nmrDraw takes keys while the pointer is over the graphics area.
  const focusViewer = () => {
    if (!isEditableTarget(document.activeElement) && !document.activeElement?.closest(".cm-editor")) {
      viewerRef.current?.focus({ preventScroll: true });
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    open(path);
  };

  const meta = status.kind === "ready" ? status.meta : null;
  const hasZ = (meta?.axes[2]?.size ?? 1) > 1;
  const hasA = (meta?.axes[3]?.size ?? 1) > 1;
  const anyDrawer = drawers.phase || drawers.trial || drawers.macro;
  const attachLog = useCallback(
    (pre: HTMLPreElement | null) => jobLog.attach(pre, pre?.parentElement?.querySelector("[data-job-status]") ?? null),
    [jobLog],
  );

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
        <div style={styles.side}>
          <section style={styles.tools} aria-label="Planes and tools">
            <label style={{ ...styles.label, ...(hasZ ? {} : styles.hidden) }} title="Z plane (PageUp / PageDown)">
              Z
              <input ref={zSliderRef} type="range" aria-label="Z plane" min={0} max={0} step={1} defaultValue={0} style={styles.planeSlider} />
              <span ref={zLabelRef} data-testid="spex-z-plane" style={styles.planeLabel} />
            </label>
            <label style={{ ...styles.label, ...(hasA ? {} : styles.hidden) }} title="A plane (Shift+PageUp / Shift+PageDown)">
              A
              <input ref={aSliderRef} type="range" aria-label="A plane" min={0} max={0} step={1} defaultValue={0} style={styles.planeSlider} />
              <span ref={aLabelRef} data-testid="spex-a-plane" style={styles.planeLabel} />
            </label>
            <div style={styles.toggles}>
              <button type="button" aria-pressed={drawers.phase} onClick={() => toggleDrawer("phase")} title="Phase Settings ($)">
                Phase
              </button>
              <button type="button" aria-pressed={drawers.trial} onClick={() => toggleDrawer("trial")} title="Auto-Process 1D (p)">
                Proc
              </button>
              <button type="button" aria-pressed={drawers.macro} onClick={() => toggleDrawer("macro")} title="Macro Edit (m)">
                Macro
              </button>
            </div>
          </section>
          <ContourPanel store={store} controller={getController} />
        </div>
      </div>

      {anyDrawer && (
        <div style={styles.drawers}>
          {drawers.phase && <PhasingDrawer tools={tools} onClose={() => toggleDrawer("phase", false)} />}
          {drawers.trial && <TrialPanel tools={tools} onClose={() => toggleDrawer("trial", false)} />}
          {drawers.macro && <MacroEditor tools={tools} onClose={() => toggleDrawer("macro", false)} />}
          <section style={styles.log} aria-label="Job log">
            <span data-job-status="" data-testid="spex-job-status" style={styles.jobStatus}>
              No job yet
            </span>
            <pre ref={attachLog} data-testid="spex-job-log" style={styles.logText} />
          </section>
        </div>
      )}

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
  hidden: { display: "none" },
  input: { width: "20rem", maxWidth: "50vw", fontFamily: "monospace" },
  planeSlider: { flex: 1, minWidth: 0 },
  side: { display: "flex", flexDirection: "column", gap: 8, width: 220, flexShrink: 0, minHeight: 0, overflowY: "auto" },
  tools: { display: "flex", flexDirection: "column", gap: 6, fontSize: 12 },
  toggles: { display: "flex", gap: 6 },
  planeLabel: { fontFamily: "monospace", minWidth: "3.5rem" },
  sep: { width: 1, alignSelf: "stretch", background: "#2d333b" },
  // The plot keeps at least 320px: open drawers make the page scroll rather than overlap it.
  body: { display: "flex", flex: "1 0 320px", minHeight: 320, gap: 8 },
  viewer: { position: "relative", flex: 1, minWidth: 0, minHeight: 240, outline: "none", cursor: "crosshair" },
  gl: {
    position: "absolute",
    left: PLOT_MARGINS.left,
    top: PLOT_MARGINS.top,
    width: `calc(100% - ${PLOT_MARGINS.left + PLOT_MARGINS.right}px)`,
    height: `calc(100% - ${PLOT_MARGINS.top + PLOT_MARGINS.bottom}px)`,
  },
  hud: { position: "absolute", inset: 0, width: "100%", height: "100%" },
  drawers: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "stretch", flexShrink: 0 },
  log: { display: "flex", flexDirection: "column", gap: 4, flex: "1 1 16rem", minWidth: 0, fontSize: 12 },
  jobStatus: { opacity: 0.85 },
  logText: {
    margin: 0,
    height: "8rem",
    overflow: "auto",
    background: "#0d1117",
    border: "1px solid #2d333b",
    borderRadius: 4,
    padding: 4,
    fontSize: 11,
  },
  statusBar: { display: "flex", alignItems: "center", gap: 12, fontSize: 13, minHeight: 20 },
  status: { opacity: 0.85 },
  message: { color: "#d29922" },
  hint: { marginLeft: "auto", opacity: 0.7 },
  readout: { fontFamily: "monospace", minWidth: "16rem", textAlign: "right" },
} satisfies Record<string, CSSProperties>;
