// The Zustand cold-state store (SYSTEM_ARCHITECTURE.md §5.1).
//
// Cold state only: what is open, what is shown, and the settled display
// settings. The 60 FPS path (pan, zoom, cursor, contour scroll) lives in the
// canvas engine and writes here once an interaction settles: on pointer
// release, after a wheel gesture, or per discrete key press, never per frame
// (AGENTS.md invariant 5). Components that must not re-render on those
// writes (the contour panel's fields, for example) read them through
// `store.subscribe` and update the DOM themselves.
//
// The store is created per workspace host (`createSpexStore`), never as a
// module singleton, so several embedded viewers can live on one page.

import {
  type AxisUnit,
  type ContourLevels,
  type HsvRamp,
  type PlaneDrawMode,
  type ThemeName,
  type ViewRect,
} from "@spex/canvas";
import type { SpectrumMetadata } from "@spex/protocol";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { KeymapMode } from "../keymap/bindings";
import {
  bindConversionActions,
  type ConversionActions,
  type ConversionState,
  initialConversionState,
} from "../workspaces/conversion/slice";
import {
  type Color1D,
  type DisplaySettings,
  initialDisplaySettings,
  type Settings1D,
  type Settings2D,
  settings1DSet,
  settings2DSet,
} from "./display";
import { canvasThemeOf, type ContourRamps, DEFAULT_PRESET, presetRamps, rampsOn } from "./canvas-theme";
import { BOTH_SIGNS, type ContourSigns } from "./contour";
import { initialLayout, type LayoutPatch, type LayoutSettings, layoutSet } from "./layout";
import {
  comPathSet,
  editPathSet,
  initialNmrDrawSettings,
  type NmrDrawSettings,
  type PhaseSettings,
  phaseForSpectrum,
  phaseSet,
  type TrialSettings,
  trialSet,
} from "./nmrdraw";
import { clampPositions } from "./plane-axes";
import { type AxisUnitOverrides, axisUnitsCycled, axisUnitSet, domainDefaults } from "./units";

/** Which plane of the active spectrum is shown (axis indices are physical: 0 = X). */
export interface PlaneSelection {
  xAxis: number;
  yAxis: number;
  /**
   * The position along each physical axis, used while that axis is not on
   * the plot (`plane-axes.ts`): z (and a) for an XY plane, y for XZ, x for
   * YZ. 0 where the spectrum has no such axis.
   */
  x: number;
  y: number;
  z: number;
  a: number;
}

export type PixmapLutName = "hsv" | "diverging" | "grayscale" | "classic";

export interface ContourSettings {
  /** Null until a plane has been loaded and default levels picked. */
  levels: ContourLevels | null;
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
  /** Which contours are drawn. */
  signs: ContourSigns;
}

export interface PixmapSettings {
  lut: PixmapLutName;
  /** Log scaling between the threshold (the lowest contour) and the maximum. */
  log: boolean;
  /** Full-colour intensity; null uses the plane's largest magnitude. */
  maxAbs: number | null;
  /** Absolute-value scale: both signs in the positive colours (the default for a FID). */
  abs: boolean;
}

/** How the plane is drawn; `dot` is nmrDraw's Dot Plot. */
export type DrawMode = PlaneDrawMode | "dot";

export interface SpexData {
  spectra: Record<string, SpectrumMetadata>;
  /** Ids in the order they were opened. */
  spectrumOrder: string[];
  activeId: string | null;
  plane: PlaneSelection;
  /** The settled camera window (point coordinates); null shows the full plane. */
  view: ViewRect | null;
  /** The settled 1D Scale and Offset of a 1D file, part of its view; null for nmrDraw's own height. */
  traceScale: { gain: number; offset: number } | null;
  aspectLock: boolean;
  contour: ContourSettings;
  drawMode: DrawMode;
  pixmap: PixmapSettings;
  /** Draw ▸ Units: per physical axis, null for the default (points in the time domain, ppm otherwise). */
  axisUnits: AxisUnitOverrides;
  keymapMode: KeymapMode;
  /** Most recent first, at most {@link MAX_RECENT_FILES}. */
  recentFiles: string[];
  /** NmrDrawWorkspace: phasing, `.com` script, trial chain (P1-07b). */
  nmrdraw: NmrDrawSettings;
  /** The conversion workspace's slice (`workspaces/conversion/slice.ts`). */
  conversion: ConversionState;
  /** Shell panels: sizes and open state (`state/layout.ts`). */
  layout: LayoutSettings;
  /** nmrDraw's 2D and 1D Settings windows (`state/display.ts`). */
  display: DisplaySettings;
  /** The colours of the interface, and of the plots unless `canvas` is set. */
  theme: ThemeName;
  /** The background spectra are drawn on, where the user set it apart from the theme (`canvasThemeOf`). */
  canvas: ThemeName | null;
}

