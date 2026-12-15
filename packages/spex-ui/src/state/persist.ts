// Keeps the user's shell preferences between sessions: recent files and the
// panel layout. Opt-in: a host calls `persistSpexStore` with a Storage
// (`window.localStorage` in the apps); an embedded viewer that does not call
// it writes nothing.

import { type LayoutSettings, mergeLayout } from "./layout";
import { MAX_RECENT_FILES, type SpexStore } from "./store";

export const SPEX_STORAGE_KEY = "spex.ui.v1";

export interface PersistedState {
  recentFiles: string[];
  layout: LayoutSettings;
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
  const { recentFiles, layout } = raw as Record<string, unknown>;
  if (Array.isArray(recentFiles)) {
    out.recentFiles = recentFiles.filter((f): f is string => typeof f === "string" && f.trim() !== "").slice(0, MAX_RECENT_FILES);
  }
  if (layout && typeof layout === "object") {
    out.layout = layout as LayoutSettings;
  }
  return out;
}

/**
 * Loads saved recent files and layout into `store`, then saves them whenever
 * they change. Returns an unsubscribe function.
 */
export function persistSpexStore(store: SpexStore, storage: KeyValueStorage, key = SPEX_STORAGE_KEY): () => void {
  const saved = loadPersistedState(storage, key);
  store.setState((s) => ({
    ...(saved.recentFiles ? { recentFiles: saved.recentFiles } : {}),
    ...(saved.layout ? { layout: mergeLayout(s.layout, saved.layout) } : {}),
  }));
  const write = (state: PersistedState) => {
    try {
      storage.setItem(key, JSON.stringify({ recentFiles: state.recentFiles, layout: state.layout }));
    } catch {
      // Storage full or denied (private mode): preferences are not kept.
    }
  };
  return store.subscribe((s, prev) => {
    if (s.recentFiles !== prev.recentFiles || s.layout !== prev.layout) {
      write(s);
    }
  });
}
