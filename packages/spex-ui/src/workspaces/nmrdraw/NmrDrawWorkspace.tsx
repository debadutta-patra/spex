// NmrDrawWorkspace: the nmrDraw window on the @spex/canvas engine, laid out
// in the shell regions of `../../shell`: menu bar, command row, phasing row,
// processing panel (left), plot, dock (script, 1D trial, job log) and status
// bar. This file owns the engine and the commands; the regions only render.
//
// Mount points for later tickets: the phasing row (P1-15), the left
// panel's `children` (P1-17) and the dock's panels (P1-18).
//
// Cold state (Zustand): open spectra, plane selection, display settings,
// keymap mode, recent files, settled phasing and the `.com` path. Hot state
// (PlaneController, SliceOverlay, refs): camera, rubber band, crosshair,
// cursor readout, Z/A scrubbing, slices, live phasing. Key presses resolve
// through the KeymapEngine in a native listener and call the controller
// directly.

import { CANVAS_THEMES, type ContourLevels, type ContourStyle, type VectorExportProjections } from "@spex/canvas";
import { type Dsp, loadDsp } from "@spex/dsp-wasm";
import type { SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isEditableTarget, KeymapEngine } from "../../keymap/engine";
import { CommandRow, type CursorListener } from "../../shell/CommandRow";
import { CanvasToggle } from "../../shell/CanvasToggle";
import { ContourToolbar, ToolbarGroup, ToolbarToggle } from "../../shell/ContourToolbar";
import { Dock } from "../../shell/Dock";
import { LeftPanel } from "../../shell/LeftPanel";
import { MenuBar } from "../../shell/MenuBar";
import { type Availability, type MenuCommand, SHELL_TOOLTIP } from "../../shell/menu-table";
import { loadOver, useConfirm } from "../../shell/ConfirmDialog";
import { OpenDialog } from "../../shell/OpenDialog";
import { focusIsElsewhere } from "../../shell/page";
import { SpectrumTitle } from "../../shell/SpectrumTitle";
import { useKeyHint } from "../../shell/key-hint";
import { PATH_TEXT } from "../../shell/path-text";
import { StatusBar } from "../../shell/StatusBar";
import { TabRow } from "../../shell/TabRow";
import { axisPoints } from "../../shell/title";
import { color, font, PALETTE, SHELL_CSS, space } from "../../shell/tokens";
import { canvasThemeOf } from "../../state/canvas-theme";
import { type ContourSource, formatLevel } from "../../state/contour";
import { hasScriptEdits, keptDraft, useKeptState } from "../../state/drafts";
import type { DockTab } from "../../state/layout";
import { commandLimit, useLimits } from "../../state/limits";
import type { PhaseAxis } from "../../state/nmrdraw";
import { dirname, joinPath, splitPath } from "../../state/paths";
import { SpexStoreProvider, useCanvasTheme, useOptionalSpexStoreApi, useSpexStore, useSpexStoreApi } from "../../state/react";
import { hiddenAxes, planeIndices, planeLabel, samePlane } from "../../state/plane-axes";
import { activeSpectrum, initialPlane, type PlaneSelection, type SpexStore } from "../../state/store";
import { AboutWindow } from "./AboutWindow";
import { buildTrialScript } from "./com-script";
import { JobBadge, JobLogPanel, JobProgress } from "./job-log";
import { MacroEditor } from "./MacroEditor";
import { type ExtractKind, extractAxes, parametersText, parseNmrPipeCommand, pointCoords } from "./menu-commands";
import { ComparePane } from "./ComparePane";
import type { CompareView } from "./compare-view";
import { Frame, InfoWindow, NmrPipeCommandWindow, WriteDialog } from "./MenuWindows";
import { hasNmrPipeFolder, NmrPipeFolderWindow } from "./NmrPipeFolderWindow";
import { rowPhaseForAxis } from "./phase-sync";
import { PhasingRow } from "./PhasingRow";
import { ScriptJobs } from "./script-jobs";
import { Colors2DWindow, Limits2DWindow, Settings1DWindow, Settings2DWindow } from "./SettingsWindows";
import { ProcPanel } from "./ProcPanel";
import { PLANE_AXES, type PlaneChoice, planeChoiceOf, planeChoices } from "./proc-form";
import { modeName, type MouseMode } from "./mouse-modes";
import { ShortcutsWindow } from "./ShortcutsWindow";
import { PLOT_MARGINS, PlaneController } from "./plane-controller";
import { clampSelection, PlaneStepper, stepped } from "./plane-stepper";
import type { Slice } from "./slice-overlay";
import { samePath } from "./proc-form";
import { errorText, LatestQueue, type NmrDrawTools, phaseDim, type ProcFormBridge, Slot } from "./tools";
import { ExportDialog, type PlaneExportBase, type TraceExportBase } from "./ExportDialog";
import { TrialPanel } from "./TrialPanel";
import { isVector, NEEDS_PLANE, vectorCommandLimit } from "./vector-view";
import { CalibrateDialog } from "./peaks/CalibrateDialog";
import {
  addPeakToTable,
  commitPeakEdit,
  createEmptyPeakTable,
  deletePeakFromTable,
  initialPeakSession,
  movePeakInTable,
  parsePeakRows,
  type PeakSession,
  peaksForPlane,
  redoPeaks,
  relabelPeakInTable,
  undoPeaks,
} from "./peaks/model";
import { PeaksPanel } from "./peaks/PeaksPanel";

export interface NmrDrawWorkspaceProps {
  provider: SpectrumDataProvider;
  /** Opened on mount when given, and again when it or `openings` changes. */
  initialPath?: string;
  /** The Z point (0-based) `initialPath` opens at, when another spectrum was shown. */
  initialZ?: number;
  openings?: number;
  /** `initialPath` is shown again, not opened anew: while it is still the active spectrum, its zoom stays. */
  keepView?: boolean;
  /** Menu commands the host leaves out, with their keys. */
  hiddenCommands?: ReadonlySet<MenuCommand>;
  /** Share a store with the host; one is created per workspace otherwise. */
  store?: SpexStore;
  /** Dev/test only: exposes `window.spexNmrDraw` (pixels, view, store). */
  debugHandle?: boolean;
  /** File ▸ Convert spectrometer data…: the host shows its conversion view. Hidden without it. */
  onConvert?: () => void;
  /** The workspace tabs, in their own row under the menu bar. Without them the menu bar shows the title. */
  workspaceNav?: ReactNode;
  /** Open the Strip-Plot workspace (ProcPanel Strips button, P2-03). */
  onOpenStrips?: (options?: { spectrumPath?: string; stripArgs?: string }) => void;
  /** Open the Overlay workspace (1D Location Select Plane 1/2, P2-02). */
  onOpenOverlay?: (paths?: string[]) => void;
}

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; meta: SpectrumMetadata }
  | { kind: "error"; message: string };

/** The script phasing and the macro editor use unless one was chosen: `nmrproc.com` beside the data. */
export const DEFAULT_COM_SCRIPT = "nmrproc.com";

/** What Extract 2D writes, in the working folder (nmrDraw: `ext.dat`). */
export const EXTRACT_OUTPUT = "ext.dat";
/** The slice an NMRPipe Command reads and the result it writes (spex-runner `proc1d`'s names). */
const CMD_INPUT = "proc1D.dat";
const CMD_OUTPUT = "proc1D.ft1";

const EXTRACT_COMMANDS: Record<"extract2DH" | "extract2DV" | "extract2DHA" | "extract2DVA" | "extract2DZA", ExtractKind> = {
  extract2DH: "HZ",
  extract2DV: "VZ",
  extract2DHA: "HA",
  extract2DVA: "VA",
  extract2DZA: "ZA",
};

/** Draw ▸ Plane XY/XZ/YZ: the plane axes of 3D/4D data. */
const PLANE_MENU: Record<"planeXY" | "planeXZ" | "planeYZ", PlaneChoice> = {
  planeXY: "xy",
  planeXZ: "xz",
  planeYZ: "yz",
};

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
  /** Values at the bottom and top of the plot for a trace, or null. */
  traceRange(id: string): [number, number] | null;
  /** The macro editor's text, or null when it is closed. */
  comText(): string | null;
  /** The active slice and the appended ones (P1-25). */
  slices(): { active: SliceInfo | null; appended: SliceInfo[] };
  /** Page coordinates of a plane point (P1-22: pick FID row 17). */
  clientOfPoint(x: number, y: number): { x: number; y: number };
  /** Ids of the traces that draw the active and appended slices, in that order. */
  sliceTraceIds(): string[];
  /** The main view's contour colours and levels as its shader holds them (P1-33). */
  contour(): ContourDebug;
  /** The compare pane's contour shader and plane (Z, A), or null when it is closed (P1-33). */
  compare(): (ContourDebug & { plane: PlaneSelection }) | null;
  /** Opens `path` in the compare pane, as Compare does (P1-33 e2e); null closes it. */
  openCompare(path: string | null): void;
  /** Current peaks summary for P2-01 e2e tests. */
  peaks(): { count: number; dirty: boolean; labels: string[]; xyPpm: number[] };
}

/** A contour shader's style and levels, as the debug handle reports them. */
export interface ContourDebug {
  style: ContourStyle;
  levels: ContourLevels;
}

