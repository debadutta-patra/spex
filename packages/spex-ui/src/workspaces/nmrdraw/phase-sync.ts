// The phasing row is relative to the data (P1-22, spec §0.1): nmrDraw's
// panel and script take the phase already in the shown data's header plus
// the row's correction (header P0 -98, row P0 300 -> panel X P0 202). These
// helpers convert between the row's PS and the script's absolute PS, for
// the processing panel, the macro editor and the row's Apply.

import type { PhaseAxis, PhaseSettings } from "../../state/nmrdraw";
import { activeSpectrum, type SpexData, type SpexStore } from "../../state/store";
import { psForDim } from "./com-script";
import { phaseOf } from "./proc-form";
import { type EditorBridge, type ProcFormBridge, phaseDim } from "./tools";

export interface PsPair {
  p0: number;
  p1: number;
}

/** The phase in the shown data's header on the dimension a slice along `axis` runs (0 when none). */
export function headerPhase(store: SpexStore, axis: PhaseAxis): PsPair {
  const phase = activeSpectrum(store.getState())?.axes[phaseDim(store, axis)]?.phase;
  return { p0: phase?.p0 ?? 0, p1: phase?.p1 ?? 0 };
}

/**
 * Whether the row's phase was moved (a slider, a field, the pivot, a typed `PS`).
 * Opening another spectrum resets the row too, and that must not reach the script:
 * the panel and the macro editor keep theirs.
 */
export function phaseMoved(s: SpexData, prev: SpexData): boolean {
  return s.nmrdraw.phase !== prev.nmrdraw.phase && activeSpectrum(s)?.path === activeSpectrum(prev)?.path;
}

/** The script's `PS` for the row's `PS` on `axis`: header phase + row correction. */
export function toScriptPs(store: SpexStore, axis: PhaseAxis, row: PsPair): PsPair {
  const h = headerPhase(store, axis);
  return { p0: round4(h.p0 + row.p0), p1: round4(h.p1 + row.p1) };
}

/** The row's `PS` on `axis` for a script's `PS`: the script's value less the header phase. */
export function fromScriptPs(store: SpexStore, axis: PhaseAxis, script: PsPair): PsPair {
  const h = headerPhase(store, axis);
  return { p0: round4(script.p0 - h.p0), p1: round4(script.p1 - h.p1) };
}

/**
 * The row's phase when it moves to `axis` (a pick of the other slice, or the
 * H-axis menu): the panel's P0/P1 of that axis less the header phase, so the
 * panel (or the macro editor's script) keeps its values, else no correction. The pivot goes back to point 0.
 */
export function rowPhaseForAxis(
  store: SpexStore,
  sources: { form: Pick<ProcFormBridge, "params" | "script"> | null; editor: EditorBridge | null },
  axis: PhaseAxis,
  base: PhaseSettings = store.getState().nmrdraw.phase,
): PhaseSettings {
  const dim = phaseDim(store, axis);
  const params = sources.form?.params();
  const text = sources.editor?.path() ? sources.editor.text() : null;
  const script = (params ? phaseOf(params, dim) : null) ?? (text ? psForDim(text, dim) : null);
  const row = script ? fromScriptPs(store, axis, script) : { p0: 0, p1: 0 };
  return { ...base, axis, pivotPpm: null, p0: row.p0, p1: row.p1 };
}

function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4 || 0;
}
