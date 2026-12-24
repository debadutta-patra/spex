import { describe, expect, it } from "vitest";

import { presetRamps } from "./canvas-theme";
import { initialLayout, LAYOUT_LIMITS, mergeLayout } from "./layout";
import { loadPersistedState, persistSpexStore, SPEX_STORAGE_KEY } from "./persist";
import { createSpexStore, defaultRamps } from "./store";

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

  it("remembers where the script editor is, through patches of other parts", () => {
    const docked = mergeLayout(initialLayout(), { editor: { docked: true } });
    expect(docked.editor).toEqual({ docked: true });
    expect(mergeLayout(docked, { dock: { open: true } }).editor).toEqual({ docked: true });
    expect(mergeLayout(docked, { editor: { docked: "no" as never } }).editor).toEqual({ docked: true });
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

describe("setTheme", () => {
  it("changes the contour colours the user has not chosen, and no others", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    const mine = { hueStart: 0.1, hueEnd: 0.2, saturation: 0.5, value: 0.5 };
    actions.setContourRamps({ negativeRamp: mine });
    actions.setTheme("light");
    expect(store.getState().contour.positiveRamp).toEqual(defaultRamps("light").positiveRamp);
    expect(store.getState().contour.negativeRamp).toEqual(mine);
    actions.setTheme("dark");
    expect(store.getState().contour.positiveRamp).toEqual(defaultRamps("dark").positiveRamp);
    expect(store.getState().contour.negativeRamp).toEqual(mine);
  });
});

describe("persistSpexStore", () => {
  it("saves recent files, layout and theme, and loads them into a new store", () => {
    const storage = new MemoryStorage();
    const a = createSpexStore();
    const stop = persistSpexStore(a, storage);
    a.getState().actions.addRecentFile("a.ft2");
    a.getState().actions.setLayout({ leftPanel: { width: 300, open: false }, dock: { height: 180 } });
    a.getState().actions.setTheme("light");
    stop();
    a.getState().actions.addRecentFile("not-saved.ft2");

    const b = createSpexStore();
    persistSpexStore(b, storage);
    expect(b.getState().recentFiles).toEqual(["a.ft2"]);
    expect(b.getState().layout.leftPanel).toEqual({ open: false, width: 300 });
    expect(b.getState().layout.dock.height).toBe(180);
    // With the theme come its contour colours.
    expect(b.getState().theme).toBe("light");
    expect(b.getState().contour).toMatchObject(defaultRamps("light"));
  });

  it("saves a canvas background set apart from the theme, with its contour colours", () => {
    const storage = new MemoryStorage();
    const a = createSpexStore();
    persistSpexStore(a, storage);
    a.getState().actions.toggleCanvas();
    const b = createSpexStore();
    persistSpexStore(b, storage);
    expect(b.getState()).toMatchObject({ theme: "dark", canvas: "light", contour: defaultRamps("light") });
    // Saved before there was a canvas background: it follows the theme.
    storage.setItem(SPEX_STORAGE_KEY, JSON.stringify({ theme: "light" }));
    const c = createSpexStore();
    persistSpexStore(c, storage);
    expect(c.getState()).toMatchObject({ theme: "light", canvas: null, contour: defaultRamps("light") });
  });

  it("saves the contour colours: a set with its shades for the canvas, and the user's own", () => {
    const storage = new MemoryStorage();
    const a = createSpexStore();
    persistSpexStore(a, storage);
    a.getState().actions.setContourRamps(presetRamps("nmrdraw", "dark"));
    a.getState().actions.setTheme("light");
    const b = createSpexStore();
    persistSpexStore(b, storage);
    expect(b.getState().contour).toMatchObject(presetRamps("nmrdraw", "light"));

    const mine = { hueStart: 0.1, hueEnd: 0.2, saturation: 0.5, value: 0.5 };
    b.getState().actions.setContourRamps({ negativeRamp: mine });
    const c = createSpexStore();
    persistSpexStore(c, storage);
    expect(c.getState().contour).toMatchObject({ positiveRamp: presetRamps("nmrdraw", "light").positiveRamp, negativeRamp: mine });

    storage.setItem(SPEX_STORAGE_KEY, JSON.stringify({ contourColours: "pink" }));
    const d = createSpexStore();
    persistSpexStore(d, storage);
    expect(d.getState().contour).toMatchObject(defaultRamps("dark"));
  });

  it("saves the key map", () => {
    const storage = new MemoryStorage();
    const a = createSpexStore();
    persistSpexStore(a, storage);
    a.getState().actions.setKeymapMode("modern");
    const b = createSpexStore();
    persistSpexStore(b, storage);
    expect(b.getState().keymapMode).toBe("modern");
    storage.setItem(SPEX_STORAGE_KEY, JSON.stringify({ keymapMode: "emacs" }));
    const c = createSpexStore();
    persistSpexStore(c, storage);
    expect(c.getState().keymapMode).toBe("classic");
  });

  it("starts a panel saved narrower than it may be now at the new width", () => {
    const storage = new MemoryStorage();
    storage.setItem(SPEX_STORAGE_KEY, JSON.stringify({ layout: { ...initialLayout(), leftPanel: { open: false, width: 256 } } }));
    const store = createSpexStore();
    persistSpexStore(store, storage);
    expect(store.getState().layout.leftPanel).toEqual({ open: false, width: initialLayout().leftPanel.width });
  });

  it("ignores malformed data", () => {
    const storage = new MemoryStorage();
    storage.setItem(SPEX_STORAGE_KEY, "{not json");
    expect(loadPersistedState(storage)).toEqual({});
    storage.setItem(SPEX_STORAGE_KEY, JSON.stringify({ recentFiles: ["x", 3, ""], layout: { dock: { height: -1 } }, theme: "pink", canvas: "pink" }));
    const store = createSpexStore();
    persistSpexStore(store, storage);
    expect(store.getState().recentFiles).toEqual(["x"]);
    expect(store.getState().layout.dock.height).toBe(LAYOUT_LIMITS.dock.min);
    expect(store.getState()).toMatchObject({ theme: "dark", canvas: null });
  });
});
