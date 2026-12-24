// Shell layout: the left panel and the bottom dock (cold state).
//
// Sizes change continuously while a splitter is dragged; the drag resizes the
// DOM directly and commits the settled size here on release (invariant 5).

/** The bottom dock's tabs (P1-18 adds content; the phasing row is separate). */
export type DockTab = "script" | "trial" | "log";

export const DOCK_TABS: readonly DockTab[] = ["script", "trial", "log"];

export interface LayoutSettings {
  /** The processing panel on the left (P1-17 fills it). */
  leftPanel: { open: boolean; width: number };
  /** The bottom dock: script, 1D trial and job log tabs. */
  dock: { open: boolean; height: number; tab: DockTab };
  /** The script editor: in the dock's Script tab, or in its window over the plot. */
  editor: { docked: boolean };
}

export const LAYOUT_LIMITS = {
  leftPanel: { min: 160, max: 640 },
  dock: { min: 96, max: 800 },
} as const;

export function initialLayout(): LayoutSettings {
  return {
    leftPanel: { open: true, width: 256 },
    dock: { open: false, height: 240, tab: "log" },
    editor: { docked: false },
  };
}

export interface LayoutPatch {
  leftPanel?: Partial<LayoutSettings["leftPanel"]>;
  dock?: Partial<LayoutSettings["dock"]>;
  editor?: Partial<LayoutSettings["editor"]>;
}

function clamp(v: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
}

/** Merges `patch` into `layout`, clamping sizes and ignoring unknown tabs. */
export function mergeLayout(layout: LayoutSettings, patch: LayoutPatch): LayoutSettings {
  const left = { ...layout.leftPanel, ...patch.leftPanel };
  const dock = { ...layout.dock, ...patch.dock };
  const { leftPanel: lp, dock: dk } = LAYOUT_LIMITS;
  return {
    leftPanel: {
      open: typeof left.open === "boolean" ? left.open : layout.leftPanel.open,
      width: clamp(left.width, lp.min, lp.max, layout.leftPanel.width),
    },
    dock: {
      open: typeof dock.open === "boolean" ? dock.open : layout.dock.open,
      height: clamp(dock.height, dk.min, dk.max, layout.dock.height),
      tab: DOCK_TABS.includes(dock.tab) ? dock.tab : layout.dock.tab,
    },
    editor: { docked: typeof patch.editor?.docked === "boolean" ? patch.editor.docked : layout.editor.docked },
  };
}

export function layoutSet(state: { layout: LayoutSettings }, patch: LayoutPatch): { layout: LayoutSettings } {
  return { layout: mergeLayout(state.layout, patch) };
}
