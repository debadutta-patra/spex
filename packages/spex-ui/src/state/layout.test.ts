import { describe, expect, it } from "vitest";

import { initialLayout, LAYOUT_LIMITS, mergeLayout } from "./layout";
import { loadPersistedState, persistSpexStore, SPEX_STORAGE_KEY } from "./persist";
import { createSpexStore } from "./store";

class MemoryStorage {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

describe("mergeLayout", () => {
  it("clamps sizes and keeps unknown tabs out", () => {
    const l = mergeLayout(initialLayout(), {
      leftPanel: { width: 5 },
      dock: { height: 1e6, tab: "bogus" as never, open: true },
    });
    expect(l.leftPanel.width).toBe(LAYOUT_LIMITS.leftPanel.min);
    expect(l.dock).toEqual({ open: true, height: LAYOUT_LIMITS.dock.max, tab: "log" });
  });

  it("keeps the old values for non-numbers and non-booleans", () => {
    const base = initialLayout();
    const l = mergeLayout(base, { leftPanel: { width: Number.NaN, open: "yes" as never } });
    expect(l.leftPanel).toEqual(base.leftPanel);
  });
});

describe("store layout", () => {
  it("setLayout merges one region and leaves the other", () => {
    const store = createSpexStore();
    store.getState().actions.setLayout({ dock: { open: true, tab: "script" } });
    expect(store.getState().layout.dock).toMatchObject({ open: true, tab: "script" });
    expect(store.getState().layout.leftPanel).toEqual(initialLayout().leftPanel);
  });
});

describe("persistSpexStore", () => {
  it("saves recent files and layout, and loads them into a new store", () => {
    const storage = new MemoryStorage();
    const a = createSpexStore();
    const stop = persistSpexStore(a, storage);
    a.getState().actions.addRecentFile("a.ft2");
    a.getState().actions.setLayout({ leftPanel: { width: 300, open: false }, dock: { height: 180 } });
    stop();
    a.getState().actions.addRecentFile("not-saved.ft2");

    const b = createSpexStore();
    persistSpexStore(b, storage);
    expect(b.getState().recentFiles).toEqual(["a.ft2"]);
    expect(b.getState().layout.leftPanel).toEqual({ open: false, width: 300 });
    expect(b.getState().layout.dock.height).toBe(180);
  });

  it("ignores malformed data", () => {
    const storage = new MemoryStorage();
    storage.setItem(SPEX_STORAGE_KEY, "{not json");
    expect(loadPersistedState(storage)).toEqual({});
    storage.setItem(SPEX_STORAGE_KEY, JSON.stringify({ recentFiles: ["x", 3, ""], layout: { dock: { height: -1 } } }));
    const store = createSpexStore();
    persistSpexStore(store, storage);
    expect(store.getState().recentFiles).toEqual(["x"]);
    expect(store.getState().layout.dock.height).toBe(LAYOUT_LIMITS.dock.min);
  });
});
