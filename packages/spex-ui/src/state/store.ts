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
  DEFAULT_NEGATIVE_RAMP,
  DEFAULT_POSITIVE_RAMP,
  type HsvRamp,
  type PlaneDrawMode,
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
import { initialLayout, type LayoutPatch, type LayoutSettings, layoutSet } from "./layout";
import {
  comPathSet,
  initialNmrDrawSettings,
  type NmrDrawSettings,
  type PhaseSettings,
  phaseSet,
  type TrialSettings,
  trialSet,
} from "./nmrdraw";
import { type AxisUnitOverrides, axisUnitsCycled, axisUnitSet, domainDefaults } from "./units";

/** Which plane of the active spectrum is shown (axis indices are physical: 0 = X). */
export interface PlaneSelection {
  xAxis: number;
  yAxis: number;
  /** Plane index along the third axis (3D/4D), 0 otherwise. */
  z: number;
  /** Plane index along the fourth axis (4D), 0 otherwise. */
  a: number;
}

export type PixmapLutName = "hsv" | "diverging" | "grayscale" | "classic";

export interface ContourSettings {
  /** Null until a plane has been loaded and default levels picked. */
  levels: ContourLevels | null;
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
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

export interface SpexData {
  spectra: Record<string, SpectrumMetadata>;
  /** Ids in the order they were opened. */
  spectrumOrder: string[];
  activeId: string | null;
  plane: PlaneSelection;
  /** The settled camera window (point coordinates); null shows the full plane. */
  view: ViewRect | null;
  aspectLock: boolean;
  contour: ContourSettings;
  drawMode: PlaneDrawMode;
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
}

export const MAX_RECENT_FILES = 10;

export const DEFAULT_PLANE: PlaneSelection = { xAxis: 0, yAxis: 1, z: 0, a: 0 };

export function initialSpexData(overrides: Partial<SpexData> = {}): SpexData {
  return {
    spectra: {},
    spectrumOrder: [],
    activeId: null,
    plane: { ...DEFAULT_PLANE },
    view: null,
    aspectLock: false,
    contour: { levels: null, positiveRamp: { ...DEFAULT_POSITIVE_RAMP }, negativeRamp: { ...DEFAULT_NEGATIVE_RAMP } },
    drawMode: "contour",
    pixmap: { lut: "hsv", log: true, maxAbs: null, abs: false },
    axisUnits: [],
    keymapMode: "classic",
    recentFiles: [],
    nmrdraw: initialNmrDrawSettings(),
    conversion: initialConversionState(),
    layout: initialLayout(),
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
    // A new spectrum starts at its first plane, full view, with fresh levels.
    ...(switching
      ? {
          plane: { ...DEFAULT_PLANE },
          view: null,
          contour: { ...state.contour, levels: null },
          ...domainDefaults(state, meta, DEFAULT_PLANE),
        }
      : {}),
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
    activeId: spectrumOrder.at(-1) ?? null,
    plane: { ...DEFAULT_PLANE },
    view: null,
    contour: { ...state.contour, levels: null },
    ...(spectrumOrder.length ? domainDefaults(state, spectra[spectrumOrder.at(-1)!]!, DEFAULT_PLANE) : { axisUnits: [] }),
  };
}

export function activeSpectrumSet(state: SpexData, id: string | null): Partial<SpexData> {
  if (id === state.activeId || (id !== null && !(id in state.spectra))) {
    return {};
  }
  return {
    activeId: id,
    plane: { ...DEFAULT_PLANE },
    view: null,
    contour: { ...state.contour, levels: null },
    ...(id !== null ? domainDefaults(state, state.spectra[id]!, DEFAULT_PLANE) : { axisUnits: [] }),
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
  const clampIndex = (v: number, axis: number) => {
    const size = meta?.axes[axis]?.size ?? 1;
    return Math.min(Math.max(0, Math.trunc(v)), Math.max(0, size - 1));
  };
  const merged = { ...state.plane, ...next };
  const plane: PlaneSelection = {
    xAxis: clampAxis(merged.xAxis),
    yAxis: clampAxis(merged.yAxis),
    z: clampIndex(merged.z, 2),
    a: clampIndex(merged.a, 3),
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
  setAspectLock(locked: boolean): void;
  setContourLevels(levels: ContourLevels): void;
  setContourRamps(ramps: { positiveRamp?: HsvRamp; negativeRamp?: HsvRamp }): void;
  setDrawMode(mode: PlaneDrawMode): void;
  setPixmap(pixmap: Partial<PixmapSettings>): void;
  /** Draw ▸ Units: the unit of physical axis `axis` (null: its default). */
  setAxisUnit(axis: number, unit: AxisUnit | null): void;
  /** Draw ▸ Units: the shown X and Y each to their next unit (pts → Hz → ppm). */
  cycleAxisUnits(): void;
  setKeymapMode(mode: KeymapMode): void;
  addRecentFile(path: string): void;
  setPhase(phase: Partial<PhaseSettings>): void;
  setComPath(path: string | null): void;
  setTrial(trial: Partial<TrialSettings>): void;
  /** Resizes, opens or closes the left panel and the dock. */
  setLayout(patch: LayoutPatch): void;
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
        setAspectLock: (aspectLock) => set({ aspectLock }),
        setContourLevels: apply(contourLevelsSet),
        setContourRamps: apply(contourRampsSet),
        setDrawMode: (drawMode) => set({ drawMode }),
        setPixmap: apply(pixmapSet),
        setAxisUnit: apply(axisUnitSet),
        cycleAxisUnits: apply(axisUnitsCycled),
        setKeymapMode: (keymapMode) => set({ keymapMode }),
        addRecentFile: apply(recentFileAdded),
        setPhase: apply(phaseSet),
        setComPath: apply(comPathSet),
        setTrial: apply(trialSet),
        setLayout: apply(layoutSet),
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
