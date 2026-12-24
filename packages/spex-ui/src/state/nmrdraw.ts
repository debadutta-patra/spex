// The `nmrdraw` store slice (P1-07b): settled phasing values, the active
// `.com` script and the 1D trial chain. Like the rest of the store it holds
// cold state only: phasing sliders write here on release, never per frame.

import type { SpexData } from "./store";

/** A physical axis a phased 1D slice runs along (0 = X, 1 = Y). */
export type PhaseAxis = 0 | 1;

export interface PhaseSettings {
  /** Zero-order phase (degrees) at the pivot. */
  p0: number;
  /** First-order phase (degrees) across the whole transformed vector, as a script's `PS -p1` (a slice that `EXT` cut shows part of it). */
  p1: number;
  /** Pivot position in ppm on `axis`; null means point 0 (p0 is then `PS -p0`). */
  pivotPpm: number | null;
  /** Zero-fill to a power of two for the Hilbert transform of real data (`HT -zf`). */
  zfht: boolean;
  /** Which slice is phased. */
  axis: PhaseAxis;
}

/**
 * Functions a single-vector 1D trial chain, or nmrDraw's NMRPipe Command (`N`),
 * may use (spex-runner `TRIAL_FUNCTIONS`).
 */
export const TRIAL_FUNCTIONS = ["SOL", "SP", "EM", "GM", "ZF", "LP", "FT", "PS", "POLY", "CBF", "EXT", "HT"] as const;
export type TrialFunction = (typeof TRIAL_FUNCTIONS)[number];

export interface TrialStep {
  fn: TrialFunction;
  /** Arguments after the function name, as typed (e.g. `-off 0.5 -end 0.98`). */
  args: string;
}

export interface TrialSettings {
  steps: TrialStep[];
  /** 1-based Y row of the input the trial processes. */
  row: number;
}

export interface NmrDrawSettings {
  phase: PhaseSettings;
  /** The `.com` script phasing writes to and the macro editor shows. */
  comPath: string | null;
  /**
   * The script editor's file when it is not that script (NUS mode's Edit NUS:
   * `nmr_nus.com`, which has no PS stages to phase); null shows `comPath`.
   */
  editPath: string | null;
  trial: TrialSettings;
}

export const DEFAULT_PHASE: PhaseSettings = { p0: 0, p1: 0, pivotPpm: null, zfht: false, axis: 0 };

export function initialNmrDrawSettings(): NmrDrawSettings {
  return {
    phase: { ...DEFAULT_PHASE },
    comPath: null,
    editPath: null,
    trial: {
      steps: [
        { fn: "SP", args: "-off 0.5 -end 0.98 -pow 2 -c 0.5" },
        { fn: "ZF", args: "-auto" },
        { fn: "FT", args: "-auto" },
        { fn: "PS", args: "-p0 0.0 -p1 0.0 -di" },
      ],
      row: 1,
    },
  };
}

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

export function phaseSet(state: SpexData, next: Partial<PhaseSettings>): Partial<SpexData> {
  const prev = state.nmrdraw.phase;
  const phase: PhaseSettings = {
    p0: finiteOr(next.p0, prev.p0),
    p1: finiteOr(next.p1, prev.p1),
    pivotPpm:
      next.pivotPpm === undefined ? prev.pivotPpm : next.pivotPpm !== null && Number.isFinite(next.pivotPpm) ? next.pivotPpm : null,
    zfht: next.zfht ?? prev.zfht,
    axis: next.axis ?? prev.axis,
  };
  return { nmrdraw: { ...state.nmrdraw, phase } };
}

/**
 * The phase once the spectrum at `path` is the active one. As in nmrDraw, another
 * file starts at P0 0, P1 0, pivot at point 0 on the H-axis, while reading the
 * same file again (a script wrote it anew) keeps the row's values. The zero-fill
 * switch is a preference, not a phase: it stays.
 */
export function phaseForSpectrum(state: SpexData, path: string | null): Partial<SpexData> {
  const before = state.activeId !== null ? state.spectra[state.activeId]?.path : undefined;
  if (before === (path ?? undefined)) {
    return {};
  }
  const { zfht } = state.nmrdraw.phase;
  return { nmrdraw: { ...state.nmrdraw, phase: { ...DEFAULT_PHASE, zfht } } };
}

/** The processing script; the script editor shows it again. */
export function comPathSet(state: SpexData, path: string | null): Partial<SpexData> {
  const trimmed = path?.trim() || null;
  const n = state.nmrdraw;
  return trimmed === n.comPath && n.editPath === null ? {} : { nmrdraw: { ...n, comPath: trimmed, editPath: null } };
}

/** Shows `path` in the script editor without making it the script phasing follows. */
export function editPathSet(state: SpexData, path: string | null): Partial<SpexData> {
  const trimmed = path?.trim() || null;
  const n = state.nmrdraw;
  const next = trimmed === n.comPath ? null : trimmed;
  return next === n.editPath ? {} : { nmrdraw: { ...n, editPath: next } };
}

export function trialSet(state: SpexData, next: Partial<TrialSettings>): Partial<SpexData> {
  const steps = (next.steps ?? state.nmrdraw.trial.steps).filter((s) =>
    (TRIAL_FUNCTIONS as readonly string[]).includes(s.fn),
  );
  const row = Math.max(1, Math.trunc(finiteOr(next.row, state.nmrdraw.trial.row)));
  return { nmrdraw: { ...state.nmrdraw, trial: { steps: steps.map((s) => ({ ...s })), row } } };
}
