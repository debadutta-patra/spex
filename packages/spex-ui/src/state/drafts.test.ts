import { describe, expect, it } from "vitest";

import {
  dropDraft,
  hasScriptEdits,
  hasUnsavedWork,
  keepDraft,
  keptDraft,
  keptObject,
  scriptDraftKey,
  subscribeUnsavedWork,
  unsavedWork,
} from "./drafts";
import { createSpexStore } from "./store";

describe("drafts", () => {
  it("keeps values per store and key", () => {
    const a = createSpexStore();
    const b = createSpexStore();
    expect(keptDraft(a, "peaks")).toBeUndefined();
    keepDraft(a, "peaks", { n: 3 }, "x");
    expect(keptDraft(a, "peaks")).toEqual({ n: 3 });
    expect(keptDraft(b, "peaks")).toBeUndefined();
    expect(keptDraft(a, "table")).toBeUndefined();
    dropDraft(a, "peaks");
    expect(keptDraft(a, "peaks")).toBeUndefined();
  });

  it("reports unsaved work until it is saved or dropped", () => {
    const store = createSpexStore();
    expect(hasUnsavedWork(store)).toBe(false);
    keepDraft(store, "peaks", 1, "x");
    keepDraft(store, "table", 2, "table t.tab");
    keepDraft(store, "peaks", 1, null);
    expect(hasUnsavedWork(store)).toBe(true);
    expect(unsavedWork(store)).toEqual(["table t.tab"]);
    dropDraft(store, "table");
    expect(hasUnsavedWork(store)).toBe(false);
  });

  it("tells a host when unsaved work appears or goes, and only then", () => {
    const store = createSpexStore();
    const seen: string[][] = [];
    const stop = subscribeUnsavedWork(store, () => seen.push(unsavedWork(store)));
    keepDraft(store, "table", 1, null);
    keepDraft(store, "table", 2, "table t.tab");
    keepDraft(store, "table", 3, "table t.tab");
    keepDraft(createSpexStore(), "table", 1, "of another viewer");
    keepDraft(store, "peaks", 1, "peaks");
    dropDraft(store, "table");
    dropDraft(store, "nothing");
    expect(seen).toEqual([["table t.tab"], ["table t.tab", "peaks"], ["peaks"]]);
    stop();
    dropDraft(store, "peaks");
    expect(seen).toHaveLength(3);
  });

  it("knows which scripts have edits", () => {
    const store = createSpexStore();
    keepDraft(store, scriptDraftKey("a/nmrproc.com"), { text: "x", savedText: "" }, "x");
    expect(hasScriptEdits(store, "a/nmrproc.com")).toBe(true);
    expect(hasScriptEdits(store, "b/nmrproc.com")).toBe(false);
    expect(hasScriptEdits(store, null)).toBe(false);
  });

  it("makes a kept object once per store", () => {
    const store = createSpexStore();
    const make = () => ({});
    expect(keptObject(store, "task", make)).toBe(keptObject(store, "task", make));
    expect(keptObject(createSpexStore(), "task", make)).not.toBe(keptObject(store, "task", make));
    expect(keptObject(null, "task", make)).not.toBe(keptObject(null, "task", make));
    expect(hasUnsavedWork(store)).toBe(false);
  });

  it("does nothing without a store (a workspace embedded on its own)", () => {
    keepDraft(null, "table", 1, "x");
    dropDraft(null, "table");
    expect(keptDraft(null, "table")).toBeUndefined();
  });
});
