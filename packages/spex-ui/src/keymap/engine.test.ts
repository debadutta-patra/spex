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
