import { describe, expect, it } from "vitest";

import { CLASSIC_BINDINGS, MODERN_BINDINGS } from "./bindings";
import { conflictingKeys, KeymapEngine, parseKeySpec } from "./engine";

describe("parseKeySpec", () => {
  it("parses modifiers and the lone plus key", () => {
    expect(parseKeySpec("+")).toMatchObject({ key: "+", ctrl: false, mod: false });
    expect(parseKeySpec("Mod+o")).toMatchObject({ key: "o", mod: true });
    expect(parseKeySpec("Alt+ArrowLeft")).toMatchObject({ key: "ArrowLeft", alt: true });
    expect(parseKeySpec("Ctrl++")).toMatchObject({ key: "+", ctrl: true });
  });
});

describe("KeymapEngine", () => {
  it("resolves classic nmrDraw letters case-sensitively", () => {
    const k = new KeymapEngine("classic");
    expect(k.resolve({ key: "f" })).toBe("fullView");
    expect(k.resolve({ key: "F", shiftKey: true })).toBe("slice1DFull");
    expect(k.resolve({ key: "d" })).toBe("drawContours");
    expect(k.resolve({ key: "i" })).toBe("drawPixmap");
    expect(k.resolve({ key: "+", shiftKey: true })).toBe("contourUp");
    expect(k.resolve({ key: "-" })).toBe("contourDown");
    expect(k.resolve({ key: "f", ctrlKey: true })).toBeNull();
  });

  it("switches tables with the mode", () => {
    const k = new KeymapEngine("classic");
    expect(k.resolve({ key: "2" })).toBe("toggle2D");
    expect(k.resolve({ key: "Home" })).toBeNull();
    k.setMode("modern");
    expect(k.mode).toBe("modern");
    expect(k.resolve({ key: "2" })).toBe("drawPixmap");
    expect(k.resolve({ key: "Home" })).toBe("fullView");
    expect(k.resolve({ key: "i" })).toBeNull();
    expect(k.resolve({ key: "o", ctrlKey: true })).toBe("selectFile");
    expect(k.resolve({ key: "o", metaKey: true })).toBe("selectFile");
    expect(k.resolve({ key: "o", ctrlKey: true, metaKey: true })).toBeNull();
    expect(k.resolve({ key: "ArrowLeft", altKey: true })).toBe("zoomBack");
    expect(k.resolve({ key: "ArrowLeft", shiftKey: true })).toBeNull();
  });

  it("has no conflicting keys and records a source for every binding", () => {
    expect(conflictingKeys(CLASSIC_BINDINGS)).toEqual([]);
    expect(conflictingKeys(MODERN_BINDINGS)).toEqual([]);
    for (const b of [...CLASSIC_BINDINGS, ...MODERN_BINDINGS]) {
      expect(b.source).toBeTruthy();
    }
    expect(CLASSIC_BINDINGS.filter((b) => b.source === "convention")).toEqual([]);
  });
});

describe("P1-07b bindings", () => {
  it("steps planes with PageUp/PageDown in both modes (Shift for A)", () => {
    for (const mode of ["classic", "modern"] as const) {
      const k = new KeymapEngine(mode);
      expect(k.resolve({ key: "PageDown" })).toBe("planeNextZ");
      expect(k.resolve({ key: "PageUp" })).toBe("planePrevZ");
      expect(k.resolve({ key: "PageDown", shiftKey: true })).toBe("planeNextA");
      expect(k.resolve({ key: "PageUp", shiftKey: true })).toBe("planePrevA");
    }
  });

  it("keeps nmrDraw's own letters for slices, phasing, trial and macro in classic mode", () => {
    const k = new KeymapEngine("classic");
    expect(k.resolve({ key: "h" })).toBe("slice1DHorizontal");
    expect(k.resolve({ key: "v" })).toBe("slice1DVertical");
    expect(k.resolve({ key: "b" })).toBe("slice1DBoth");
    expect(k.resolve({ key: "$", shiftKey: true })).toBe("phaseSettings");
    expect(k.resolve({ key: "p" })).toBe("autoProcess1D");
    expect(k.resolve({ key: "m" })).toBe("macroEdit");
    // Plane stepping has no nmrDraw key: it is marked as a spex addition.
    expect(CLASSIC_BINDINGS.filter((b) => b.action.startsWith("plane")).every((b) => b.source === "spex")).toBe(true);
  });

  it("offers the same tools in modern mode", () => {
    const k = new KeymapEngine("modern");
    expect(k.resolve({ key: "]" })).toBe("planeNextZ");
    expect(k.resolve({ key: "[" })).toBe("planePrevZ");
    expect(k.resolve({ key: "p" })).toBe("phaseSettings");
    expect(k.resolve({ key: "t" })).toBe("autoProcess1D");
    expect(k.resolve({ key: "M", shiftKey: true })).toBe("macroEdit");
    expect(k.resolve({ key: "Delete" })).toBe("delete1D");
  });
});
