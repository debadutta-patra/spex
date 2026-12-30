// Keeps the user's shell preferences between sessions: recent files, the
// panel layout, the theme, the canvas background, the contour colours, the
// key map and how interleaved experiments are split. Opt-in: a host calls `persistSpexStore` with a Storage
// (`window.localStorage` in the apps); an embedded viewer that does not call
// it writes nothing.

import type { ThemeName } from "@spex/canvas";

import type { KeymapMode } from "../keymap/bindings";
import { type InterleaveChoice, readInterleaveChoices } from "../workspaces/conversion/interleave";
import { canvasThemeOf, readColours, type SavedContourColours, savedColours } from "./canvas-theme";
import { LAYOUT_LIMITS, type LayoutPatch, type LayoutSettings, mergeLayout } from "./layout";
import { canvasSet, MAX_RECENT_FILES, type SpexData, type SpexStore } from "./store";

export const SPEX_STORAGE_KEY = "spex.ui.v1";

export interface PersistedState {
  recentFiles: string[];
  layout: LayoutSettings;
  theme: ThemeName;
  /** The canvas background, where it is set apart from the theme. */
  canvas: ThemeName | null;
  contourColours: SavedContourColours;
  keymapMode: KeymapMode;
  /** "Remember this choice" of the conversion page, by the loops of the pulse program. */
  interleave: readonly InterleaveChoice[];
}

type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

/** Reads what {@link persistSpexStore} saved, dropping anything malformed. */
export function loadPersistedState(storage: KeyValueStorage, key = SPEX_STORAGE_KEY): Partial<PersistedState> {
  let raw: unknown;
  try {
    raw = JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return {};
  }
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const out: Partial<PersistedState> = {};
  const { recentFiles, layout, theme, canvas, contourColours, keymapMode, interleave } = raw as Record<string, unknown>;
  if (Array.isArray(recentFiles)) {
    out.recentFiles = recentFiles.filter((f): f is string => typeof f === "string" && f.trim() !== "").slice(0, MAX_RECENT_FILES);
  }
  if (layout && typeof layout === "object") {
    out.layout = layout as LayoutSettings;
  }
  if (theme === "dark" || theme === "light") {
    out.theme = theme;
  }
  if (canvas === "dark" || canvas === "light") {
    out.canvas = canvas;
  }
  if (readColours(contourColours, "dark")) {
    out.contourColours = contourColours as SavedContourColours;
  }
  if (keymapMode === "classic" || keymapMode === "modern") {
    out.keymapMode = keymapMode;
  }
  if (Array.isArray(interleave)) {
    out.interleave = readInterleaveChoices(interleave);
  }
  return out;
}

/** A panel saved narrower than it may be now (the limit was 160 px, the start 256) starts at its new width. */
function savedLayout(layout: LayoutSettings): LayoutPatch {
  const { width, ...left } = layout.leftPanel ?? {};
  return { ...layout, leftPanel: width >= LAYOUT_LIMITS.leftPanel.min ? { ...left, width } : left };
}

/**
 * Loads saved recent files, layout, theme, canvas background, contour colours,
 * key map and interleave choices into `store`, then saves them whenever they change. Returns an unsubscribe function.
 */
export function persistSpexStore(store: SpexStore, storage: KeyValueStorage, key = SPEX_STORAGE_KEY): () => void {
  const saved = loadPersistedState(storage, key);
  store.setState((s) => {
    const drawn = { ...s, ...canvasSet(s, { theme: saved.theme ?? s.theme, canvas: saved.canvas ?? s.canvas }) };
    const colours = readColours(saved.contourColours, canvasThemeOf(drawn));
    return {
      ...(saved.recentFiles ? { recentFiles: saved.recentFiles } : {}),
      ...(saved.layout ? { layout: mergeLayout(s.layout, savedLayout(saved.layout)) } : {}),
      theme: drawn.theme,
      canvas: drawn.canvas,
      contour: { ...drawn.contour, ...colours },
      ...(saved.keymapMode ? { keymapMode: saved.keymapMode } : {}),
      ...(saved.interleave ? { conversion: { ...s.conversion, interleaveChoices: saved.interleave } } : {}),
    };
  });
  const write = (s: SpexData) => {
    const { recentFiles, layout, theme, canvas, keymapMode } = s;
    const interleave = s.conversion.interleaveChoices;
    const contourColours = savedColours(s.contour, canvasThemeOf(s));
    try {
      storage.setItem(key, JSON.stringify({ recentFiles, layout, theme, canvas, contourColours, keymapMode, interleave } satisfies PersistedState));
    } catch {
      // Storage full or denied (private mode): preferences are not kept.
    }
  };
  return store.subscribe((s, prev) => {
    const colours = (["positiveRamp", "negativeRamp"] as const).some((k) => s.contour[k] !== prev.contour[k]);
    const choices = s.conversion.interleaveChoices !== prev.conversion.interleaveChoices;
    if (colours || choices || (["recentFiles", "layout", "theme", "canvas", "keymapMode"] as const).some((k) => s[k] !== prev[k])) {
      write(s);
    }
  });
}
