// Keeps the user's shell preferences between sessions: recent files, the
// panel layout and the theme. Opt-in: a host calls `persistSpexStore` with a Storage
// (`window.localStorage` in the apps); an embedded viewer that does not call
// it writes nothing.

import type { ThemeName } from "@spex/canvas";

import { LAYOUT_LIMITS, type LayoutPatch, type LayoutSettings, mergeLayout } from "./layout";
import { MAX_RECENT_FILES, type SpexStore, themeSet } from "./store";

export const SPEX_STORAGE_KEY = "spex.ui.v1";

export interface PersistedState {
  recentFiles: string[];
  layout: LayoutSettings;
  theme: ThemeName;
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
  const { recentFiles, layout, theme } = raw as Record<string, unknown>;
  if (Array.isArray(recentFiles)) {
    out.recentFiles = recentFiles.filter((f): f is string => typeof f === "string" && f.trim() !== "").slice(0, MAX_RECENT_FILES);
  }
  if (layout && typeof layout === "object") {
    out.layout = layout as LayoutSettings;
  }
  if (theme === "dark" || theme === "light") {
    out.theme = theme;
  }
  return out;
}

/** A panel saved narrower than it may be now (the limit was 160 px, the start 256) starts at its new width. */
function savedLayout(layout: LayoutSettings): LayoutPatch {
  const { width, ...left } = layout.leftPanel ?? {};
  return { ...layout, leftPanel: width >= LAYOUT_LIMITS.leftPanel.min ? { ...left, width } : left };
}

/**
 * Loads saved recent files, layout and theme into `store`, then saves them
 * whenever they change. Returns an unsubscribe function.
 */
export function persistSpexStore(store: SpexStore, storage: KeyValueStorage, key = SPEX_STORAGE_KEY): () => void {
  const saved = loadPersistedState(storage, key);
  store.setState((s) => ({
    ...(saved.recentFiles ? { recentFiles: saved.recentFiles } : {}),
    ...(saved.layout ? { layout: mergeLayout(s.layout, savedLayout(saved.layout)) } : {}),
    ...(saved.theme ? themeSet(s, saved.theme) : {}),
  }));
  const write = (state: PersistedState) => {
    try {
      storage.setItem(key, JSON.stringify({ recentFiles: state.recentFiles, layout: state.layout, theme: state.theme }));
    } catch {
      // Storage full or denied (private mode): preferences are not kept.
    }
  };
  return store.subscribe((s, prev) => {
    if (s.recentFiles !== prev.recentFiles || s.layout !== prev.layout || s.theme !== prev.theme) {
      write(s);
    }
  });
}
