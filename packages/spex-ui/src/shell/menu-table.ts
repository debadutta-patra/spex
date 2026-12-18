// The menu bar's table: nmrDraw's menus (File, Draw, 1D, Mouse, Peak, Proc)
// mapped onto the same `KeyAction`s the keymap dispatches, so a menu item and
// its key cannot disagree. The key letter an item shows comes from the active
// keymap ("d) Contours" in Classic, "1) Contours" in Modern).
//
// Items of later phases stay in the table, disabled with a "Phase 2" tooltip,
// so the menus keep their layout when the commands arrive.

import { type KeyAction, type KeymapMode, KEYMAPS } from "../keymap/bindings";

/** Menu commands that no key is bound to. */
export type ShellCommand =
  | "convert"
  | "units"
  | "peakMarks"
  | "pan"
  | "phasePivot"
  | "peakPick"
  | "procPanel"
  | "executeScript"
  | "cancelJob"
  | "planeXY"
  | "planeXZ"
  | "planeYZ";

/** What a menu item dispatches: a keymap action or a menu-only command. */
export type MenuCommand = KeyAction | ShellCommand;

export type MenuId = "file" | "draw" | "1d" | "mouse" | "peak" | "proc";

export interface MenuItemSpec {
  command: MenuCommand;
  label: string;
  /** Belongs to a later phase: shown, disabled, tooltip "Phase 2". */
  phase2?: boolean;
  /** Hidden where the host cannot do it (Quit on the web). */
  hostOnly?: boolean;
  /** Radio group (one checked) or a checkbox item. */
  check?: "radio" | "checkbox";
  /** A separator goes above this item. */
  separator?: boolean;
}

export interface MenuSpec {
  id: MenuId;
  label: string;
  items: readonly MenuItemSpec[];
}

/**
 * Where File ▸ Recent's entries go: after the item with this command. The
 * workspace adds one item per recent file.
 */
export const RECENT_AFTER: MenuCommand = "selectFile";

export const MENUS: readonly MenuSpec[] = [
  {
    id: "file",
    label: "File",
    items: [
      { command: "selectFile", label: "Open…" },
      { command: "convert", label: "Convert spectrometer data…", separator: true },
      { command: "macroEdit", label: "Read/Edit script" },
      { command: "hardCopyPlot", label: "Print/Export…", phase2: true, separator: true },
      { command: "quit", label: "Quit", hostOnly: true, separator: true },
    ],
  },
  {
    id: "draw",
    label: "Draw",
    items: [
      { command: "drawContours", label: "Contours", check: "radio" },
      { command: "drawPixmap", label: "PixMap", check: "radio" },
      { command: "drawBoth", label: "Both", check: "radio" },
      { command: "fullView", label: "2D Full", separator: true },
      { command: "zoomBack", label: "Back" },
      { command: "toggleAspectLock", label: "Aspect lock", check: "checkbox" },
      { command: "colors2D", label: "Colours…", separator: true },
      { command: "limits2D", label: "Limits…" },
      { command: "estimateNoise", label: "Estimate noise" },
      { command: "units", label: "Units (pts/Hz/ppm)" },
      // The plane axes of 3D/4D data (the panel's Show buttons open projections, P1-24).
      { command: "planeXY", label: "Plane XY", check: "radio", separator: true },
      { command: "planeXZ", label: "Plane XZ", check: "radio" },
      { command: "planeYZ", label: "Plane YZ", check: "radio" },
      { command: "dotPlot", label: "Dot plot", phase2: true, separator: true },
    ],
  },
  {
    id: "1d",
    label: "1D",
    items: [
      { command: "slice1DHorizontal", label: "Show X slice" },
      { command: "slice1DVertical", label: "Show Y slice" },
      { command: "slice1DBoth", label: "Show X and Y slices" },
      { command: "slice1DFull", label: "1D Full", separator: true },
      { command: "delete1D", label: "Hide slices" },
      { command: "peakMarks", label: "1D peak marks", phase2: true, separator: true },
    ],
  },
  {
    id: "mouse",
    label: "Mouse",
    items: [
      { command: "mouseZoom2D", label: "2D Zoom", check: "radio" },
      { command: "pan", label: "Pan" },
      { command: "phasePivot", label: "Phase pivot" },
      { command: "mouseLocation2D", label: "Crosshair", check: "radio" },
      { command: "mouseExit", label: "Exit mode", check: "radio" },
      { command: "peakPick", label: "Peak pick", phase2: true, separator: true },
    ],
  },
  {
    id: "peak",
    label: "Peak",
    items: [
      { command: "peakDetection", label: "Peak detection", phase2: true },
      { command: "peakEdit", label: "Peak edit", phase2: true },
      { command: "drawLabels", label: "Draw labels", phase2: true },
      { command: "eraseLabels", label: "Erase labels", phase2: true },
    ],
  },
  {
    id: "proc",
    label: "Proc",
    items: [
      { command: "procPanel", label: "Processing panel" },
      { command: "phaseSettings", label: "Phasing row", check: "checkbox" },
      { command: "autoProcess1D", label: "Auto-process 1D (trial)" },
      { command: "macroEdit", label: "Macro edit" },
      { command: "executeScript", label: "Execute script", separator: true },
      { command: "cancelJob", label: "Cancel job" },
    ],
  },
];

/** The key bound to `command` in `mode`, preferring a single character (nmrDraw's letters). */
export function menuKey(command: MenuCommand, mode: KeymapMode): string | null {
  const keys = KEYMAPS[mode].filter((b) => b.action === command).map((b) => b.key);
  return keys.find((k) => k.length === 1) ?? keys[0] ?? null;
}

/** How a key shows in a menu: "Mod+o" → "Ctrl+O" (or "⌘O" on macOS). */
export function keyText(key: string, mac = false): string {
  if (key.length === 1) {
    return key;
  }
  const parts = key.split("+");
  const last = parts.pop() ?? "";
  const mods = parts.map((m) => (m === "Mod" ? (mac ? "⌘" : "Ctrl") : m));
  const main = last.length === 1 ? last.toUpperCase() : last;
  return mac ? [...mods, main].join("") : [...mods, main].join("+");
}

export const PHASE2_TOOLTIP = "Phase 2";
export const NOT_YET_TOOLTIP = "Not available yet";

export interface MenuItemState {
  enabled: boolean;
  /** Shown as the tooltip: the reason an item is disabled, or its key. */
  tooltip: string;
}

/**
 * Whether an item can run: later-phase items never; others when the
 * workspace implements the command (`available`).
 */
export function menuItemState(item: MenuItemSpec, available: (c: MenuCommand) => boolean, key: string | null): MenuItemState {
  if (item.phase2) {
    return { enabled: false, tooltip: PHASE2_TOOLTIP };
  }
  if (!available(item.command)) {
    return { enabled: false, tooltip: NOT_YET_TOOLTIP };
  }
  return { enabled: true, tooltip: key ? `${item.label} (${keyText(key)})` : item.label };
}
