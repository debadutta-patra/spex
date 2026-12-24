// Key binding tables for the KeymapEngine: Classic nmrDraw and Modern.
//
// CLASSIC bindings are not guessed. Each one records where it was read from:
//
//   [menu]  The menu command text compiled into the 64-bit nmrDraw executable
//           of the NMRPipe install, `$NMRBASE/nmrbin.linux239_64/nmrdraw64.exe`
//           (read with `strings`; the binary was never run). nmrDraw labels
//           every menu command with its keyboard letter, e.g. "d) Contours",
//           "f) 2D Full", "+) Increment Contour".
//   [man]   `$NMRBASE/man/man1/nmrDraw.1`, section "ENTERING COMMANDS IN
//           NMRDRAW" ("d" for Contours), "RUNNING AND EXITING NMRDRAW" ("Q"),
//           and "THE PEAK MENU" ("[" and "]").
//
// The man page explains the convention: "the command can be selected by
// typing d (lower-case d), as indicated at the beginning of the Command
// Text", with keyboard focus in the spectral graphics area. Letters are case
// sensitive ("f" is 2D Full, "F" is 1D Full).
//
// Bindings marked `spex` have no nmrDraw equivalent and are spex additions;
// they use keys nmrDraw leaves unbound. Plane stepping is one of them: in
// nmrDraw the Z and A planes are stepped with the command panel's Z: and A:
// widgets (`nmrDraw.1`, "THE COMMAND PANEL"), which have no keyboard letter.
//
// MODERN bindings follow common viewer conventions (image viewers, plotting
// libraries, map viewers): Home / f for full view, Backspace or Alt+Left for
// "back", +/= and - for level stepping, number keys for display modes, arrow
// keys to pan, Escape to cancel, Mod+O to open a file. Mouse: left-drag zooms
// to a box, the wheel zooms about the pointer, middle-drag or Shift+left-drag
// pans (the same in both modes).

/**
 * Everything a key can ask for. The workspace implements a subset; the
 * others belong to later tickets (Phase 2: peaks, extraction, export) and
 * are reported as "not available yet" when pressed.
 */
export type KeyAction =
  // Display
  | "drawContours"
  | "drawPixmap"
  | "drawBoth"
  | "dotPlot"
  | "clearGraphics"
  | "eraseScreen"
  | "fullView"
  | "zoomBack"
  | "toggle2D"
  | "colors2D"
  | "limits2D"
  | "settings2D"
  | "estimateNoise"
  | "updateDisplay"
  | "contourUp"
  | "contourDown"
  | "toggleAspectLock"
  | "panLeft"
  | "panRight"
  | "panUp"
  | "panDown"
  // Mouse modes
  | "mouseZoom2D"
  | "mouseLocation2D"
  | "mouseExit"
  | "cancel"
  // File
  | "read"
  | "readOnly"
  | "selectFile"
  | "previousData"
  | "parameters"
  | "calibrateAxis"
  | "macroEdit"
  | "hardCopyPlot"
  | "infoWindow"
  | "quit"
  | "write"
  // 1D slices and planes (P1-07b)
  | "slice1DHorizontal"
  | "slice1DVertical"
  | "slice1DBoth"
  | "slice1DZ"
  | "slice1DA"
  | "slice1DLocation"
  | "slice1DZoom"
  | "slice1DFull"
  | "toggle1D"
  | "append1D"
  | "delete1D"
  | "axisToggle1D"
  | "settings1D"
  | "phaseSettings"
  | "extract2DH"
  | "extract2DV"
  | "extract2DHA"
  | "extract2DVA"
  | "extract2DZA"
  | "drawAllPlanes"
  | "planeNextZ"
  | "planePrevZ"
  | "planeNextA"
  | "planePrevA"
  // Processing and peaks (later phases)
  | "autoProcess1D"
  | "trial1D"
  | "nmrPipeCommand"
  | "shellCommand"
  | "peakDetection"
  | "peakEdit"
  | "drawLabels"
  | "eraseLabels"
  | "help"
  | "toggleDock";

export type KeymapMode = "classic" | "modern";

export type BindingSource = "menu" | "man" | "menu+man" | "spex" | "convention";

export interface KeyBinding {
  /**
   * The key as `KeyboardEvent.key` reports it, optionally prefixed by
   * modifiers: `Ctrl+`, `Alt+`, `Meta+`, `Shift+` or `Mod+` (Ctrl, or Cmd on
   * macOS). Printable single characters already encode Shift ("F" vs "f").
   */
  key: string;
  action: KeyAction;
  /** The menu text or a short description. */
  label: string;
  source: BindingSource;
}

