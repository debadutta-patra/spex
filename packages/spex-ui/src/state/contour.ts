// What the contour toolbar (shell/ContourToolbar) shows and changes, for every
// workspace that draws contours: the levels, and which signs are drawn.

import type { ContourLevels } from "@spex/canvas";

/** Which contours are drawn. Plus and Minus keep their numbers while one is off. */
export interface ContourSigns {
  positive: boolean;
  negative: boolean;
}

export const BOTH_SIGNS: ContourSigns = { positive: true, negative: true };

/** The levels to draw: no level of a sign that is switched off. */
export function drawnLevels(levels: ContourLevels, signs: ContourSigns): ContourLevels {
  return { ...levels, plev: signs.positive ? levels.plev : 0, nlev: signs.negative ? levels.nlev : 0 };
}

/** Short, stable text for a contour height. */
export function formatLevel(v: number): string {
  if (!Number.isFinite(v)) {
    return "";
  }
  const a = Math.abs(v);
  return a !== 0 && (a >= 1e6 || a < 1e-3) ? v.toExponential(4) : String(Number(v.toPrecision(6)));
}

export interface ContourView {
  /** Null until a plane is shown. */
  levels: ContourLevels | null;
  signs: ContourSigns;
}

/** The contours a toolbar works on. */
export interface ContourSource {
  get(): ContourView;
  /** Calls `listener` after each change. */
  subscribe(listener: () => void): () => void;
  /** Draws `levels` without keeping them (hot path: no store write, no React render). */
  preview(levels: ContourLevels): void;
  setLevels(levels: ContourLevels): void;
  setSigns(signs: ContourSigns): void;
}

type ContourHandlers = Pick<ContourSource, "preview" | "setLevels" | "setSigns">;

/** A source for a workspace that keeps its contours in React state: an effect passes them on with `show`. */
export class ContourSlot implements ContourSource {
  private view: ContourView = { levels: null, signs: BOTH_SIGNS };
  private readonly listeners = new Set<() => void>();

  private on: ContourHandlers | null = null;

  show(view: ContourView, on: ContourHandlers): void {
    this.view = view;
    this.on = on;
    this.listeners.forEach((l) => l());
  }

  get(): ContourView {
    return this.view;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  preview(levels: ContourLevels): void {
    this.on?.preview(levels);
  }

  setLevels(levels: ContourLevels): void {
    this.on?.setLevels(levels);
  }

  setSigns(signs: ContourSigns): void {
    this.on?.setSigns(signs);
  }
}