export const MAX_RECENT_FILES = 10;

export const DEFAULT_PLANE: PlaneSelection = { xAxis: 0, yAxis: 1, x: 0, y: 0, z: 0, a: 0 };

/**
 * The plane a spectrum opens at, as in nmrDraw. Along a transformed axis it
 * is the middle one (Z = 4 of 8: `floor((n - 1) / 2)`). Along one in the time
 * domain it is the first, where the signal is strongest: a 3D FID, or the
 * delays of a pseudo-3D series, processed or not. X and Y get a position the
 * same way, for the YZ and XZ planes.
 */
export function initialPlane(meta: Pick<SpectrumMetadata, "axes"> | null | undefined): PlaneSelection {
  const start = (i: number) => {
    const axis = meta?.axes[i];
    return axis && axis.domain !== "time" ? Math.max(0, Math.floor((axis.size - 1) / 2)) : 0;
  };
  return { ...DEFAULT_PLANE, x: start(0), y: start(1), z: start(2), a: start(3) };
}

export function initialSpexData(overrides: Partial<SpexData> = {}): SpexData {
  return {
    spectra: {},
    spectrumOrder: [],
    activeId: null,
    plane: { ...DEFAULT_PLANE },
    view: null,
    traceScale: null,
    aspectLock: false,
    // nmrDraw's 2D Colors defaults: positive cyan to blue, negative red to yellow.
    contour: { levels: null, ...defaultRamps("dark"), signs: { ...BOTH_SIGNS } },
    drawMode: "contour",
    pixmap: { lut: "hsv", log: true, maxAbs: null, abs: false },
    axisUnits: [],
    keymapMode: "classic",
    recentFiles: [],
    nmrdraw: initialNmrDrawSettings(),
    conversion: initialConversionState(),
    layout: initialLayout(),
    display: initialDisplaySettings(),
    theme: "dark",
    canvas: null,
    ...overrides,
  };
}

// ---- reducers: pure (state, args) -> partial state ----

/** Adds or refreshes a spectrum, makes it active and records its path as recent. */
export function spectrumOpened(state: SpexData, meta: SpectrumMetadata): Partial<SpexData> {
  const known = meta.id in state.spectra;
  const switching = state.activeId !== meta.id;
  return {
    spectra: { ...state.spectra, [meta.id]: meta },
    spectrumOrder: known ? state.spectrumOrder : [...state.spectrumOrder, meta.id],
    activeId: meta.id,
    // A new spectrum starts at its opening plane, full view, with fresh levels.
    ...(switching
      ? {
          plane: initialPlane(meta),
          view: null,
          traceScale: null,
          contour: { ...state.contour, levels: null },
          ...domainDefaults(state, meta, initialPlane(meta)),
        }
      : {}),
    ...phaseForSpectrum(state, meta.path),
    ...recentFileAdded(state, meta.path),
  };
}

export function spectrumClosed(state: SpexData, id: string): Partial<SpexData> {
  if (!(id in state.spectra)) {
    return {};
  }
  const spectra = { ...state.spectra };
  delete spectra[id];
  const spectrumOrder = state.spectrumOrder.filter((s) => s !== id);
  if (state.activeId !== id) {
    return { spectra, spectrumOrder };
  }
  return {
    spectra,
    spectrumOrder,
    ...phaseForSpectrum(state, spectrumOrder.length ? spectra[spectrumOrder.at(-1)!]!.path : null),
    activeId: spectrumOrder.at(-1) ?? null,
    plane: initialPlane(spectrumOrder.length ? spectra[spectrumOrder.at(-1)!] : null),
    view: null,
    traceScale: null,
    contour: { ...state.contour, levels: null },
    ...(spectrumOrder.length
      ? domainDefaults(state, spectra[spectrumOrder.at(-1)!]!, initialPlane(spectra[spectrumOrder.at(-1)!]))
      : { axisUnits: [] }),
  };
}