const menu = (key: string, action: KeyAction, label: string): KeyBinding => ({
  key,
  action,
  label: `${key}) ${label}`,
  source: "menu",
});

/**
 * Classic nmrDraw bindings, in the order of the menu strings in
 * nmrdraw64.exe. Commands that exist only on the X11 panel and have no spex
 * meaning are left out: ",) Raise Panel", "&) Development", "M) MVA
 * Analysis", "<) Classify (Dist)", ">) Classify (KMat)", "|) Run ROI
 * Script", "6)"-"9) Convert …", "j) Adjust", "n) Choose", "o) Close Pipe".
 */
export const CLASSIC_BINDINGS: readonly KeyBinding[] = [
  // Command panel
  menu("+", "contourUp", "Increment Contour"),
  menu("-", "contourDown", "Decrement Contour"),
  menu("$", "phaseSettings", "Phase Settings"),
  // File menu
  menu("r", "read", "Read"),
  menu("R", "readOnly", "Read Only"),
  menu("S", "selectFile", "Select File"),
  menu("B", "previousData", "Previous Data"),
  menu("q", "parameters", "Parameters"),
  menu("C", "calibrateAxis", "Calibrate Axis"),
  menu("m", "macroEdit", "Macro Edit"),
  menu("P", "hardCopyPlot", "Hard Copy Plot"),
  menu("I", "infoWindow", "Info Window"),
  menu("w", "write", "Write"),
  { key: "Q", action: "quit", label: "Q) Quit the Program", source: "menu+man" },
  // Draw menu
  { key: "d", action: "drawContours", label: "d) Contours", source: "menu+man" },
  menu("i", "drawPixmap", "PixMap"),
  menu("D", "dotPlot", "Dot Plot"),
  menu("c", "clearGraphics", "Clear Graphics"),
  menu("x", "eraseScreen", "Erase Screen"),
  menu("f", "fullView", "2D Full"),
  menu("2", "toggle2D", "2D Toggle"),
  menu("k", "colors2D", "2D Colors"),
  menu("T", "estimateNoise", "Estimate Noise"),
  menu("L", "limits2D", "2D Limits"),
  menu("t", "settings2D", "2D Settings"),
  menu("u", "updateDisplay", "Update Display"),
  menu("O", "drawAllPlanes", "Draw All Planes"),
  // Mouse menu
  menu("h", "slice1DHorizontal", "1D Horizontal"),
  menu("v", "slice1DVertical", "1D Vertical"),
  menu("b", "slice1DBoth", "1D Both"),
  menu("Z", "slice1DZ", "1D Z-Axis"),
  menu("A", "slice1DA", "1D A-Axis"),
  menu("l", "mouseLocation2D", "2D Location"),
  menu("@", "slice1DLocation", "1D Location"),
  menu(".", "slice1DZoom", "1D Zoom"),
  menu("z", "mouseZoom2D", "2D Zoom"),
  menu("e", "mouseExit", "Exit Mode"),
  // 1D menu
  menu("a", "append1D", "Append 1D"),
  menu("#", "delete1D", "Delete 1D"),
  menu("F", "slice1DFull", "1D Full"),
  menu("1", "toggle1D", "1D Toggle"),
  menu("H", "extract2DH", "Extract 2D HZ"),
  menu("V", "extract2DV", "Extract 2D VZ"),
  menu("G", "extract2DHA", "Extract 2D HA (4D)"),
  menu("U", "extract2DVA", "Extract 2D VA (4D)"),
  menu("Y", "extract2DZA", "Extract 2D ZA (4D)"),
  menu("/", "axisToggle1D", "Axis Toggle"),
  menu("s", "settings1D", "1D Settings"),
  // Peak menu
  menu("K", "peakDetection", "Peak Detection"),
  { key: "[", action: "drawLabels", label: "[) Draw Labels", source: "menu+man" },
  { key: "]", action: "eraseLabels", label: "]) Erase Labels", source: "menu+man" },
  menu("%", "peakEdit", "Peak Edit"),
  // Proc menu
  menu("p", "autoProcess1D", "Auto-Process 1D"),
  menu("N", "nmrPipeCommand", "NMRPipe Command"),
  menu("!", "shellCommand", "Shell Command"),
  menu("?", "help", "Help"),
  // spex additions (nmrDraw has no zoom history or aspect lock key)
  { key: "Backspace", action: "zoomBack", label: "Zoom back (previous view)", source: "spex" },
  { key: "Escape", action: "cancel", label: "Cancel the zoom box", source: "spex" },
  // spex additions for the command panel's Z: and A: widgets
  { key: "PageDown", action: "planeNextZ", label: "Next Z plane", source: "spex" },
  { key: "PageUp", action: "planePrevZ", label: "Previous Z plane", source: "spex" },
  { key: "Shift+PageDown", action: "planeNextA", label: "Next A plane (4D)", source: "spex" },
  { key: "Shift+PageUp", action: "planePrevA", label: "Previous A plane (4D)", source: "spex" },
  { key: "Mod+j", action: "toggleDock", label: "Open or collapse the dock", source: "spex" },
];

