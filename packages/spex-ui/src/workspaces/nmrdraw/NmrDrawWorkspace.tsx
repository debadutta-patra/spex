// NmrDrawWorkspace: the nmrDraw window on the @spex/canvas engine, laid out
// in the shell regions of `../../shell`: menu bar, command row, phasing row,
// processing panel (left), plot, dock (script, 1D trial, job log) and status
// bar. This file owns the engine and the commands; the regions only render.
//
// Mount points for later tickets: the command row's contents (P1-14), the
// phasing row (P1-15), the left panel's `children` (P1-17) and the dock's
// panels (P1-18).
//
// Cold state (Zustand): open spectra, plane selection, display settings,
// keymap mode, recent files, settled phasing and the `.com` path. Hot state
// (PlaneController, SliceOverlay, refs): camera, rubber band, crosshair,
// cursor readout, Z/A scrubbing, slices, live phasing. Key presses resolve
// through the KeymapEngine in a native listener and call the controller
// directly.

import { type Dsp, loadDsp } from "@spex/dsp-wasm";
import type { JobHandle, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isEditableTarget, KeymapEngine } from "../../keymap/engine";
import { CommandRow } from "../../shell/CommandRow";
import { Dock } from "../../shell/Dock";
import { LeftPanel } from "../../shell/LeftPanel";
import { MenuBar } from "../../shell/MenuBar";
import type { MenuCommand } from "../../shell/menu-table";
import { OpenDialog } from "../../shell/OpenDialog";
import { StatusBar } from "../../shell/StatusBar";
import { color, font, SHELL_CSS, space } from "../../shell/tokens";
import type { DockTab } from "../../state/layout";
import type { PhaseAxis } from "../../state/nmrdraw";
import { SpexStoreProvider, useOptionalSpexStoreApi, useSpexStore, useSpexStoreApi } from "../../state/react";
import { activeSpectrum, DEFAULT_PLANE, type PlaneSelection, type SpexStore } from "../../state/store";
import { dirname, joinPath } from "./com-script";
import { ContourPanel } from "./ContourPanel";
import { JobLog } from "./job-log";
import { MacroEditor } from "./MacroEditor";
import { PhasingRow } from "./PhasingRow";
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
  /** File ▸ Convert spectrometer data…: the host shows its conversion view. Hidden without it. */
  onConvert?: () => void;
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

/** Dock panels mounted on demand (the job log always is). */
type DockTool = Exclude<DockTab, "log">;

