import { describe, expect, it } from "vitest";

import { CLASSIC_BINDINGS, type KeyAction, MODERN_BINDINGS } from "../keymap/bindings";
import {
  CALIBRATE_TOOLTIP,
  keyText,
  type MenuCommand,
  menuItemState,
  menuKey,
  MENUS,
  NOT_YET_TOOLTIP,
  PHASE2_TOOLTIP,
  type MenuSpec,
  SHELL_TOOLTIP,
  visibleMenus,
} from "./menu-table";

const item = (command: MenuCommand) =>
  MENUS.flatMap((m) => m.items).find((i) => i.command === command) ?? { command, label: command };

describe("MENUS", () => {
  it("has nmrDraw's menus in nmrDraw's order", () => {
    expect(MENUS.map((m) => m.label)).toEqual(["File", "Draw", "1D", "Mouse", "Peak", "Proc"]);
  });

  it("marks remaining Phase 2 dotPlot item as Phase 2 and enables Peak and Print/Export items", () => {
    expect(MENUS.find((m) => m.id === "peak")!.items.every((i) => !i.phase2)).toBe(true);
    expect(item("hardCopyPlot").phase2).toBeFalsy();
    expect(item("dotPlot").phase2).toBe(true);
  });

  it("labels each item once per menu", () => {
    for (const m of MENUS) {
      const labels = m.items.map((i) => i.label);
      expect(new Set(labels).size, m.label).toBe(labels.length);
    }
  });
});

describe("menuKey", () => {
  it("shows the Classic nmrDraw letters", () => {
    expect(menuKey("drawContours", "classic")).toBe("d");
    expect(menuKey("drawPixmap", "classic")).toBe("i");
    expect(menuKey("fullView", "classic")).toBe("f");
    expect(menuKey("selectFile", "classic")).toBe("S");
    expect(menuKey("macroEdit", "classic")).toBe("m");
    expect(menuKey("zoomBack", "classic")).toBe("Backspace");
    // P1-25: nmrDraw's letters for the 1D, File and Proc commands.
    for (const [c, k] of [
      ["autoProcess1D", "p"],
      ["nmrPipeCommand", "N"],
      ["append1D", "a"],
      ["slice1DZ", "Z"],
      ["slice1DA", "A"],
      ["extract2DH", "H"],
      ["extract2DV", "V"],
      ["extract2DHA", "G"],
      ["extract2DVA", "U"],
      ["extract2DZA", "Y"],
      ["parameters", "q"],
      ["infoWindow", "I"],
      ["write", "w"],
      ["previousData", "B"],
      ["calibrateAxis", "C"],
      ["shellCommand", "!"],
    ] as const) {
      expect(menuKey(c, "classic"), c).toBe(k);
    }
    expect(menuKey("trial1D", "classic")).toBeNull();
    expect(menuKey("trial1D", "modern")).toBe("t");
    expect(menuKey("convert", "classic")).toBeNull();
  });

  it("follows the Modern keymap, preferring one character", () => {
    expect(menuKey("drawContours", "modern")).toBe("1");
    expect(menuKey("fullView", "modern")).toBe("f");
    expect(menuKey("selectFile", "modern")).toBe("Mod+o");
  });

  it("matches a binding of the same action, so a menu item and its key agree", () => {
    for (const [mode, bindings] of [
      ["classic", CLASSIC_BINDINGS],
      ["modern", MODERN_BINDINGS],
    ] as const) {
      for (const m of MENUS) {
        for (const i of m.items) {
          const key = menuKey(i.command, mode);
          if (key) {
            expect(bindings.some((b) => b.key === key && b.action === (i.command as KeyAction))).toBe(true);
          }
        }
      }
    }
  });
});

describe("keyText", () => {
  it("formats modifiers", () => {
    expect(keyText("d")).toBe("d");
    expect(keyText("Mod+o")).toBe("Ctrl+O");
    expect(keyText("Mod+o", true)).toBe("⌘O");
    expect(keyText("Shift+PageDown")).toBe("Shift+PageDown");
  });
});

describe("menuItemState", () => {
  it("disables Phase 2 items whatever the workspace implements", () => {
    expect(menuItemState(item("dotPlot"), () => true, "D")).toEqual({ enabled: false, tooltip: PHASE2_TOOLTIP });
  });

  it("gives the reason a command cannot run here", () => {
    const reason = "processing needs NMRPipe, which does not run on Windows";
    const available = (c: MenuCommand) => (c === "executeScript" ? { reason } : true);
    expect(menuItemState(item("executeScript"), available, null)).toEqual({ enabled: false, tooltip: reason });
    expect(menuItemState(item("macroEdit"), available, null).enabled).toBe(true);
  });

  it("disables commands the workspace does not implement", () => {
    expect(menuItemState(item("limits2D"), () => false, "L")).toEqual({ enabled: false, tooltip: NOT_YET_TOOLTIP });
  });

  it("shows Shell Command disabled, with the reason, and Calibrate Axis enabled", () => {
    expect(menuItemState(item("calibrateAxis"), () => true, "C")).toEqual({
      enabled: true,
      tooltip: "Calibrate Axis (C)",
    });
    expect(menuItemState(item("shellCommand"), () => true, "!")).toEqual({ enabled: false, tooltip: SHELL_TOOLTIP });
    expect(SHELL_TOOLTIP).toMatch(/invariant 1/);
    expect(CALIBRATE_TOOLTIP).toMatch(/P2-01/);
  });

  it("names the key in the tooltip of an enabled item", () => {
    expect(menuItemState(item("drawContours"), () => true, "d")).toEqual({ enabled: true, tooltip: "Contours (d)" });
    expect(menuItemState(item("convert"), () => true, null).tooltip).toBe("Convert spectrometer data…");
  });
});

describe("visibleMenus", () => {
  it("shows everything when nothing is hidden", () => {
    const all = visibleMenus(() => false);
    expect(all.map((m) => m.id)).toEqual(MENUS.map((m) => m.id));
    expect(all.flatMap((m) => m.items.map((i) => i.command))).toEqual(MENUS.flatMap((m) => m.items.map((i) => i.command)));
  });

  it("drops an empty menu, and moves a group's separator to its first item left", () => {
    const menus: MenuSpec[] = [
      { id: "file", label: "File", items: [{ command: "selectFile", label: "Open" }] },
      {
        id: "draw",
        label: "Draw",
        items: [
          { command: "drawContours", label: "a", separator: true },
          { command: "drawPixmap", label: "b" },
          { command: "drawBoth", label: "c", separator: true },
          { command: "limits2D", label: "d" },
        ],
      },
    ];
    const show = (...hidden: MenuCommand[]) =>
      visibleMenus((i) => hidden.includes(i.command), menus).map((m) => m.items.map((i) => (i.separator ? `|${i.label}` : i.label)).join(""));
    expect(show("selectFile")).toEqual(["ab|cd"]);
    expect(show("selectFile", "drawBoth")).toEqual(["ab|d"]);
    expect(show("selectFile", "drawContours", "drawPixmap")).toEqual(["cd"]);
    expect(show("drawContours", "drawPixmap", "drawBoth", "limits2D")).toEqual(["Open"]);
  });
});