export function activeSpectrumSet(state: SpexData, id: string | null): Partial<SpexData> {
  if (id === state.activeId || (id !== null && !(id in state.spectra))) {
    return {};
  }
  return {
    activeId: id,
    ...phaseForSpectrum(state, id !== null ? state.spectra[id]!.path : null),
    plane: initialPlane(id !== null ? state.spectra[id] : null),
    view: null,
    traceScale: null,
    contour: { ...state.contour, levels: null },
    ...(id !== null ? domainDefaults(state, state.spectra[id]!, initialPlane(state.spectra[id])) : { axisUnits: [] }),
  };
}

/**
 * Changes the shown plane. Indices are clamped to the active spectrum's axes;
 * the two display axes must differ. Changing the axis pair resets the view.
 */
export function planeSelected(state: SpexData, next: Partial<PlaneSelection>): Partial<SpexData> {
  const meta = state.activeId ? state.spectra[state.activeId] : undefined;
  const dims = meta ? Math.max(1, meta.axes.length) : 2;
  const clampAxis = (v: number) => Math.min(Math.max(0, Math.trunc(v)), dims - 1);
  const merged = { ...state.plane, ...next };
  const plane: PlaneSelection = {
    xAxis: clampAxis(merged.xAxis),
    yAxis: clampAxis(merged.yAxis),
    ...clampPositions(meta, merged),
  };
  if (plane.xAxis === plane.yAxis) {
    return {};
  }
  const axesChanged = plane.xAxis !== state.plane.xAxis || plane.yAxis !== state.plane.yAxis;
  return axesChanged ? { plane, view: null } : { plane };
}

export function viewCommitted(_state: SpexData, view: ViewRect | null): Partial<SpexData> {
  return { view: view ? { ...view } : null };
}

export function contourLevelsSet(state: SpexData, levels: ContourLevels): Partial<SpexData> {
  return { contour: { ...state.contour, levels: { ...levels } } };
}

export function contourSignsSet(state: SpexData, signs: ContourSigns): Partial<SpexData> {
  return { contour: { ...state.contour, signs: { ...signs } } };
}

/** The contour colours a canvas starts with. */
export function defaultRamps(theme: ThemeName): ContourRamps {
  return presetRamps(DEFAULT_PRESET, theme);
}

/** Changes what decides on the canvas background; the contour colours go to their shades for the new one. */
export function canvasSet(state: SpexData, patch: Partial<Pick<SpexData, "theme" | "canvas">>): Partial<SpexData> {
  const [from, to] = [canvasThemeOf(state), canvasThemeOf({ ...state, ...patch })];
  return from === to ? patch : { ...patch, contour: { ...state.contour, ...rampsOn(state.contour, from, to) } };
}

/** Changes the theme of the interface, and the canvas with it unless the user has set that apart. */
export function themeSet(state: SpexData, theme: ThemeName): Partial<SpexData> {
  return theme === state.theme ? {} : canvasSet(state, { theme });
}

/** Changes the canvas background only. Back at the interface's own, it follows the interface again. */
export function canvasToggled(state: SpexData): Partial<SpexData> {
  const next = canvasThemeOf(state) === "light" ? "dark" : "light";
  return canvasSet(state, { canvas: next === state.theme ? null : next });
}

export function contourRampsSet(
  state: SpexData,
  ramps: { positiveRamp?: HsvRamp; negativeRamp?: HsvRamp },
): Partial<SpexData> {
  return {
    contour: {
      ...state.contour,
      ...(ramps.positiveRamp ? { positiveRamp: { ...ramps.positiveRamp } } : {}),
      ...(ramps.negativeRamp ? { negativeRamp: { ...ramps.negativeRamp } } : {}),
    },
  };
}

export function pixmapSet(state: SpexData, pixmap: Partial<PixmapSettings>): Partial<SpexData> {
  return { pixmap: { ...state.pixmap, ...pixmap } };
}

export function recentFileAdded(state: SpexData, path: string): Partial<SpexData> {
  const trimmed = path.trim();
  if (!trimmed) {
    return {};
  }
  return { recentFiles: [trimmed, ...state.recentFiles.filter((p) => p !== trimmed)].slice(0, MAX_RECENT_FILES) };
}