/** A slice as the debug handle reports it. */
export interface SliceInfo {
  axis: number;
  at: number;
  size: number;
  source: string | null;
  /** Point coordinates of the dataset vector it was picked from. */
  rawCoords: number[] | null;
  processedBy: string | null;
  pointAxis: boolean;
}

function sliceInfo(s: Slice): SliceInfo {
  return {
    axis: s.axis,
    at: s.at,
    size: s.re.length,
    source: s.source?.path ?? null,
    rawCoords: s.raw?.coords ?? null,
    processedBy: s.processedBy ?? null,
    pointAxis: !!s.pointAxis,
  };
}

declare global {
  interface Window {
    spexNmrDraw?: NmrDrawDebugHandle;
  }
}

/** Dock panels mounted on demand (the job log always is). */
type DockTool = Exclude<DockTab, "log">;

/** The peak table being edited (state/drafts). */
const PEAKS_DRAFT = "peaks";
const peaksUnsaved = (s: PeakSession) => (s.dirty ? `unsaved peak table ${s.path ?? ""}`.trim() : null);

function Shell({
  provider,
  initialPath,
  initialZ,
  openings,
  keepView = false,
  hiddenCommands,
  debugHandle,
  onConvert,
  workspaceNav,
  onOpenOverlay,
  onOpenStrips,
}: NmrDrawWorkspaceProps) {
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
  const jobBadgeRef = useRef<HTMLSpanElement>(null);
  const jobBarRef = useRef<HTMLDivElement>(null);
  /** The job status in the Job log tab (the status bar has `jobStatusRef`). */
  const logStatusRef = useRef<HTMLSpanElement>(null);
  /** The command row's X/Y fields follow the plot's cursor through this. */
  const cursorSlot = useMemo(() => new Slot<CursorListener>(), []);
  const controllerRef = useRef<PlaneController | null>(null);
  const stepperRef = useRef<PlaneStepper | null>(null);
  const requestRef = useRef(0);
  const planeRequestRef = useRef(0);
  /** The spectrum and selection on screen. */
  const shownRef = useRef<{ id: string; sel: PlaneSelection } | null>(null);
  /** Where the last slices were taken (plane points). */
  const slicePointRef = useRef<{ x: number; y: number } | null>(null);
  const dspRef = useRef<Promise<Dsp | null> | null>(null);
  /** The plane point under the pointer (keys act there, as in nmrDraw). */
  const cursorRef = useRef<{ x: number; y: number } | null>(null);
  /** The file shown before the current one (File ▸ Previous Data, `B`). */
  const previousRef = useRef<string | null>(null);
  const keymap = useMemo(() => new KeymapEngine(store.getState().keymapMode), [store]);
  /** Jobs outlive this component: another workspace may be shown while one runs. */
  const jobs = useMemo(() => ScriptJobs.of(store), [store]);

  const [status, setStatus] = useState<Status>(initialPath ? { kind: "loading" } : { kind: "idle" });
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** The mouse mode's text in the Shortcuts window. */
  const shortcutsMouseRef = useRef<HTMLParagraphElement | null>(null);
  /** The phasing row ($): mounted on first open, kept while collapsed. */
  const [phaseOpen, setPhaseOpen] = useState(false);
  const [mounted, setMounted] = useState<Record<DockTool, boolean>>(() => {
    const { editPath, comPath } = store.getState().nmrdraw;
    return { script: hasScriptEdits(store, editPath ?? comPath), trial: false };
  });
  /** The script editor's window over the plot; with `layout.editor.docked` it is in the dock's Script tab instead. */
  const [editorWindow, setEditorWindow] = useKeptState(store, "script-window", false);
  /** Counts the changes of the NMRPipe folder. */
  const [nmrPipeChanges, setNmrPipeChanges] = useState(0);
  const [openDialog, setOpenDialog] = useState(false);
  const [colorsOpen, setColorsOpen] = useState(false);
  /** 2D Settings (t), 1D Settings (s) or 2D Limits (L), or null. */
  const [settingsWindow, setSettingsWindow] = useState<"settings2D" | "settings1D" | "limits2D" | null>(null);
  /** The Information window's text, or null when it is closed. */
  const [info, setInfo] = useState<string | null>(null);
  const [folderWindow, setFolderWindow] = useState(false);
  const [aboutWindow, setAboutWindow] = useState(false);
  const [nmrPipeCmd, setNmrPipeCmd] = useState<{ busy: boolean; error: string | null } | null>(null);
  const [writeDialog, setWriteDialog] = useState<{ what: string; path: string; busy: boolean; error: string | null } | null>(
    null,
  );

  const drawMode = useSpexStore((s) => s.drawMode);
  const theme = useSpexStore((s) => s.theme);
  const canvas = useCanvasTheme();
  const keymapMode = useSpexStore((s) => s.keymapMode);
  const keyHint = useKeyHint();
  const aspectLock = useSpexStore((s) => s.aspectLock);
  const recentFiles = useSpexStore((s) => s.recentFiles);
  const layout = useSpexStore((s) => s.layout);
  const actions = useSpexStore((s) => s.actions);

  const getController = useCallback(() => controllerRef.current, []);
  /** NUS Resampling's Compare: the spectrum shown beside the view (P1-30). */
  const [compare, setCompare] = useState<string | null>(null);
  const compareViewRef = useRef<CompareView | null>(null);
  const onCompareView = useCallback((view: CompareView | null) => void (compareViewRef.current = view), []);
  const isSpectrumOpen = useCallback((id: string) => id in store.getState().spectra, [store]);
  const openOverlayRef = useRef(onOpenOverlay);
  useEffect(() => {
    openOverlayRef.current = onOpenOverlay;
  }, [onOpenOverlay]);
  // ---- P2-01 peaks & chemical-shift calibration ----
  const [peaksOpen, setPeaksOpen] = useState(() => keptDraft<PeakSession>(store, PEAKS_DRAFT)?.dirty ?? false);
  const confirm = useConfirm();
  const [calibrateOpen, setCalibrateOpen] = useState(false);
  const [peakEditMode, setPeakEditMode] = useState(false);
  // ---- P2-04 edge projections & vector export ----
  const [edgeProjectionsOn, setEdgeProjectionsOn] = useState(false);
  const edgeProjectionsOnRef = useRef(edgeProjectionsOn);
  const edgeProjDataRef = useRef<VectorExportProjections | undefined>(undefined);
  const [exportProjSnapshot, setExportProjSnapshot] = useState<VectorExportProjections | undefined>(undefined);
  const edgeProjReqSeqRef = useRef(0);
  const [exportScene, setExportScene] = useState<PlaneExportBase | TraceExportBase | null>(null);
  const [peakSession, setPeakSession] = useKeptState<PeakSession>(store, PEAKS_DRAFT, initialPeakSession, peaksUnsaved);
  const peakSessionRef = useRef<PeakSession>(peakSession);
  peakSessionRef.current = peakSession;
  /** Maps PeakLayer index -> rowIndex in peakSession.table. */
  const peakRowMapRef = useRef<number[]>([]);
  const peakCallbacksRef = useRef<{
    insert(pt: { x: number; y: number }): void;
    move(layerIdx: number, pt: { x: number; y: number }): void;
    del(layerIdx: number): void;
    select(layerIdx: number): void;
    toggleLabels(): void;
  }>({
    insert: () => undefined,
    move: () => undefined,
    del: () => undefined,
    select: () => undefined,
    toggleLabels: () => undefined,
  });

  const flash = useCallback((text: string) => {
    if (messageRef.current) {
      messageRef.current.textContent = text;
      messageRef.current.title = text;
    }
  }, []);

  /** The mouse mode, in the status bar and in the Shortcuts window. */
  const showMode = useCallback((title: string) => {
    if (hintRef.current) {
      hintRef.current.textContent = modeName(title);
      hintRef.current.title = title;
    }
    if (shortcutsMouseRef.current) {
      shortcutsMouseRef.current.textContent = title;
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

  /** Edit Script and Macro Edit: the editor where it was last. */
  const openEditor = useCallback(() => {
    if (store.getState().layout.editor.docked) {
      openTool("script");
    } else {
      setEditorWindow(true);
    }
  }, [store, openTool, setEditorWindow]);

  /** The Script tab was chosen, or the window's Dock button. */
  const dockEditor = useCallback(() => {
    setEditorWindow(false);
    store.getState().actions.setLayout({ editor: { docked: true } });
    openTool("script");
  }, [store, openTool, setEditorWindow]);

  const undockEditor = useCallback(() => {
    store.getState().actions.setLayout({ editor: { docked: false }, dock: { open: false, tab: "log" } });
    setEditorWindow(true);
  }, [store, setEditorWindow]);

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
        const coords = planeIndices(sel);
        coords[sel.xAxis] = point.x;
        coords[sel.yAxis] = point.y;
        try {
          const frame = await provider.fetchSlice1D(meta.id, { axis: physical, coords, complex: true });
          const cal = meta.axes[physical];
          if (cal && store.getState().activeId === meta.id) {
            const source = { path: meta.path, axis: physical, coords: coords.map((c) => Math.round(c)) };
            controller.slices.setSlice(axis, axis === 0 ? point.y : point.x, frame, cal, { source, raw: source });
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
      if (c.showsVector) {
        if (axis === 0) {
          c.drawVector();
        }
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

  const tools = useMemo<NmrDrawTools>(() => {
    const procForm = new Slot<ProcFormBridge>();
    return {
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
      runJob: async (title, req, options) => {
        // The buttons that started it do not know about it after a return to this workspace.
        if ("scriptPath" in req && jobs.running(req.scriptPath)) {
          flash(`${req.scriptPath} is still running: Proc ▸ Cancel job stops it`);
          return null;
        }
        const last = await jobs.run(provider, title, req, options?.onEvent);
        // The tab's sign tells how it goes; only a failure needs the log on screen.
        const failed = last === null || last.kind === "failed" || (last.kind === "finished" && last.exitCode !== 0);
        if (failed && options?.showLog !== false) {
          openTool("log");
        }
        return last;
      },
      scriptWritten: (path, text) => {
        jobs.written(path);
        procForm.get()?.scriptWritten(path, text);
      },
      log: jobs.log,
      jobs,
      editor: new Slot(),
      procForm,
      pivotListener: new Slot(),
      flash,
      openDockTab: openTool,
    };
  }, [provider, store, ensureSlice, jobs, flash, openTool]);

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
        onMode: showMode,
        onSlicePick: (point, axes) => {
          // h or v: the phasing row follows the picked slice's axis (H-Axis / V-Axis), keeping
          // the panel's phase of that axis. b (both) keeps the axis being phased.
          const phase = store.getState().nmrdraw.phase;
          if (axes.length === 1 && axes[0] !== phase.axis) {
            store.getState().actions.setPhase(
              rowPhaseForAxis(store, { form: tools.procForm.get(), editor: tools.editor.get() }, axes[0]!, phase),
            );
          }
          pickSlices(point, axes);
        },
        onPivotDrag: (ppm, settled) => tools.pivotListener.get()?.(ppm, settled),
        // A border click set the pivot of an axis that is not being phased: the row takes it when phased.
        onPivotSet: (axis, ppm) => {
          store.getState().actions.setPhase({ axis, pivotPpm: ppm });
          flash(`Phase pivot: ${ppm.toFixed(3)} ppm on ${axis === 0 ? "X" : "Y"}`);
        },
        onInfo: (line) => setInfo((t) => (t ? `${t}\n${line}` : line)),
        onMessage: flash,
        onCursor: (point) => {
          if (point) {
            cursorRef.current = point;
          }
          cursorSlot.get()?.(point);
        },
        onPeakInsert: (pt) => peakCallbacksRef.current.insert(pt),
        onPeakMove: (idx, pt) => peakCallbacksRef.current.move(idx, pt),
        onPeakDelete: (idx) => peakCallbacksRef.current.del(idx),
        onPeakSelect: (idx) => peakCallbacksRef.current.select(idx),
        onTogglePeakLabels: () => peakCallbacksRef.current.toggleLabels(),
        onSelectOverlayPlane: (slot) => {
          const cur = activeSpectrum(store.getState())?.path;
          const prev = previousRef.current;
          const paths = [cur, prev].filter((p): p is string => !!p);
          if (openOverlayRef.current) {
            openOverlayRef.current(paths);
          } else {
            flash(`1D Location ▸ Select Plane ${slot}: open the Overlay workspace`);
          }
        },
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
        traceRange: (id) => {
          const range = controller.traces.getTrace(id)?.valueRange;
          return range ? [range[0], range[1]] : null;
        },
        comText: () => tools.editor.get()?.text() ?? null,
        slices: () => {
          const active = controller.slices.activeSlice;
          return { active: active ? sliceInfo(active) : null, appended: controller.slices.appended.map(sliceInfo) };
        },
        clientOfPoint: (x, y) => controller.clientOfPoint(x, y),
        sliceTraceIds: () => controller.traces.ids.filter((id) => /^slice-(x|y|appended-\d+)$/.test(id)),
        contour: () => ({ style: controller.pane.contour.getStyle(), levels: controller.pane.contour.getLevels() }),
        compare: () => {
          const v = compareViewRef.current;
          return v ? { style: v.pane.contour.getStyle(), levels: v.pane.contour.getLevels(), plane: v.plane } : null;
        },
        openCompare: (path) => setCompare(path),
        peaks: () => {
          const layer = controller.pane.peaks;
          return {
            count: layer.peakCount,
            dirty: peakSessionRef.current.dirty,
            labels: [...layer.getLabels()],
            xyPpm: Array.from(layer.getPositionsPpm()),
          };
        },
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
  }, [store, provider, debugHandle, tools, pickSlices, cursorSlot, flash, showMode]);

  // Keep the keymap engine's mode in step with the store.
  useEffect(() => keymap.setMode(keymapMode), [keymap, keymapMode]);

  /** Shows `sel` of the active spectrum (cached texture, or fetched), keeping the view. */
  const showSelection = useCallback(
    async (sel: PlaneSelection): Promise<void> => {
      const meta = activeSpectrum(store.getState());
      const controller = controllerRef.current;
      const stepper = stepperRef.current;
      if (!meta || !controller || !stepper || isVector(meta)) {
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
          glRef.current.dataset.plane = planeLabel(sel);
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
    async (target: string, { keepView = false, z }: { keepView?: boolean; z?: number | undefined } = {}): Promise<Status | null> => {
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
        // A new spectrum starts at the plane nmrDraw opens it at (the store resets it on open).
        const sel = clampSelection(meta, sameSpectrum ? state.plane : { ...initialPlane(meta), ...(z !== undefined ? { z } : {}) });
        // 2D Settings ▸ Freeze Zoom / Freeze Levels: never, for the same data (sometimes), always.
        const { freezeZoom, freezeLevels } = state.display.settings2D;
        // A workspace just mounted has shown nothing yet: the settled view is in the store.
        const priorView = controller.hasPlane ? controller.camera.view : state.view;
        const priorLevels = state.contour.levels;
        // A 1D file has no plane: its whole vector is the trace.
        const vector = isVector(meta) ? await provider.fetchSlice1D(meta.id, { axis: 0, coords: [0, 0, 0, 0], complex: true }) : null;
        const entry = vector ? null : await stepper.get(meta, sel);
        if (request !== requestRef.current) {
          return null;
        }
        planeRequestRef.current++;
        // The rows of a 1D view are its height: no plane's zoom fits it, nor the other way round.
        const sameKind = isVector(activeSpectrum(state)) === !!vector;
        const before = activeSpectrum(store.getState())?.path;
        if (before && before !== meta.path) {
          previousRef.current = before;
        }
        store.getState().actions.openSpectrum(meta);
        if (!sameSpectrum && z !== undefined) {
          store.getState().actions.selectPlane({ z: sel.z });
        }
        if (freezeLevels === "always" && priorLevels) {
          store.getState().actions.setContourLevels(priorLevels);
        } else if (freezeLevels === "never" && sameSpectrum) {
          store.setState((s) => ({ contour: { ...s.contour, levels: null } }));
        }
        const keepZoom =
          sameKind && (freezeZoom === "always" ? !!activeSpectrum(state) : freezeZoom === "never" ? false : keepView && sameSpectrum);
        if (!keepZoom) {
          // The plot goes to the full view; a zoom left in the store would come back with the next plane.
          store.getState().actions.commitView(null);
        } else if (!sameSpectrum) {
          store.getState().actions.commitView(priorView);
        }
        if (!store.getState().nmrdraw.comPath) {
          store.getState().actions.setComPath(joinPath(dirname(meta.path), DEFAULT_COM_SCRIPT));
        }
        if (!sameSpectrum) {
          controller.slices.clearSlices();
          controller.slices.clearTrial();
          slicePointRef.current = null;
        }
        if (entry) {
          controller.showPlane(meta, entry.frame, entry.texture, { resetView: !keepZoom });
        } else if (vector) {
          controller.showVector(meta, vector, { resetView: !keepZoom });
        }
        shownRef.current = { id: meta.id, sel };
        stepper.dropStale();
        const errors = controller.renderNow();
        canvas.dataset.glErrors = String(errors.length);
        if (errors.length) {
          throw new Error(`WebGL reported errors: ${errors.join(", ")}`);
        }
        canvas.dataset.state = "ready";
        canvas.dataset.plane = planeLabel(sel);
        canvas.dataset.loads = String(Number(canvas.dataset.loads ?? 0) + 1);
        if (entry) {
          void refreshSlices();
          void stepper.prefetch(meta, sel);
        }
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
    [provider, store, refreshSlices],
  );

  const apply = useCallback((next: Status | null) => {
    if (next) {
      setStatus(next);
    }
  }, []);

  useEffect(() => {
    if (initialPath) {
      void load(initialPath, { keepView, z: initialZ }).then(apply);
    }
  }, [initialPath, initialZ, openings, keepView, load, apply]);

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

  const activeMeta = useSpexStore((s) => activeSpectrum(s));

  // Imperative PeakLayer synchronization (zero React commits on plane stepping).
  const syncPeakLayer = useCallback(
    (session: PeakSession, plane: PlaneSelection, metaArg: SpectrumMetadata | null) => {
      const layer = controllerRef.current?.pane.peaks;
      if (!layer) {
        return;
      }
      // A peak table of 2D data has no place on a 1D trace.
      const rows = isVector(metaArg) ? [] : parsePeakRows(session.table, metaArg);
      const projected = peaksForPlane(
        rows,
        session.selectedRow,
        metaArg
          ? {
              ...plane,
              dims: metaArg.dims,
            }
          : undefined,
      );
      peakRowMapRef.current = projected.rowIndices;
      layer.setVisible(session.showPeaks);
      layer.setShowLabels(session.showLabels);
      layer.setPeaks(projected.xyPpm, projected.flags, projected.labels);
    },
    [],
  );

  // Imperative 1D edge projections synchronization (zero React commits on plane stepping).
  const syncEdgeProjections = useCallback(
    (enabled: boolean, plane: PlaneSelection, metaArg: SpectrumMetadata | null) => {
      const controller = controllerRef.current;
      if (!controller) {
        return;
      }
      const seq = ++edgeProjReqSeqRef.current;
      if (!enabled || !metaArg || metaArg.dims < 2) {
        controller.traces.removeTrace("proj-x");
        controller.traces.removeTrace("proj-y");
        edgeProjDataRef.current = undefined;
        return;
      }
      const planeReq = {
        xAxis: plane.xAxis,
        yAxis: plane.yAxis,
        fixedIndices: planeIndices(plane),
        component: "real" as const,
      };
      void Promise.all([
        provider.fetchProjection(metaArg.id, { kind: "1d", mode: "skyline", axis: 0, plane: planeReq }),
        provider.fetchProjection(metaArg.id, { kind: "1d", mode: "skyline", axis: 1, plane: planeReq }),
      ])
        .then(([px, py]) => {
          if (seq !== edgeProjReqSeqRef.current || !controllerRef.current) {
            return;
          }
          const maxOf = (arr: Float32Array) => {
            let m = 0;
            for (const v of arr) {
              const a = Math.abs(v);
              if (a > m && Number.isFinite(a)) {
                m = a;
              }
            }
            return m || 1;
          };
          const mx = maxOf(px.data);
          const my = maxOf(py.data);
          controllerRef.current.traces.setTrace("proj-x", {
            axis: "x",
            data: px.data,
            color: CANVAS_THEMES[canvasThemeOf(store.getState())].projection,
            orientation: "horizontal",
            along: "camera-x",
            valueRange: [-mx * 6.0, mx * 1.15],
            lineWidth: 1.25,
          });
          controllerRef.current.traces.setTrace("proj-y", {
            axis: "y",
            data: py.data,
            color: CANVAS_THEMES[canvasThemeOf(store.getState())].projection,
            orientation: "vertical",
            along: "camera-y",
            valueRange: [-my * 0.15, my * 6.5],
            lineWidth: 1.25,
          });
          edgeProjDataRef.current = { top: px.data, left: py.data };
        })
        .catch((e) => {
          if (seq === edgeProjReqSeqRef.current) {
            flash(`Projection: ${errorText(e)}`);
          }
        });
    },
    [provider, flash, store],
  );

  // Plane selection changes from keys or other store writers: show them (and keep
  // peaks + optional edge projections in sync without triggering a React commit).
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.plane === prev.plane) {
          return;
        }
        const m = activeSpectrum(s);
        syncPeakLayer(peakSessionRef.current, s.plane, m);
        if (edgeProjectionsOnRef.current) {
          syncEdgeProjections(true, s.plane, m);
        }
        const shown = shownRef.current;
        if (!shown || shown.id !== s.activeId || prev.activeId !== s.activeId) {
          return;
        }
        if (!samePlane(shown.sel, s.plane)) {
          void showSelection(s.plane);
        }
      }),
    [store, showSelection, syncPeakLayer, syncEdgeProjections],
  );

  /** Steps the plane by whole points along the first (`z`) or second (`a`) axis not shown (one store write). */
  const stepPlane = useCallback(
    (which: "z" | "a", steps: number) => {
      const s = store.getState();
      const meta = activeSpectrum(s);
      const axis = hiddenAxes(s.plane)[which === "z" ? 0 : 1]!;
      if (!meta || (meta.axes[axis]?.size ?? 1) <= 1) {
        flash(`${meta?.path ?? "This spectrum"} has no ${which.toUpperCase()} planes`);
        return;
      }
      flash("");
      s.actions.selectPlane(stepped(meta, s.plane, axis, steps));
    },
    [store, flash],
  );

  // P2-04: Toggleable 1D edge projections rendered inside Trace1DRenderer.
  useEffect(() => {
    edgeProjectionsOnRef.current = edgeProjectionsOn;
    syncEdgeProjections(edgeProjectionsOn, store.getState().plane, activeMeta);
  }, [edgeProjectionsOn, activeMeta, store, syncEdgeProjections, canvas]);

  // Keep PeakLayer synchronized with the cold PeakSession and active spectrum.
  useEffect(() => {
    syncPeakLayer(peakSession, store.getState().plane, activeMeta);
  }, [peakSession, activeMeta, store, syncPeakLayer]);

  // Wire hot-path controller callbacks to cold peak-session updates.
  peakCallbacksRef.current = {
    insert: (pt) => {
      const s = store.getState();
      const m = activeSpectrum(s);
      if (!m) {
        return;
      }
      const coords = planeIndices(s.plane);
      coords[s.plane.xAxis] = pt.x;
      coords[s.plane.yAxis] = pt.y;
      void provider
        .centerPeak(m.id, { coords, searchRadius: 2 })
        .then((centered) => {
          setPeakSession((prev) => {
            const base = prev.table ?? createEmptyPeakTable(m);
            const next = addPeakToTable(base, centered);
            return commitPeakEdit(prev, next, next.rows.length - 1);
          });
          setPeaksOpen(true);
        })
        .catch((e) => flash(`Peak insert: ${errorText(e)}`));
    },
    move: (layerIdx, pt) => {
      const rowIdx = peakRowMapRef.current[layerIdx];
      const s = store.getState();
      const m = activeSpectrum(s);
      if (rowIdx === undefined || !m) {
        return;
      }
      const coords = planeIndices(s.plane);
      coords[s.plane.xAxis] = pt.x;
      coords[s.plane.yAxis] = pt.y;
      void provider
        .centerPeak(m.id, { coords, searchRadius: 2 })
        .then((centered) => {
          setPeakSession((prev) => {
            if (!prev.table) {
              return prev;
            }
            return commitPeakEdit(prev, movePeakInTable(prev.table, rowIdx, centered), rowIdx);
          });
        })
        .catch((e) => flash(`Peak move: ${errorText(e)}`));
    },
    del: (layerIdx) => {
      const rowIdx = peakRowMapRef.current[layerIdx];
      if (rowIdx === undefined) {
        return;
      }
      setPeakSession((prev) => {
        if (!prev.table) {
          return prev;
        }
        return commitPeakEdit(prev, deletePeakFromTable(prev.table, rowIdx), Math.max(0, rowIdx - 1));
      });
    },
    select: (layerIdx) => {
      const rowIdx = peakRowMapRef.current[layerIdx];
      if (rowIdx !== undefined) {
        setPeakSession((prev) => ({ ...prev, selectedRow: rowIdx }));
      }
    },
    toggleLabels: () => {
      setPeakSession((prev) => ({ ...prev, showLabels: !prev.showLabels }));
    },
  };

  // A peak table that came back with the workspace may have been rewritten meanwhile.
  useEffect(() => {
    const { path, dirty } = peakSessionRef.current;
    if (path && !dirty) {
      void provider
        .readGdbTable(path)
        .then((table) => setPeakSession((prev) => (prev.path === path && !prev.dirty ? { ...prev, table } : prev)))
        .catch(() => undefined);
    }
  }, [provider, setPeakSession]);

  // A replaced file (job output, external nmrPipe run) reloads the view and keeps the camera.
  useEffect(
    () =>
      provider.subscribeFileChanges((ev) => {
        const id = store.getState().activeId;
        if (id && ev.spectrumIds.includes(id)) {
          stepperRef.current?.invalidate(id);
          // 2D Settings ▸ Auto Read off: the file is read again only on `r`.
          if (store.getState().display.settings2D.autoRead) {
            reload();
          } else {
            flash("The file changed on disk; Read (r) shows it (2D Settings ▸ Auto Read is off)");
          }
        }
        const tabPath = peakSessionRef.current.path;
        if (tabPath && (ev.path === tabPath || ev.path.endsWith(`/${tabPath}`))) {
          if (peakSessionRef.current.dirty) {
            setPeakSession((prev) => ({ ...prev, externalConflict: true }));
          } else {
            void provider
              .readGdbTable(tabPath)
              .then((table) => setPeakSession((prev) => ({ ...prev, table, dirty: false, externalConflict: false })))
              .catch(() => undefined);
          }
        }
      }),
    [provider, store, reload, flash, setPeakSession],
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
      flash("No script chosen: open one in the script editor");
      return;
    }
    if (hasScriptEdits(store, path)) {
      flash(`${path} has unsaved edits: save or execute it in the script editor`);
      openEditor();
      return;
    }
    // The form of this script: a changed one is written first, as the panel's button does.
    const form = tools.procForm.get();
    if (form && samePath(form.script() ?? "", path)) {
      if (form.touched() && !store.getState().layout.leftPanel.open) {
        store.getState().actions.setLayout({ leftPanel: { open: true } });
        flash("The processing form has changes its script does not hold: Execute Script in the panel writes them first");
        return;
      }
      if (form.execute()) {
        return;
      }
      if (form.touched()) {
        flash("The processing form has changes its script does not hold, and is busy: execute again when it is done");
        return;
      }
    }
    void tools.runJob(path, { scriptPath: path });
  }, [store, tools, flash, openEditor]);

  // ---- P1-25: nmrDraw's 1D, File and Proc menu commands ----

  /** Where a key acts: the plane point under the pointer, else the last slice point, else the view centre. */
  const actionPoint = useCallback((): { x: number; y: number } | null => {
    return cursorRef.current ?? slicePointRef.current ?? controllerRef.current?.viewCenter() ?? null;
  }, []);

  /** Point indices of every physical axis at a plot point, inside the data. */
  const coordsAt = useCallback((meta: SpectrumMetadata, sel: PlaneSelection, point: { x: number; y: number }) => {
    return pointCoords(sel, point).map((c, i) => Math.min(Math.max(0, c), Math.max(0, (meta.axes[i]?.size ?? 1) - 1)));
  }, []);

  /** Shows the 1D file at `path` (a processed vector) in place of `slice`. */
  const showProcessed = useCallback(
    async (slice: Slice, path: string, by: string) => {
      const c = controllerRef.current;
      const meta = activeSpectrum(store.getState());
      if (!c || !meta) {
        return;
      }
      const out = await provider.openSpectrum(path);
      try {
        const frame = await provider.fetchSlice1D(out.id, { axis: 0, coords: [0, 0, 0, 0], complex: true });
        const ax = out.axes[0];
        if (!ax) {
          throw new Error(`${path} has no X axis`);
        }
        const source = { path, axis: 0, coords: [0, 0, 0, 0] };
        if (c.showsVector) {
          c.showProcessedVector(ax, frame, { source, ...(slice.raw && { raw: slice.raw }), processedBy: by });
          return;
        }
        const plane = meta.axes[phaseDim(store, slice.axis)];
        // nmrDraw draws a processed FID row on the plot's point axis; spex
        // registers it by ppm when both it and the plot are spectra.
        const registered = ax.domain === "freq" && plane?.domain === "freq";
        c.slices.setSlice(slice.axis, slice.at, frame, ax, {
          source,
          ...(slice.raw && { raw: slice.raw }),
          pointAxis: !registered,
          processedBy: by,
        });
      } finally {
        if (!(out.id in store.getState().spectra)) {
          await provider.closeSpectrum(out.id).catch(() => {});
        }
      }
    },
    [provider, store],
  );

  /** Auto-Process 1D (`p`): the picked row or column through `proc1d.com`, shown in its place. */
  const autoProcess1D = useCallback(async () => {
    const c = controllerRef.current;
    const slice = c?.slices.activeSlice;
    if (!c || !slice?.raw) {
      flash("Auto-Process 1D: show a 1D slice first (h or v, then click a row or column)");
      return;
    }
    // nmrDraw's `set XP0 … AP1` lines: the phasing row's values on its axis.
    const phase = store.getState().nmrdraw.phase;
    const p0 = [0, 0, 0, 0];
    const p1 = [0, 0, 0, 0];
    const ps = c.slices.ps(phase);
    if (ps) {
      const dim = phaseDim(store, phase.axis);
      p0[dim] = ps.p0;
      p1[dim] = ps.p1;
    }
    try {
      const job = await provider.proc1d({ input: slice.raw.path, axis: slice.raw.axis, coords: slice.raw.coords, p0, p1 });
      const last = await tools.runJob("Auto-Process 1D", { text: job.text, cwd: job.cwd }, { showLog: false });
      if (last?.kind !== "finished" || last.exitCode !== 0) {
        flash("Auto-Process 1D failed: see the Job log");
        return;
      }
      await showProcessed(slice, job.output, "proc1d.com");
      flash(`Auto-Process 1D: ${job.macroPath}`);
    } catch (e) {
      flash(`Auto-Process 1D: ${errorText(e)}`);
    }
  }, [provider, store, tools, flash, showProcessed]);

  /** NMRPipe Command (`N`) ▸ Execute: one `nmrPipe -fn` stage on the active slice, shown in its place. */
  const runNmrPipeCommand = useCallback(
    async (command: string) => {
      const slice = controllerRef.current?.slices.activeSlice;
      if (!slice?.source) {
        setNmrPipeCmd({ busy: false, error: "Show a 1D slice first (h or v, then click a row or column)" });
        return;
      }
      let step;
      let text;
      try {
        step = parseNmrPipeCommand(command);
        text = buildTrialScript({ input: CMD_INPUT, output: CMD_OUTPUT, steps: [step] });
      } catch (e) {
        setNmrPipeCmd({ busy: false, error: errorText(e) });
        return;
      }
      setNmrPipeCmd({ busy: true, error: null });
      try {
        const dir = dirname(slice.source.path);
        await provider.extract({
          input: slice.source.path,
          output: joinPath(dir, CMD_INPUT),
          axes: [slice.source.axis],
          coords: slice.source.coords,
        });
        const label = step.args ? `${step.fn} ${step.args}` : step.fn;
        const last = await tools.runJob(`NMRPipe Command: ${label}`, { text, cwd: dir || "." }, { showLog: false });
        if (last?.kind !== "finished" || last.exitCode !== 0) {
          setNmrPipeCmd({ busy: false, error: `${label} failed: see the Job log` });
          return;
        }
        await showProcessed(slice, joinPath(dir, CMD_OUTPUT), label);
        setNmrPipeCmd({ busy: false, error: null });
      } catch (e) {
        setNmrPipeCmd({ busy: false, error: errorText(e) });
      }
    },
    [provider, tools, showProcessed],
  );

  /** 1D Z-Axis / A-Axis (`Z`, `A`): the vector through the data at the pointer along a hidden axis. */
  const axisVector = useCallback(
    async (which: "z" | "a") => {
      const s = store.getState();
      const meta = activeSpectrum(s);
      const c = controllerRef.current;
      const point = actionPoint();
      if (!meta || !c || !point) {
        return;
      }
      const name = which.toUpperCase();
      const axis = hiddenAxes(s.plane, meta.dims)[which === "z" ? 0 : 1];
      if (axis === undefined) {
        flash(`1D ${name}-Axis: ${meta.dims}D data has no ${name} axis`);
        return;
      }
      try {
        const coords = coordsAt(meta, s.plane, point);
        const frame = await provider.fetchSlice1D(meta.id, { axis, coords, complex: false });
        c.slices.setVector(which, point, frame.data);
      } catch (e) {
        flash(`1D ${name}-Axis: ${errorText(e)}`);
      }
    },
    [provider, store, flash, actionPoint, coordsAt],
  );

  /** Extract 2D (`H`, `V`, `G`, `U`, `Y`): the plane through the pointer to `ext.dat`, then open it. */
  const extract2D = useCallback(
    async (kind: ExtractKind) => {
      const s = store.getState();
      const meta = activeSpectrum(s);
      if (!meta) {
        return;
      }
      try {
        const axes = extractAxes(kind, s.plane, meta.dims);
        const coords = coordsAt(meta, s.plane, actionPoint() ?? { x: 0, y: 0 });
        const output = joinPath(dirname(meta.path), EXTRACT_OUTPUT);
        const w = await provider.extract({ input: meta.path, output, axes, coords });
        open(output);
        flash(`Extract 2D ${kind}: ${w.path} (${w.width}x${w.height})`);
      } catch (e) {
        flash(`Extract 2D ${kind}: ${errorText(e)}`);
      }
    },
    [provider, store, flash, actionPoint, coordsAt, open],
  );

  /** Parameters (`q`): the header block, appended to the Information window. */
  const showParameters = useCallback(async () => {
    const meta = activeSpectrum(store.getState());
    if (!meta) {
      flash("Parameters: no spectrum open");
      return;
    }
    try {
      const block = parametersText(dirname(meta.path) || ".", meta.path, await provider.headerText(meta.id));
      setInfo((t) => (t ? `${t}\n${block}` : block));
    } catch (e) {
      flash(`Parameters: ${errorText(e)}`);
    }
  }, [provider, store, flash]);

  /** Write (`w`): asks where to write the active 1D slice, or the plane shown. */
  const openWrite = useCallback(() => {
    const meta = activeSpectrum(store.getState());
    if (!meta) {
      flash("Write: no spectrum open");
      return;
    }
    const slice = controllerRef.current?.slices.activeSlice;
    const dir = dirname(meta.path);
    setWriteDialog(
      slice?.source
        ? { what: "the 1D slice", path: joinPath(dir, "slice.ft1"), busy: false, error: null }
        : { what: "the 2D plane", path: joinPath(dir, "plane.ft2"), busy: false, error: null },
    );
  }, [store, flash]);

  const writeTo = useCallback(
    async (output: string) => {
      const s = store.getState();
      const meta = activeSpectrum(s);
      if (!meta) {
        return;
      }
      const slice = controllerRef.current?.slices.activeSlice;
      const sel = s.plane;
      const req = slice?.source
        ? { input: slice.source.path, output, axes: [slice.source.axis], coords: slice.source.coords }
        : { input: meta.path, output, axes: meta.dims < 2 ? [0] : [sel.xAxis, sel.yAxis], coords: planeIndices(sel) };
      setWriteDialog((d) => d && { ...d, busy: true, error: null });
      try {
        const w = await provider.extract(req);
        setWriteDialog(null);
        viewerRef.current?.focus({ preventScroll: true });
        flash(`Wrote ${w.path} (${w.dims}D, ${w.dims > 1 ? `${w.width}x${w.height}` : `${w.width}${w.complex ? " complex" : ""}`} points)`);
      } catch (e) {
        setWriteDialog((d) => d && { ...d, busy: false, error: errorText(e) });
      }
    },
    [provider, store, flash],
  );

  const setMouseMode = useCallback((mode: MouseMode) => void controllerRef.current?.setMouseMode(mode), []);

  /** Estimate Noise (`T`): First = 6 × the noise; reports both. */
  const estimateNoise = useCallback(() => {
    const c = controllerRef.current;
    const noise = c?.estimateNoise() ?? null;
    const first = store.getState().contour.levels?.fhi;
    flash(
      noise === null || first === undefined
        ? "Estimate Noise: no noise estimate for this plane"
        : `Estimate Noise: noise ${formatLevel(noise)}, First ${formatLevel(first)}`,
    );
  }, [store, flash]);
  const contourSource = useMemo<ContourSource>(
    () => ({
      get: () => store.getState().contour,
      subscribe: (listener) => store.subscribe((s, prev) => s.contour !== prev.contour && listener()),
      preview: (levels) => controllerRef.current?.previewContour(levels),
      setLevels: (levels) => store.getState().actions.setContourLevels(levels),
      setSigns: (signs) => store.getState().actions.setContourSigns(signs),
    }),
    [store],
  );
  const previewPlane = useCallback((sel: PlaneSelection) => void showSelection(sel), [showSelection]);
  const placeCursor = useCallback((x: number, y: number) => controllerRef.current?.placeCursor(x, y), []);
  const shownPoints = useCallback(() => controllerRef.current?.planeSize?.nx ?? null, []);

  const commands = useMemo(() => {
    const table: Partial<Record<MenuCommand, () => void>> = {
      drawContours: () => store.getState().actions.setDrawMode("contour"),
      drawPixmap: () => store.getState().actions.setDrawMode("pixmap"),
      dotPlot: () => store.getState().actions.setDrawMode("dot"),
      drawBoth: () => store.getState().actions.setDrawMode("both"),
      fullView: () => controllerRef.current?.fullView(),
      zoomBack: () => controllerRef.current?.back(),
      contourUp: () => controllerRef.current?.stepContour(1),
      contourDown: () => controllerRef.current?.stepContour(-1),
      estimateNoise,
      units: () => store.getState().actions.cycleAxisUnits(),
      lightTheme: () => store.getState().actions.setTheme(store.getState().theme === "light" ? "dark" : "light"),
      lightCanvas: () => store.getState().actions.toggleCanvas(),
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
      slice1DLocation: () => setMouseMode("location1D"),
      slice1DZoom: () => setMouseMode("zoom1D"),
      peakEdit: () => {
        setMouseMode("peakEdit");
        setPeakEditMode(true);
        setPeaksOpen(true);
      },
      peakPick: () => {
        setMouseMode("peakEdit");
        setPeakEditMode(true);
        setPeaksOpen(true);
      },
      peakDetection: () => setPeaksOpen(true),
      drawLabels: () => setPeakSession((prev) => ({ ...prev, showPeaks: true, showLabels: true })),
      eraseLabels: () => setPeakSession((prev) => ({ ...prev, showLabels: false })),
      peakMarks: () => setPeakSession((prev) => ({ ...prev, showPeaks: !prev.showPeaks })),
      settings2D: () => setSettingsWindow((w) => (w === "settings2D" ? null : "settings2D")),
      settings1D: () => setSettingsWindow((w) => (w === "settings1D" ? null : "settings1D")),
      limits2D: () => setSettingsWindow((w) => (w === "limits2D" ? null : "limits2D")),
      delete1D: () => {
        // Delete 1D: every slice, appended ones and Z/A vectors included. A 1D file's own trace stays.
        controllerRef.current?.slices.clearSlices();
        controllerRef.current?.slices.clearTrial();
        controllerRef.current?.drawVector();
        slicePointRef.current = null;
      },
      planeNextZ: () => stepPlane("z", 1),
      planePrevZ: () => stepPlane("z", -1),
      planeNextA: () => stepPlane("a", 1),
      planePrevA: () => stepPlane("a", -1),
      phaseSettings: () => setPhaseOpen((o) => !o),
      // nmrDraw: in a 1D mode, a left click on the border below the plot (beside it for a column).
      phasePivot: () => {
        setPhaseOpen(true);
        if (!["sliceH", "sliceV", "sliceBoth"].includes(controllerRef.current?.mouseMode ?? "")) {
          setMouseMode("sliceH");
        }
        flash("Phase pivot: left-click the border below the plot (beside it for a column), or drag the pivot");
      },
      autoProcess1D: () => void autoProcess1D(),
      trial1D: () => toggleTool("trial"),
      nmrPipeCommand: () => setNmrPipeCmd((w) => w ?? { busy: false, error: null }),
      append1D: () => {
        const kept = controllerRef.current?.slices.append() ?? 0;
        if (kept && controllerRef.current?.showsVector) {
          // The only vector of a 1D file: its own trace is the next one.
          controllerRef.current.drawVector();
          flash("Append 1D: kept the trace shown");
          return;
        }
        flash(kept ? `Append 1D: kept ${kept} slice${kept > 1 ? "s" : ""}; pick the next one` : "Append 1D: no 1D slice is shown");
      },
      slice1DZ: () => void axisVector("z"),
      slice1DA: () => void axisVector("a"),
      extract2DH: () => void extract2D(EXTRACT_COMMANDS.extract2DH),
      extract2DV: () => void extract2D(EXTRACT_COMMANDS.extract2DV),
      extract2DHA: () => void extract2D(EXTRACT_COMMANDS.extract2DHA),
      extract2DVA: () => void extract2D(EXTRACT_COMMANDS.extract2DVA),
      extract2DZA: () => void extract2D(EXTRACT_COMMANDS.extract2DZA),
      parameters: () => void showParameters(),
      infoWindow: () => setInfo((t) => t ?? ""),
      help: () => setShortcutsOpen((open) => !open),
      write: openWrite,
      previousData: () => {
        if (previousRef.current) {
          open(previousRef.current);
        } else {
          flash("Previous Data: no other file has been shown");
        }
      },
      calibrateAxis: () => setCalibrateOpen(true),
      hardCopyPlot: () => {
        const controller = controllerRef.current;
        const plot = controller?.vectorExport();
        if (plot) {
          setExportProjSnapshot(undefined);
          setExportScene(plot);
          return;
        }
        const m = activeSpectrum(store.getState());
        const frame = controller?.currentFrame;
        if (!controller || !m || !frame || !controller.camera.calibration) {
          flash("Print/Export: open a spectrum first");
          return;
        }
        const style = controller.pane.contour.getStyle();
        const levels = controller.pane.contour.getLevels();
        const cal = controller.camera.calibration;
        const sel = store.getState().plane;
        setExportProjSnapshot(edgeProjectionsOnRef.current ? edgeProjDataRef.current : undefined);
        setExportScene({
          view: { ...controller.camera.view },
          calibration: cal,
          axisLabels: [m.axes[sel.xAxis]?.label ?? "X", m.axes[sel.yAxis]?.label ?? "Y"],
          axisUnits: controller.hud.getUnits(),
          layers: [
            {
              id: m.id,
              plane: frame,
              calibration: cal,
              levels,
              positiveRamp: style.positiveRamp,
              negativeRamp: style.negativeRamp,
              opacity: style.opacity,
            },
          ],
          peaks: controller.pane.peaks.getExportPeaks(controller.camera),
        });
      },
      edgeProjections: () => setEdgeProjectionsOn((v) => !v),
      shellCommand: () => flash(`!) Shell Command: ${SHELL_TOOLTIP}`),
      macroEdit: () => {
        if (store.getState().layout.editor.docked) {
          toggleTool("script");
        } else {
          setEditorWindow((open) => !open);
        }
      },
      cancel: () => controllerRef.current?.cancelDrag(),
      read: reload,
      selectFile: () => setOpenDialog(true),
      toggleDock: () => {
        const { open, tab } = store.getState().layout.dock;
        if (open) {
          store.getState().actions.setLayout({ dock: { open: false } });
        } else if (tab === "script") {
          dockEditor();
        } else {
          openTool(tab);
        }
      },
      colors2D: () => {
        setColorsOpen(true);
        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>('[name="positiveRamp.origin.H"]')?.focus());
      },
      procPanel: () => {
        const { leftPanel } = store.getState().layout;
        store.getState().actions.setLayout({ leftPanel: { open: !leftPanel.open } });
      },
      executeScript,
      cancelJob: () => jobs.cancel(),
      about: () => setAboutWindow(true),
      planeXY: () => store.getState().actions.selectPlane(PLANE_AXES.xy),
      planeXZ: () => store.getState().actions.selectPlane(PLANE_AXES.xz),
      planeYZ: () => store.getState().actions.selectPlane(PLANE_AXES.yz),
    };
    if (onConvert) {
      table.convert = onConvert;
    }
    if (provider.quit) {
      table.quit = () => void provider.quit?.();
    }
    if (provider.showLogFile) {
      table.showLogFile = () => void provider.showLogFile?.().catch((e) => flash(errorText(e)));
    }
    if (hasNmrPipeFolder(provider)) {
      table.nmrPipeFolder = () => setFolderWindow(true);
    }
    return table;
  }, [
    store,
    provider,
    jobs,
    setPeakSession,
    reload,
    open,
    stepPlane,
    toggleTool,
    setEditorWindow,
    executeScript,
    onConvert,
    setMouseMode,
    estimateNoise,
    flash,
    autoProcess1D,
    axisVector,
    extract2D,
    showParameters,
    openWrite,
    openTool,
    dockEditor,
  ]);

  const limits = useLimits();

  /** Runs a command; one without a handler reports that it is not available yet. */
  const dispatch = useCallback(
    (command: MenuCommand, label: string) => {
      const run = commands[command];
      if (rootRef.current) {
        rootRef.current.dataset.lastCommand = command;
      }
      const why = vectorCommandLimit(command, activeSpectrum(store.getState())) ?? commandLimit(command, limits);
      if (why) {
        flash(why);
      } else if (run) {
        flash("");
        run();
      } else {
        flash(`${label}: not available yet`);
      }
    },
    [commands, flash, limits, store],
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
      if (!binding || hiddenCommands?.has(binding.action)) {
        return;
      }
      event.preventDefault();
      dispatch(binding.action, binding.label);
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [keymap, dispatch, hiddenCommands]);

  // The job log's elements live in the dock and the status bar.
  useEffect(() => {
    jobs.log.attach({
      pre: logRef.current,
      status: logStatusRef.current,
      brief: jobStatusRef.current,
      badge: jobBadgeRef.current,
      bar: jobBarRef.current,
    });
    return () => jobs.log.attach({});
  }, [jobs]);

  /** Menu state, read when a menu opens (not per frame). */
  const available = (command: MenuCommand): Availability => {
    const why = vectorCommandLimit(command, activeSpectrum(store.getState())) ?? commandLimit(command, limits);
    if (why) {
      return { reason: why };
    }
    switch (command) {
      case "executeScript":
        return !!store.getState().nmrdraw.comPath;
      case "cancelJob":
        return jobs.active;
      case "planeXY":
      case "planeXZ":
      case "planeYZ":
        return planeChoices(activeSpectrum(store.getState()))[PLANE_MENU[command]];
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
      case "dotPlot":
        return drawMode === "dot";
      case "drawBoth":
        return drawMode === "both";
      case "toggleAspectLock":
        return aspectLock;
      case "lightTheme":
        return theme === "light";
      case "lightCanvas":
        return canvas === "light";
      case "edgeProjections":
        return edgeProjectionsOn;
      case "phaseSettings":
        return phaseOpen;
      case "mouseZoom2D":
        return mode === "zoom";
      case "mouseLocation2D":
        return mode === "location";
      case "mouseExit":
        return mode === "none";
      case "slice1DHorizontal":
        return mode === "sliceH";
      case "slice1DVertical":
        return mode === "sliceV";
      case "slice1DBoth":
        return mode === "sliceBoth";
      case "slice1DLocation":
        return mode === "location1D";
      case "slice1DZoom":
        return mode === "zoom1D";
      case "peakEdit":
        return mode === "peakEdit";
      case "planeXY":
      case "planeXZ":
      case "planeYZ":
        return planeChoiceOf(store.getState().plane) === PLANE_MENU[command];
      default:
        return false;
    }
  };

  const runMenuCommand = (command: MenuCommand) => {
    // Keys go to the plot again, unless the command focuses something of its own.
    viewerRef.current?.focus({ preventScroll: true });
    dispatch(command, command);
  };

  // nmrDraw takes keys while the pointer is over the graphics area. Around
  // spex may be a page of another application: moving the pointer takes the
  // focus from nothing there, a click does.
  const focusViewer = (event: PointerEvent<HTMLDivElement>) => {
    const active = document.activeElement;
    if (isEditableTarget(active) || active?.closest('.cm-editor, [role="menu"], [role="dialog"], [role="separator"]')) {
      return;
    }
    if (event.type === "pointerenter" && focusIsElsewhere(rootRef.current)) {
      return;
    }
    viewerRef.current?.focus({ preventScroll: true });
  };

  /**
   * A button of the toolbar or the processing panel was clicked: the keys go to the plot
   * again. Update and Execute even switch themselves off, which would leave
   * the focus nowhere. Pressed from the keyboard, a button keeps it.
   */
  const afterPanelClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.detail > 0 && (event.target as Element).closest("button")) {
      viewerRef.current?.focus({ preventScroll: true });
    }
  };

  /** Closes a window and gives the keys back to the plot. */
  const closeWindow = (close: () => void) => {
    close();
    viewerRef.current?.focus({ preventScroll: true });
  };

  const meta = status.kind === "ready" ? status.meta : null;
  /** A 1D file is shown: the windows and fields of planes and peaks have nothing to act on. */
  const oneD = isVector(activeMeta);
  const describe = (m: SpectrumMetadata) => {
    const [head, tail] = splitPath(m.path);
    const sizes = m.axes.map((a) => `${a.label} ${axisPoints(a)}`).join(" × ");
    const whole = `${m.path}: ${sizes}`;
    return (
      <>
        <span style={PATH_TEXT.head} title={whole}>
          {head}
        </span>
        <span style={PATH_TEXT.tail} title={whole}>{`${tail}: ${sizes}`}</span>
      </>
    );
  };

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
        {...(hiddenCommands ? { hidden: hiddenCommands } : {})}
        checked={checked}
        dispatch={runMenuCommand}
        recentFiles={recentFiles}
        onOpenRecent={openFile}
        {...(workspaceNav ? {} : { title: <SpectrumTitle store={store} /> })}
      />
      {workspaceNav && <TabRow nav={workspaceNav} title={<SpectrumTitle store={store} />} />}

      <div style={styles.panelKeys} onClick={afterPanelClick}>
        <CommandRow store={store} previewPlane={previewPlane} placeCursor={placeCursor} shownPoints={shownPoints} cursorSink={cursorSlot}>
          <ContourToolbar
            source={contourSource}
            onEstimateNoise={estimateNoise}
            keyHint={keyHint}
            display={
              <button
                type="button"
                aria-expanded={colorsOpen}
                onClick={() => setColorsOpen((open) => !open)}
                title={oneD ? NEEDS_PLANE : keyHint("Contour and PixMap colours: Draw ▸ 2D Colors…", "colors2D")}
              >
                Colours…
              </button>
            }
            why={oneD ? NEEDS_PLANE : null}
          />
          {!(["fullView", "lightCanvas", "edgeProjections"] as const).every((c) => hiddenCommands?.has(c)) && (
            <ToolbarGroup label="View">
              {!hiddenCommands?.has("fullView") && (
                <button type="button" onClick={commands.fullView} title={keyHint("Show the whole plot", "fullView")}>
                  Full
                </button>
              )}
              {!hiddenCommands?.has("lightCanvas") && <CanvasToggle />}
              {!hiddenCommands?.has("edgeProjections") && (
                <ToolbarToggle
                  label="Projections"
                  name="Edge projections"
                  title={oneD ? NEEDS_PLANE : "Edge projections (Draw ▸ Edge projections)"}
                  on={edgeProjectionsOn}
                  disabled={oneD}
                  onClick={() => setEdgeProjectionsOn((on) => !on)}
                />
              )}
            </ToolbarGroup>
          )}
        </CommandRow>
      </div>

      <PhasingRow tools={tools} open={phaseOpen} onClose={() => setPhaseOpen(false)} />

      <div style={styles.middle}>
        <div style={styles.panelKeys} onClick={afterPanelClick}>
          <LeftPanel layout={layout.leftPanel} setLayout={actions.setLayout}>
            <ProcPanel
              tools={tools}
              onOpen={openFile}
              onEditScript={openEditor}
              onCompare={(path, beside) => {
                openFile(path);
                setCompare(beside);
              }}
              {...(onOpenStrips ? { onOpenStrips } : {})}
            />
          </LeftPanel>
        </div>
        <div style={styles.plotArea}>
          {openDialog && (
            <OpenDialog
              initialPath={meta?.path ?? initialPath ?? ""}
              recentFiles={recentFiles}
              busy={status.kind === "loading"}
              pickPath={provider.pickPath ? (start) => provider.pickPath!({ directory: false, start }) : undefined}
              chooser={provider}
              onOpen={openFile}
              onClose={() => {
                setOpenDialog(false);
                viewerRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {colorsOpen && !oneD && <Colors2DWindow store={store} controller={getController} onClose={() => closeWindow(() => setColorsOpen(false))} />}
          {settingsWindow === "settings2D" && <Settings2DWindow store={store} onClose={() => closeWindow(() => setSettingsWindow(null))} />}
          {settingsWindow === "settings1D" && <Settings1DWindow store={store} onClose={() => closeWindow(() => setSettingsWindow(null))} />}
          {settingsWindow === "limits2D" && (
            <Limits2DWindow store={store} controller={getController} onClose={() => closeWindow(() => setSettingsWindow(null))} />
          )}
          {info !== null && (
            <InfoWindow
              text={info}
              onClear={() => setInfo("")}
              onClose={() => {
                setInfo(null);
                viewerRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {shortcutsOpen && (
            <ShortcutsWindow
              mode={keymapMode}
              works={(action) => action in commands && action !== "shellCommand" && !hiddenCommands?.has(action) && !commandLimit(action, limits)}
              mouseRef={(el) => {
                shortcutsMouseRef.current = el;
                if (el) {
                  el.textContent = hintRef.current?.title ?? "";
                }
              }}
              onClose={() => closeWindow(() => setShortcutsOpen(false))}
            />
          )}
          {nmrPipeCmd && (
            <NmrPipeCommandWindow
              busy={nmrPipeCmd.busy}
              error={nmrPipeCmd.error}
              onExecute={(command) => void runNmrPipeCommand(command)}
              onClose={() => {
                setNmrPipeCmd(null);
                viewerRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {folderWindow && hasNmrPipeFolder(provider) && (
            <NmrPipeFolderWindow
              provider={provider}
              onChanged={() => {
                tools.procForm.get()?.nmrPipeChanged();
                setNmrPipeChanges((n) => n + 1);
              }}
              onClose={() => closeWindow(() => setFolderWindow(false))}
            />
          )}
          {aboutWindow && <AboutWindow provider={provider} onClose={() => closeWindow(() => setAboutWindow(false))} />}
          {editorWindow && !layout.editor.docked && (
            <Frame label="Script" testId="spex-script-window" onClose={() => closeWindow(() => setEditorWindow(false))} style={styles.editorWindow} behind>
              <MacroEditor
                tools={tools}
                docked={false}
                nmrPipe={nmrPipeChanges}
                onMove={dockEditor}
                onClose={() => closeWindow(() => setEditorWindow(false))}
              />
            </Frame>
          )}
          {writeDialog && (
            <WriteDialog
              what={writeDialog.what}
              initialPath={writeDialog.path}
              busy={writeDialog.busy}
              error={writeDialog.error}
              onWrite={(path) => void writeTo(path)}
              onClose={() => {
                setWriteDialog(null);
                viewerRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
          <div
            ref={viewerRef}
            style={{ ...styles.viewer, background: PALETTE[canvas].bg }}
            data-canvas={canvas}
            tabIndex={0}
            aria-label="Spectrum view"
            data-testid="spex-viewer"
            data-spex-plot=""
            onPointerEnter={focusViewer}
            onPointerDown={focusViewer}
          >
            <canvas ref={glRef} data-testid="spex-plane-canvas" data-state="idle" style={styles.gl} />
            <canvas ref={hudRef} data-testid="spex-hud-canvas" style={styles.hud} />
            <PeaksPanel
              open={peaksOpen && !oneD}
              onClose={() => {
                setPeaksOpen(false);
                viewerRef.current?.focus({ preventScroll: true });
              }}
              provider={provider}
              meta={meta}
              session={peakSession}
              peakEditMode={peakEditMode}
              onTogglePeakEditMode={() => {
                const next = !peakEditMode;
                setPeakEditMode(next);
                setMouseMode(next ? "peakEdit" : "none");
              }}
              onPick={async ({ hi, pickNegative, minSepX, minSepY }) => {
                if (!meta) {
                  return;
                }
                const table = await provider.pickPeaks(meta.id, {
                  hi,
                  pickNegative,
                  minSeparation: [minSepX, minSepY, 1, 1],
                });
                setPeakSession((prev) => ({
                  ...commitPeakEdit(prev, table, table.rows.length > 0 ? 0 : -1),
                  path: prev.path ?? joinPath(dirname(meta.path), "peaks.tab"),
                  showPeaks: true,
                }));
              }}
              onLoad={async (path) => {
                const unsaved = peaksUnsaved(peakSessionRef.current);
                if (unsaved && !(await confirm.ask(loadOver(path, unsaved)))) {
                  return;
                }
                const table = await provider.readGdbTable(path);
                setPeakSession((prev) => ({
                  ...prev,
                  path,
                  table,
                  dirty: false,
                  selectedRow: table.rows.length > 0 ? 0 : -1,
                  past: [],
                  future: [],
                  showPeaks: true,
                  externalConflict: false,
                }));
              }}
              onSave={async (path) => {
                if (!peakSession.table) {
                  return;
                }
                const saved = await provider.writeGdbTable(path, peakSession.table);
                setPeakSession((prev) => ({
                  ...prev,
                  path,
                  table: saved,
                  dirty: false,
                  externalConflict: false,
                }));
                flash(`Saved ${path}`);
              }}
              onSelectRow={(rowIndex) => setPeakSession((prev) => ({ ...prev, selectedRow: rowIndex }))}
              onRelabel={(rowIndex, ass) =>
                setPeakSession((prev) =>
                  prev.table ? commitPeakEdit(prev, relabelPeakInTable(prev.table, rowIndex, ass), rowIndex) : prev,
                )
              }
              onDelete={(rowIndex) =>
                setPeakSession((prev) =>
                  prev.table ? commitPeakEdit(prev, deletePeakFromTable(prev.table, rowIndex), Math.max(0, rowIndex - 1)) : prev,
                )
              }
              onUndo={() => setPeakSession(undoPeaks)}
              onRedo={() => setPeakSession(redoPeaks)}
              onToggleShowPeaks={(show) => setPeakSession((prev) => ({ ...prev, showPeaks: show }))}
              onToggleShowLabels={(show) => setPeakSession((prev) => ({ ...prev, showLabels: show }))}
              onResolveConflict={(action) => {
                if (action === "keep") {
                  setPeakSession((prev) => ({ ...prev, externalConflict: false }));
                } else if (peakSession.path) {
                  void provider.readGdbTable(peakSession.path).then((table) =>
                    setPeakSession((prev) => ({
                      ...prev,
                      table,
                      dirty: false,
                      externalConflict: false,
                    })),
                  );
                }
              }}
              onOpenCalibrate={() => setCalibrateOpen(true)}
            />
          </div>
          {confirm.dialog}
          <CalibrateDialog
            open={calibrateOpen}
            onClose={() => {
              setCalibrateOpen(false);
              viewerRef.current?.focus({ preventScroll: true });
            }}
            meta={meta}
            referencePeak={
              parsePeakRows(peakSession.table, meta).find((r) => r.rowIndex === peakSession.selectedRow) ?? null
            }
            onApply={async (shifts) => {
              if (!meta) {
                throw new Error("No open spectrum");
              }
              const resp = await provider.calibrateSpectrum(meta.id, { shifts });
              store.getState().actions.openSpectrum(resp.metadata);
              reload();
              flash(`Calibrated: ${resp.sethdrCommand}`);
              return resp;
            }}
          />
          <ExportDialog
            open={exportScene !== null}
            onClose={() => {
              setExportScene(null);
              viewerRef.current?.focus({ preventScroll: true });
            }}
            baseScene={exportScene}
            availableProjections={exportProjSnapshot}
          />
          {compare && (
            <ComparePane
              key={compare}
              path={compare}
              provider={provider}
              store={store}
              controller={getController}
              isOpen={isSpectrumOpen}
              onClose={() => setCompare(null)}
              onView={onCompareView}
            />
          )}
        </div>
      </div>

      <Dock
        layout={layout.dock}
        setLayout={actions.setLayout}
        onSelect={(tab) => (tab === "script" ? dockEditor() : openTool(tab))}
        edge={<JobProgress barRef={jobBarRef} />}
        panels={[
          {
            id: "script",
            label: "Script",
            title: keyHint("Macro Edit", "macroEdit"),
            content:
              mounted.script && layout.editor.docked ? (
                <MacroEditor
                  tools={tools}
                  nmrPipe={nmrPipeChanges}
                  onMove={undockEditor}
                  onClose={() => closeWindow(() => closeTool("script"))}
                />
              ) : null,
          },
          {
            id: "trial",
            label: "1D trial",
            title: keyHint("Auto-Process 1D", "autoProcess1D"),
            content: mounted.trial ? <TrialPanel tools={tools} onClose={() => closeTool("trial")} /> : null,
          },
          {
            id: "log",
            label: "Job log",
            title: "Output of the last job",
            badge: <JobBadge badgeRef={jobBadgeRef} />,
            content: <JobLogPanel log={jobs.log} logRef={logRef} statusRef={logStatusRef} />,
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
        shortcuts={shortcutsOpen}
        shortcutsTitle={keyHint("Keys and mouse buttons", "help")}
        onShortcuts={() => runMenuCommand("help")}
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
  // Only listens: its children are laid out as if it were not there.
  panelKeys: { display: "contents" },
  // The plot keeps at least 240px: a tall dock or phasing row makes the page scroll rather than overlap it.
  middle: { display: "flex", flex: "1 0 240px", minHeight: 240 },
  plotArea: { position: "relative", display: "flex", flex: 1, minWidth: 0 },
  // As large as the plot. The text decides nothing about its size.
  editorWindow: { right: space.md, bottom: space.sm, maxWidth: "none", minHeight: "14rem" },
  viewer: { position: "relative", flex: 1, minWidth: 0, minHeight: 200, outline: "none", cursor: "crosshair" },
  gl: {
    position: "absolute",
    left: PLOT_MARGINS.left,
    top: PLOT_MARGINS.top,
    width: `calc(100% - ${PLOT_MARGINS.left + PLOT_MARGINS.right}px)`,
    height: `calc(100% - ${PLOT_MARGINS.top + PLOT_MARGINS.bottom}px)`,
  },
  hud: { position: "absolute", inset: 0, width: "100%", height: "100%" },
} satisfies Record<string, CSSProperties>;
