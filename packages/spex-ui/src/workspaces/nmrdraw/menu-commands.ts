// Pure helpers for nmrDraw's 1D, File and Proc menu commands (P1-25):
// the NMRPipe Command presets, the axes Extract 2D and 1D Z/A-Axis use,
// and the Parameters text. The workspace runs them; nothing here touches
// the provider or the store.

import { TRIAL_FUNCTIONS, type TrialStep } from "../../state/nmrdraw";
import type { PlaneSelection } from "../../state/store";

/**
 * NMRPipe Command (`N`) ▸ Functions: nmrDraw 12.6's ten presets, in its
 * order (`NMRDRAW_BEHAVIOR.md` §5).
 */
export const NMRPIPE_PRESETS: readonly { label: string; command: string }[] = [
  { label: "Solvent Filter SOL", command: "SOL" },
  { label: "Solvent Filter POLY", command: "POLY -time" },
  { label: "Cosine Bell", command: "SP -off 0.5 -end 1.0 -pow 1" },
  { label: "Zero Fill", command: "ZF -auto" },
  { label: "Fourier Transform", command: "FT -auto" },
  { label: "Extract Left", command: "EXT -left -sw" },
  { label: "Linear Prediction", command: "LP -fb" },
  { label: "Phase Correction", command: "PS -p0 0.0 -p1 0.0" },
  { label: "Hilbert Transform", command: "HT" },
  { label: "Baseline Correction", command: "POLY -auto -ord 1" },
];

/**
 * One `nmrPipe -fn` stage from the Command field: `FN args`, optionally
 * written `nmrPipe -fn FN args` or `-fn FN args`. Throws when the function
 * is not one a single-vector chain may run.
 */
export function parseNmrPipeCommand(text: string): TrialStep {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words[0] === "nmrPipe") {
    words.shift();
  }
  if (words[0] === "-fn") {
    words.shift();
  }
  const fn = words.shift();
  if (!fn) {
    throw new Error("Type a function, e.g. FT -auto");
  }
  if (!(TRIAL_FUNCTIONS as readonly string[]).includes(fn)) {
    throw new Error(`${fn} is not one of the 1D functions spex runs here: ${TRIAL_FUNCTIONS.join(", ")}`);
  }
  return { fn: fn as TrialStep["fn"], args: words.join(" ") };
}

/** The physical axes not shown on the plot: nmrDraw's Z, then A. */
export function hiddenAxes(sel: PlaneSelection, dims: number): number[] {
  return [0, 1, 2, 3].filter((a) => a < dims && a !== sel.xAxis && a !== sel.yAxis);
}

export type ExtractKind = "HZ" | "VZ" | "HA" | "VA" | "ZA";

/**
 * The plane Extract 2D writes, as [horizontal, vertical] physical axes: H
 * is the plot's horizontal axis, V its vertical one, Z and A the hidden
 * axes. Throws when the data has no such axis.
 */
export function extractAxes(kind: ExtractKind, sel: PlaneSelection, dims: number): [number, number] {
  const [z, a] = hiddenAxes(sel, dims);
  const named: Record<string, number | undefined> = { H: sel.xAxis, V: sel.yAxis, Z: z, A: a };
  const first = named[kind[0]!];
  const second = named[kind[1]!];
  if (first === undefined || second === undefined) {
    const missing = first === undefined ? kind[0] : kind[1];
    throw new Error(`Extract 2D ${kind}: ${dims}D data has no ${missing} axis`);
  }
  return [first, second];
}

/**
 * Point indices on every physical axis for a plot point: the plot axes at
 * `point`, the others at the plane shown (`[x, y, z, a]`, as plane requests
 * fix them).
 */
export function pointCoords(sel: PlaneSelection, point: { x: number; y: number }): number[] {
  const coords = [0, 0, sel.z, sel.a];
  coords[sel.xAxis] = Math.round(point.x);
  coords[sel.yAxis] = Math.round(point.y);
  return coords;
}

/** Parameters (`q`): what nmrDraw prints into the Information window. */
export function parametersText(cwd: string, input: string, header: string): string {
  return `CWD: ${cwd}\nInput: ${input}\n\n${header.replace(/\n*$/, "\n")}`;
}