function Shell({ provider, initialPath, debugHandle, onConvert }: NmrDrawWorkspaceProps) {
  const store = useSpexStoreApi();
  const rootRef = useRef<HTMLElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const hintRef = useRef<HTMLSpanElement>(null);
  const messageRef = useRef<HTMLSpanElement>(null);
  const jobStatusRef = useRef<HTMLSpanElement>(null);
  const logRef = useRef<HTMLPreElement>(null);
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
  /** The running job, for Proc ▸ Cancel job. */
  const jobRef = useRef<JobHandle | null>(null);
  const keymap = useMemo(() => new KeymapEngine(store.getState().keymapMode), [store]);
  const jobLog = useMemo(() => new JobLog(), []);

  const [status, setStatus] = useState<Status>(initialPath ? { kind: "loading" } : { kind: "idle" });
  /** The phasing row ($): mounted on first open, kept while collapsed. */
  const [phaseOpen, setPhaseOpen] = useState(false);
  const [mounted, setMounted] = useState<Record<DockTool, boolean>>({ script: false, trial: false });
  const [openDialog, setOpenDialog] = useState(false);
  const [colorsOpen, setColorsOpen] = useState(false);

  const drawMode = useSpexStore((s) => s.drawMode);
  const keymapMode = useSpexStore((s) => s.keymapMode);
  const aspectLock = useSpexStore((s) => s.aspectLock);
  const recentFiles = useSpexStore((s) => s.recentFiles);
  const layout = useSpexStore((s) => s.layout);
  const actions = useSpexStore((s) => s.actions);

  const getController = useCallback(() => controllerRef.current, []);

  const flash = useCallback((text: string) => {
    if (messageRef.current) {
      messageRef.current.textContent = text;
    }
  }, []);

  /** Shows a dock tab, mounting its panel. */
  const openTool = useCallback(
    (tab: DockTab) => {
      if (tab !== "log") {
        setMounted((m) => (m[tab] ? m : { ...m, [tab]: true }));
      }
      store.getState().actions.setLayout({ dock: { open: true, tab } });
    },
    [store],
  );

  /** A key or menu item for a dock tab: shows it, or collapses the dock when it is showing. */
  const toggleTool = useCallback(
    (tab: DockTab) => {
      const { dock } = store.getState().layout;
      if (dock.open && dock.tab === tab) {
        store.getState().actions.setLayout({ dock: { open: false } });
      } else {
        openTool(tab);
      }
    },
    [store, openTool],
  );

  /** A panel's close button: unmounts it; the dock shows the job log instead. */
  const closeTool = useCallback(
    (tab: DockTool) => {
      setMounted((m) => ({ ...m, [tab]: false }));
      if (store.getState().layout.dock.tab === tab) {
        store.getState().actions.setLayout({ dock: { tab: "log" } });
      }
    },
    [store],
  );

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
        let handle: JobHandle | null = null;
        try {
          handle = await provider.runJob(req, (ev) => jobLog.event(title, ev));
          jobRef.current = handle;
          return await handle.done;
        } catch (e) {
          jobLog.error(title, errorText(e));
          return null;
        } finally {
          if (handle && jobRef.current === handle) {
            jobRef.current = null;
          }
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

  // ---- commands: one table for the keymap and the menu bar ----

  const openFile = useCallback(
    (target: string) => {
      setOpenDialog(false);
      open(target);
    },
    [open],
  );

  /** Proc ▸ Execute script: runs the `.com` script phasing and the editor use. */
  const executeScript = useCallback(() => {
    const path = store.getState().nmrdraw.comPath;
    if (!path) {
      flash("No script chosen: open one in the Script tab");
      return;
    }
    const editor = tools.editor.get();
    if (editor && editor.path() === path && editor.dirty()) {
      flash(`${path} has unsaved edits: save or run it from the Script tab`);
      openTool("script");
      return;
    }
    void tools.runJob(path, { scriptPath: path });
  }, [store, tools, flash, openTool]);

  const setMouseMode = useCallback((mode: MouseMode) => controllerRef.current?.setMouseMode(mode), []);

  const commands = useMemo(() => {
    const table: Partial<Record<MenuCommand, () => void>> = {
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
      mouseZoom2D: () => setMouseMode("zoom"),
      mouseLocation2D: () => setMouseMode("location"),
      mouseExit: () => setMouseMode("none"),
      slice1DHorizontal: () => setMouseMode("sliceH"),
      slice1DVertical: () => setMouseMode("sliceV"),
      slice1DBoth: () => setMouseMode("sliceBoth"),
      delete1D: () => {
        controllerRef.current?.slices.clearSlices();
        controllerRef.current?.slices.clearTrial();
        slicePointRef.current = null;
      },
      planeNextZ: () => stepPlane(1, 0),
      planePrevZ: () => stepPlane(-1, 0),
      planeNextA: () => stepPlane(0, 1),
      planePrevA: () => stepPlane(0, -1),
      phaseSettings: () => setPhaseOpen((o) => !o),
      // The pivot line is dragged on the plot while the row phases a slice.
      phasePivot: () => {
        setPhaseOpen(true);
        flash("Phase pivot: drag the pivot line on the plot");
      },
      autoProcess1D: () => toggleTool("trial"),
      macroEdit: () => toggleTool("script"),
      cancel: () => controllerRef.current?.cancelDrag(),
      read: reload,
      selectFile: () => setOpenDialog(true),
      colors2D: () => {
        setColorsOpen(true);
        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>('[name="positive.hueStart"]')?.focus());
      },
      procPanel: () => {
        const { leftPanel } = store.getState().layout;
        store.getState().actions.setLayout({ leftPanel: { open: !leftPanel.open } });
      },
      executeScript,
      cancelJob: () => void jobRef.current?.cancel(),
    };
    if (onConvert) {
      table.convert = onConvert;
    }
    if (provider.quit) {
      table.quit = () => void provider.quit?.();
    }
    return table;
  }, [store, provider, reload, stepPlane, toggleTool, executeScript, onConvert, setMouseMode, flash]);

  /** Runs a command; one without a handler reports that it is not available yet. */
  const dispatch = useCallback(
    (command: MenuCommand, label: string) => {
      const run = commands[command];
      if (rootRef.current) {
        rootRef.current.dataset.lastCommand = command;
      }
      if (run) {
        flash("");
        run();
      } else {
        flash(`${label}: not available yet`);
      }
    },
    [commands, flash],
  );

  // Keyboard: one native listener on the workspace root.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) {
        return;
      }
      const binding = keymap.resolveBinding(event);
      if (!binding) {
        return;
      }
      event.preventDefault();
      dispatch(binding.action, binding.label);
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [keymap, dispatch]);

  // The job log's elements live in the dock and the status bar.
  useEffect(() => {
    jobLog.attach(logRef.current, jobStatusRef.current);
    return () => jobLog.attach(null, null);
  }, [jobLog]);

  /** Menu state, read when a menu opens (not per frame). */
  const available = (command: MenuCommand): boolean => {
    switch (command) {
      case "executeScript":
        return !!store.getState().nmrdraw.comPath;
      case "cancelJob":
        return jobRef.current !== null;
      default:
        return command in commands;
    }
  };
  const checked = (command: MenuCommand): boolean => {
    const mode = controllerRef.current?.mouseMode;
    switch (command) {
      case "drawContours":
        return drawMode === "contour";
      case "drawPixmap":
        return drawMode === "pixmap";
      case "drawBoth":
        return drawMode === "both";
      case "toggleAspectLock":
        return aspectLock;
      case "phaseSettings":
        return phaseOpen;
      case "mouseZoom2D":
        return mode === "zoom";
      case "mouseLocation2D":
        return mode === "location";
      case "mouseExit":
        return mode === "none";
      default:
        return false;
    }
  };

  const runMenuCommand = (command: MenuCommand) => {
    // Keys go to the plot again, unless the command focuses something of its own.
    viewerRef.current?.focus({ preventScroll: true });
    dispatch(command, command);
  };

  // nmrDraw takes keys while the pointer is over the graphics area.
  const focusViewer = () => {
    const active = document.activeElement;
    if (isEditableTarget(active) || active?.closest('.cm-editor, [role="menu"], [role="dialog"], [role="separator"]')) {
      return;
    }
    viewerRef.current?.focus({ preventScroll: true });
  };

  const meta = status.kind === "ready" ? status.meta : null;
  const hasZ = (meta?.axes[2]?.size ?? 1) > 1;
  const hasA = (meta?.axes[3]?.size ?? 1) > 1;
  const describe = (m: SpectrumMetadata) => `${m.path}: ${m.axes.map((a) => `${a.label} ${a.size}`).join(" × ")}`;

  return (
    <section
      ref={rootRef}
      style={styles.root}
      data-spex-shell=""
      data-testid="spex-nmrdraw"
      data-keymap={keymapMode}
      data-draw-mode={drawMode}
    >
      <style>{SHELL_CSS}</style>
      <MenuBar
        keymapMode={keymapMode}
        available={available}
        checked={checked}
        dispatch={runMenuCommand}
        recentFiles={recentFiles}
        onOpenRecent={openFile}
        title={meta ? describe(meta) : "spex"}
      />

      <CommandRow>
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
        <ContourPanel store={store} controller={getController} layout="row" colorsOpen={colorsOpen} onColorsOpenChange={setColorsOpen} />
      </CommandRow>

      <PhasingRow tools={tools} open={phaseOpen} onClose={() => setPhaseOpen(false)} />

      <div style={styles.middle}>
        <LeftPanel layout={layout.leftPanel} setLayout={actions.setLayout} />
        <div style={styles.plotArea}>
          {openDialog && (
            <OpenDialog
              initialPath={meta?.path ?? initialPath ?? ""}
              recentFiles={recentFiles}
              busy={status.kind === "loading"}
              pickPath={provider.pickPath ? () => provider.pickPath!({ directory: false }) : undefined}
              onOpen={openFile}
              onClose={() => {
                setOpenDialog(false);
                viewerRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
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
        </div>
      </div>

      <Dock
        layout={layout.dock}
        setLayout={actions.setLayout}
        onSelect={openTool}
        panels={[
          {
            id: "script",
            label: "Script",
            title: "Macro Edit (m)",
            content: mounted.script ? <MacroEditor tools={tools} onClose={() => closeTool("script")} /> : null,
          },
          {
            id: "trial",
            label: "1D trial",
            title: "Auto-Process 1D (p)",
            content: mounted.trial ? <TrialPanel tools={tools} onClose={() => closeTool("trial")} /> : null,
          },
          {
            id: "log",
            label: "Job log",
            title: "Output of the last job",
            content: <pre ref={logRef} data-testid="spex-job-log" aria-label="Job log" style={styles.logText} />,
          },
        ]}
      />

      <StatusBar
        status={
          <>
            {status.kind === "loading" && "Loading…"}
            {status.kind === "error" && status.message}
            {meta && describe(meta)}
          </>
        }
        messageRef={messageRef}
        jobStatusRef={jobStatusRef}
        modeHintRef={hintRef}
        readoutRef={readoutRef}
        keymapMode={keymapMode}
        onKeymapMode={actions.setKeymapMode}
      />
    </section>
  );
}

const styles = {
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    overflow: "auto",
    background: color.bg,
    color: color.text,
    fontFamily: font.ui,
  },
  label: { display: "flex", alignItems: "center", gap: space.sm + 2 },
  hidden: { display: "none" },
  planeSlider: { width: 140 },
  planeLabel: { fontFamily: font.mono, minWidth: "3.5rem" },
  // The plot keeps at least 240px: a tall dock or phasing row makes the page scroll rather than overlap it.
  middle: { display: "flex", flex: "1 0 240px", minHeight: 240 },
  plotArea: { position: "relative", display: "flex", flex: 1, minWidth: 0 },
  viewer: { position: "relative", flex: 1, minWidth: 0, minHeight: 200, outline: "none", cursor: "crosshair" },
  gl: {
    position: "absolute",
    left: PLOT_MARGINS.left,
    top: PLOT_MARGINS.top,
    width: `calc(100% - ${PLOT_MARGINS.left + PLOT_MARGINS.right}px)`,
    height: `calc(100% - ${PLOT_MARGINS.top + PLOT_MARGINS.bottom}px)`,
  },
  hud: { position: "absolute", inset: 0, width: "100%", height: "100%" },
  logText: {
    flex: 1,
    margin: 0,
    minHeight: "4rem",
    overflow: "auto",
    background: color.inset,
    border: `1px solid ${color.border}`,
    borderRadius: 4,
    padding: space.sm,
    fontSize: font.size.sm,
  },
} satisfies Record<string, CSSProperties>;