export const MODERN_BINDINGS: readonly KeyBinding[] = [
  { key: "f", action: "fullView", label: "Full view", source: "convention" },
  { key: "Home", action: "fullView", label: "Full view", source: "convention" },
  { key: "Backspace", action: "zoomBack", label: "Back to the previous view", source: "convention" },
  { key: "Alt+ArrowLeft", action: "zoomBack", label: "Back to the previous view", source: "convention" },
  { key: "+", action: "contourUp", label: "Raise the lowest contour", source: "convention" },
  { key: "=", action: "contourUp", label: "Raise the lowest contour", source: "convention" },
  { key: "-", action: "contourDown", label: "Lower the lowest contour", source: "convention" },
  { key: "_", action: "contourDown", label: "Lower the lowest contour", source: "convention" },
  { key: "1", action: "drawContours", label: "Contours", source: "convention" },
  { key: "2", action: "drawPixmap", label: "Pixmap", source: "convention" },
  { key: "3", action: "drawBoth", label: "Contours over pixmap", source: "convention" },
  { key: "a", action: "toggleAspectLock", label: "Lock the aspect ratio", source: "convention" },
  { key: "ArrowLeft", action: "panLeft", label: "Pan left", source: "convention" },
  { key: "ArrowRight", action: "panRight", label: "Pan right", source: "convention" },
  { key: "ArrowUp", action: "panUp", label: "Pan up", source: "convention" },
  { key: "ArrowDown", action: "panDown", label: "Pan down", source: "convention" },
  { key: "Escape", action: "cancel", label: "Cancel the zoom box", source: "convention" },
  { key: "Mod+o", action: "selectFile", label: "Open a file", source: "convention" },
  { key: "Mod+j", action: "toggleDock", label: "Open or collapse the dock", source: "convention" },
  { key: "r", action: "read", label: "Reload the file", source: "convention" },
  { key: "?", action: "help", label: "Help", source: "convention" },
  { key: "PageDown", action: "planeNextZ", label: "Next Z plane", source: "convention" },
  { key: "PageUp", action: "planePrevZ", label: "Previous Z plane", source: "convention" },
  { key: "]", action: "planeNextZ", label: "Next Z plane", source: "convention" },
  { key: "[", action: "planePrevZ", label: "Previous Z plane", source: "convention" },
  { key: "Shift+PageDown", action: "planeNextA", label: "Next A plane (4D)", source: "convention" },
  { key: "Shift+PageUp", action: "planePrevA", label: "Previous A plane (4D)", source: "convention" },
  { key: "}", action: "planeNextA", label: "Next A plane (4D)", source: "convention" },
  { key: "{", action: "planePrevA", label: "Previous A plane (4D)", source: "convention" },
  { key: "h", action: "slice1DHorizontal", label: "Horizontal slice at the pointer", source: "convention" },
  { key: "v", action: "slice1DVertical", label: "Vertical slice at the pointer", source: "convention" },
  { key: "b", action: "slice1DBoth", label: "Both slices at the pointer", source: "convention" },
  { key: "Delete", action: "delete1D", label: "Remove the slices", source: "convention" },
  { key: "p", action: "phaseSettings", label: "Phasing", source: "convention" },
  { key: "t", action: "trial1D", label: "1D trial processing", source: "convention" },
  { key: "M", action: "macroEdit", label: "Edit the .com script", source: "convention" },
];

export const KEYMAPS: Readonly<Record<KeymapMode, readonly KeyBinding[]>> = {
  classic: CLASSIC_BINDINGS,
  modern: MODERN_BINDINGS,
};
