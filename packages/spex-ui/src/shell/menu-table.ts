// The menu bar's table: nmrDraw's menus (File, Draw, 1D, Mouse, Peak, Proc)
// mapped onto the same `KeyAction`s the keymap dispatches, so a menu item and
// its key cannot disagree. The key letter an item shows comes from the active
// keymap ("d) Contours" in Classic, "1) Contours" in Modern).

import { type KeyAction, type KeymapMode, KEYMAPS } from "../keymap/bindings";

/** Menu commands that no key is bound to. */
export type ShellCommand =
  | "convert"
  | "units"
  | "peakMarks"
  | "phasePivot"
  | "peakPick"
  | "procPanel"
  | "executeScript"
  | "cancelJob"
  | "nmrPipeFolder"
  | "showLogFile"
  | "about"
  | "planeXY"
  | "planeXZ"
  | "planeYZ"
  | "edgeProjections"
  | "lightTheme"
  | "lightCanvas";

/** What a menu item dispatches: a keymap action or a menu-only command. */
export type MenuCommand = KeyAction | ShellCommand;

export type MenuId = "file" | "draw" | "1d" | "mouse" | "peak" | "proc";

export interface MenuItemSpec {
  command: MenuCommand;
  label: string;
  /** Shown, always disabled, with this reason as the tooltip. */
  disabled?: string;
  /** Hidden where the host cannot do it (Quit, NMRPipe folder and Show log file on the web). */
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

/** File ▸ Calibrate Axis (`C`) belongs to P2-01, which owns calibration. */
export const CALIBRATE_TOOLTIP = "Calibrate Axis comes with P2-01 (Phase 2), which owns axis calibration";
/** File ▸ Shell Command (`!`) stays disabled (P1_PROC_PARITY.md §5, question 4). */
export const SHELL_TOOLTIP =
  "Disabled: a shell line could run nmrDraw, nmrWish or a 32-bit tool, which spex never runs (AGENTS.md invariant 1)";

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
      { command: "previousData", label: "Previous Data" },
      { command: "convert", label: "Convert spectrometer data…", separator: true },
      { command: "parameters", label: "Parameters", separator: true },
      { command: "infoWindow", label: "Info Window" },
      { command: "calibrateAxis", label: "Calibrate Axis" },
      { command: "macroEdit", label: "Read/Edit script" },
      { command: "write", label: "Write…", separator: true },
      { command: "hardCopyPlot", label: "Print/Export…" },
      { command: "shellCommand", label: "Shell Command", disabled: SHELL_TOOLTIP, separator: true },
      { command: "showLogFile", label: "Show log file", hostOnly: true, separator: true },
      { command: "about", label: "About spex" },
      { command: "quit", label: "Quit", hostOnly: true, separator: true },
    ],
  },
  {
    id: "draw",
    label: "Draw",
    items: [
      { command: "drawContours", label: "Contours", check: "radio" },
      { command: "drawPixmap", label: "PixMap", check: "radio" },
      { command: "dotPlot", label: "Dot Plot", check: "radio" },
      { command: "drawBoth", label: "Both", check: "radio" },
      { command: "fullView", label: "2D Full", separator: true },
      { command: "zoomBack", label: "Back" },
      { command: "toggleAspectLock", label: "Aspect lock", check: "checkbox" },
      { command: "colors2D", label: "2D Colors…", separator: true },
      { command: "limits2D", label: "2D Limits…" },
      { command: "settings2D", label: "2D Settings…" },
      { command: "estimateNoise", label: "Estimate Noise" },
      { command: "units", label: "Units (pts/Hz/ppm)" },
      // The plane axes of 3D/4D data (the panel's Show buttons open projections, P1-24).
      { command: "planeXY", label: "Plane XY", check: "radio", separator: true },
      { command: "planeXZ", label: "Plane XZ", check: "radio" },
      { command: "planeYZ", label: "Plane YZ", check: "radio" },
      { command: "edgeProjections", label: "Edge projections", check: "checkbox", separator: true },
      { command: "lightTheme", label: "Light theme", check: "checkbox", separator: true },
      { command: "lightCanvas", label: "Light canvas", check: "checkbox" },
    ],
  },
  {
    id: "1d",
    label: "1D",
    items: [
      { command: "slice1DZ", label: "1D Z-Axis" },
      { command: "slice1DA", label: "1D A-Axis" },
      { command: "append1D", label: "Append 1D", separator: true },
      { command: "delete1D", label: "Delete 1D" },
      { command: "extract2DH", label: "Extract 2D HZ", separator: true },
      { command: "extract2DV", label: "Extract 2D VZ" },
      { command: "extract2DHA", label: "Extract 2D HA (4D)" },
      { command: "extract2DVA", label: "Extract 2D VA (4D)" },
      { command: "extract2DZA", label: "Extract 2D ZA (4D)" },
      { command: "slice1DFull", label: "1D Full", separator: true },
      { command: "settings1D", label: "1D Settings…" },
      { command: "peakMarks", label: "1D peak marks", separator: true },
    ],
  },
  {
    id: "mouse",
    label: "Mouse",
    items: [
      // nmrDraw's Mouse menu; the title line names each mode's buttons.
      { command: "slice1DHorizontal", label: "1D Horizontal", check: "radio" },
      { command: "slice1DVertical", label: "1D Vertical", check: "radio" },
      { command: "slice1DBoth", label: "1D Both", check: "radio" },
      { command: "slice1DLocation", label: "1D Location", check: "radio" },
      { command: "mouseLocation2D", label: "2D Location", check: "radio" },
      { command: "slice1DZoom", label: "1D Zoom", check: "radio" },
      { command: "mouseZoom2D", label: "2D Zoom", check: "radio" },
      { command: "mouseExit", label: "Exit Mode", check: "radio" },
      { command: "phasePivot", label: "Phase pivot", separator: true },
      { command: "peakPick", label: "Peak pick", separator: true },
    ],
  },
  {
    id: "peak",
    label: "Peak",
    items: [
      { command: "peakDetection", label: "Peak detection" },
      { command: "peakEdit", label: "Peak edit" },
      { command: "drawLabels", label: "Draw labels" },
      { command: "eraseLabels", label: "Erase labels" },
    ],
  },
  {
    id: "proc",
    label: "Proc",
    items: [
      { command: "procPanel", label: "Processing panel" },
      { command: "phaseSettings", label: "Phasing row", check: "checkbox" },
      { command: "autoProcess1D", label: "Auto-Process 1D" },
      { command: "nmrPipeCommand", label: "NMRPipe Command…" },
      { command: "trial1D", label: "1D trial chain…" },
      { command: "macroEdit", label: "Macro edit" },
      { command: "executeScript", label: "Execute script", separator: true },
      { command: "cancelJob", label: "Cancel job" },
      { command: "nmrPipeFolder", label: "NMRPipe folder…", hostOnly: true, separator: true },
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

export const NOT_YET_TOOLTIP = "Not available yet";

/** Whether a command can run now; `reason` says why it cannot. */
export type Availability = boolean | { reason: string };

export interface MenuItemState {
  enabled: boolean;
  /** Shown as the tooltip: the reason an item is disabled, or its key. */
  tooltip: string;
}

/** Whether an item can run: when the workspace implements the command (`available`). */
export function menuItemState(item: MenuItemSpec, available: (c: MenuCommand) => Availability, key: string | null): MenuItemState {
  if (item.disabled) {
    return { enabled: false, tooltip: item.disabled };
  }
  const can = available(item.command);
  if (can !== true) {
    return { enabled: false, tooltip: can === false ? NOT_YET_TOOLTIP : can.reason };
  }
  return { enabled: true, tooltip: key ? `${item.label} (${keyText(key)})` : item.label };
}

/**
 * `menus` without the items `hidden` names; a menu with none left goes too.
 * A separator belongs to the group it starts: when its item is hidden, the
 * next one of the group carries it.
 */
export function visibleMenus(hidden: (item: MenuItemSpec) => boolean, menus: readonly MenuSpec[] = MENUS): MenuSpec[] {
  return menus
    .map((menu) => {
      const items: MenuItemSpec[] = [];
      let group = false;
      for (const item of menu.items) {
        group ||= !!item.separator;
        if (!hidden(item)) {
          items.push({ ...item, separator: group && items.length > 0 });
          group = false;
        }
      }
      return { ...menu, items };
    })
    .filter((menu) => menu.items.length > 0);
}