// ---- the store ----

export interface SpexActions {
  openSpectrum(meta: SpectrumMetadata): void;
  closeSpectrum(id: string): void;
  setActiveSpectrum(id: string | null): void;
  selectPlane(next: Partial<PlaneSelection>): void;
  commitView(view: ViewRect | null): void;
  commitTraceScale(scale: { gain: number; offset: number } | null): void;
  setAspectLock(locked: boolean): void;
  setContourLevels(levels: ContourLevels): void;
  /** Shows or hides the positive and the negative contours. */
  setContourSigns(signs: ContourSigns): void;
  setTheme(theme: ThemeName): void;
  /** Light canvas, dark canvas. */
  toggleCanvas(): void;
  setContourRamps(ramps: { positiveRamp?: HsvRamp; negativeRamp?: HsvRamp }): void;
  setDrawMode(mode: DrawMode): void;
  setPixmap(pixmap: Partial<PixmapSettings>): void;
  /** Draw ▸ Units: the unit of physical axis `axis` (null: its default). */
  setAxisUnit(axis: number, unit: AxisUnit | null): void;
  /** Draw ▸ Units: the shown X and Y each to their next unit (pts → Hz → ppm). */
  cycleAxisUnits(): void;
  setKeymapMode(mode: KeymapMode): void;
  addRecentFile(path: string): void;
  setPhase(phase: Partial<PhaseSettings>): void;
  setComPath(path: string | null): void;
  /** The script editor on `path`, while phasing keeps the processing script. */
  setEditPath(path: string | null): void;
  setTrial(trial: Partial<TrialSettings>): void;
  /** Resizes, opens or closes the left panel and the dock. */
  setLayout(patch: LayoutPatch): void;
  /** 2D Settings (`t`). */
  setSettings2D(patch: Partial<Settings2D>): void;
  /** 1D Settings (`s`). */
  setSettings1D(patch: Partial<Omit<Settings1D, "colors">> & { colors?: Partial<Record<Color1D, string>> }): void;
  conversion: ConversionActions;
}

export type SpexState = SpexData & { actions: SpexActions };
export type SpexStore = StoreApi<SpexState>;

export function createSpexStore(initial: Partial<SpexData> = {}): SpexStore {
  return createStore<SpexState>()((set) => {
    const apply =
      <A extends unknown[]>(reducer: (s: SpexData, ...args: A) => Partial<SpexData>) =>
      (...args: A) =>
        set((s) => reducer(s, ...args));
    return {
      ...initialSpexData(initial),
      actions: {
        openSpectrum: apply(spectrumOpened),
        closeSpectrum: apply(spectrumClosed),
        setActiveSpectrum: apply(activeSpectrumSet),
        selectPlane: apply(planeSelected),
        commitView: apply(viewCommitted),
        commitTraceScale: (traceScale) => set({ traceScale }),
        setAspectLock: (aspectLock) => set({ aspectLock }),
        setContourLevels: apply(contourLevelsSet),
        setContourSigns: apply(contourSignsSet),
        setTheme: apply(themeSet),
        toggleCanvas: apply(canvasToggled),
        setContourRamps: apply(contourRampsSet),
        setDrawMode: (drawMode) => set({ drawMode }),
        setPixmap: apply(pixmapSet),
        setAxisUnit: apply(axisUnitSet),
        cycleAxisUnits: apply(axisUnitsCycled),
        setKeymapMode: (keymapMode) => set({ keymapMode }),
        addRecentFile: apply(recentFileAdded),
        setPhase: apply(phaseSet),
        setComPath: apply(comPathSet),
        setEditPath: apply(editPathSet),
        setTrial: apply(trialSet),
        setLayout: apply(layoutSet),
        setSettings2D: apply(settings2DSet),
        setSettings1D: apply(settings1DSet),
        conversion: bindConversionActions((reducer) =>
          set((s) => ({ conversion: { ...s.conversion, ...reducer(s.conversion) } })),
        ),
      },
    };
  });
}

/** The active spectrum's metadata, or null. */
export function activeSpectrum(state: SpexData): SpectrumMetadata | null {
  return state.activeId ? (state.spectra[state.activeId] ?? null) : null;
}
