import { describe, expect, it } from "vitest";

import { KEYMAPS, type KeymapMode } from "../keymap/bindings";
import { withKey } from "./key-hint";
import { shortcutGroups } from "./shortcuts";

describe.each<KeymapMode>(["classic", "modern"])("shortcutGroups, %s", (mode) => {
  const groups = shortcutGroups(mode, () => true);
  const items = groups.flatMap((g) => g.items);

  it("lists every action of the key map once, with all of its keys", () => {
    expect(items.map((i) => i.action).sort()).toEqual([...new Set(KEYMAPS[mode].map((b) => b.action))].sort());
    expect(items.flatMap((i) => i.keys)).toHaveLength(KEYMAPS[mode].length);
  });

  it("does not repeat the key in the text", () => {
    expect(items.filter((i) => /^.\) /.test(i.label))).toEqual([]);
  });
});

it("puts commands under their menu and leaves out those that do nothing here", () => {
  const groups = shortcutGroups("classic", (a) => a !== "drawPixmap");
  const draw = groups.find((g) => g.title === "Draw")!.items;
  expect(draw.find((i) => i.action === "drawContours")).toEqual({ action: "drawContours", keys: ["d"], label: "Contours" });
  expect(draw.some((i) => i.action === "drawPixmap")).toBe(false);
  expect(shortcutGroups("classic", () => false)).toEqual([]);
});

it("tooltips name the key of the map in use, or none", () => {
  expect(withKey("Full", "fullView", "classic", false)).toBe("Full (f)");
  expect(withKey("Noise", "estimateNoise", "classic", false)).toBe("Noise (T)");
  expect(withKey("Noise", "estimateNoise", "modern", false)).toBe("Noise");
  expect(withKey("Dock", "toggleDock", "modern", false)).toBe("Dock (Ctrl+J)");
  expect(withKey("Dock", "toggleDock", "modern", true)).toBe("Dock (⌘J)");
});
