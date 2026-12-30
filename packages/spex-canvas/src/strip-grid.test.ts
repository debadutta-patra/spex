import { describe, expect, it, vi } from "vitest";

import type { ContextManager } from "./context-manager";
import { computeStripWindow, STRIP_GAPS, stripCenterFraction, StripGridPane, stripLayout, type StripSlotMeta } from "./strip-grid";

function mockManager() {
  const released: string[] = [];
  const uploaded = new Map<string, { key: string; width: number; height: number; tiles: never[]; generation: number }>();
  const gl = {
    getUniformLocation: vi.fn(() => ({})),
  };
  const manager = {
    gl,
    program: vi.fn(() => ({})),
    requestRender: vi.fn(),
    textures: {
      upload: vi.fn((key: string, src: { width: number; height: number }) => {
        const t = { key, width: src.width, height: src.height, tiles: [], generation: 1 };
        uploaded.set(key, t);
        return t;
      }),
      release: vi.fn((key: string) => {
        released.push(key);
        uploaded.delete(key);
      }),
    },
  } as unknown as ContextManager;
  return { manager, released };
}

describe("StripGridPane virtual scrolling", () => {
  it("computes bounded visible + 4 strip windows across 40 strips", () => {
    const offsets = Array.from({ length: 40 }, (_, i) => i * 96);
    const w0 = computeStripWindow(offsets, 92, 480, 0);
    expect(w0.firstVisible).toBe(0);
    expect(w0.visibleCount).toBe(5);
    expect(w0.keepEnd - w0.keepStart + 1).toBeLessThanOrEqual(w0.visibleCount + 4);

    const wMid = computeStripWindow(offsets, 92, 480, 1500);
    expect(wMid.keepEnd - wMid.keepStart + 1).toBeLessThanOrEqual(wMid.visibleCount + 4);

    const wEnd = computeStripWindow(offsets, 92, 480, 3500);
    expect(wEnd.lastVisible).toBe(39);
    expect(wEnd.keepEnd - wEnd.keepStart + 1).toBeLessThanOrEqual(wEnd.visibleCount + 4);
  });

  it("evicts textures outside visible + 4 as scroll advances", () => {
    const { manager, released } = mockManager();
    const pane = new StripGridPane(manager, { rect: { x: 0, y: 0, width: 480, height: 300 }, stripWidthPx: 92 });
    const slots = Array.from({ length: 40 }, (_, i) => ({
      key: `strip-${i}`,
      group: String(i),
      spectrum: { key: "main" },
      label: `R${i + 1}`,
      subLabel: `${(110 + i * 0.2).toFixed(1)}`,
    }));
    pane.setSlots(slots);

    for (let i = 0; i < 40; i++) {
      pane.setScrollLeft(i * 96);
      const win = pane.visibleWindow();
      for (let j = win.keepStart; j <= win.keepEnd; j++) {
        pane.setStripData(`strip-${j}`, { width: 8, height: 16, data: new Float32Array(128) });
      }
      expect(pane.residentTextureCount).toBeLessThanOrEqual(win.visibleCount + 4);
    }
    expect(released.length).toBeGreaterThan(20);
  });
});

describe("the strip's centre", () => {
  it("lies on the peak's point, also where the strip is cut off at the end of the axis", () => {
    // Points 6..13: point 10 is the fifth of eight.
    expect(stripCenterFraction({ point: 10, size: 64 }, 8)).toBeCloseTo(4.5 / 8, 9);
    expect(stripCenterFraction({ point: 9.5, size: 64 }, 9)).toBeCloseTo(5 / 9, 9);
    expect(stripCenterFraction({ point: 1, size: 64 }, 9)).toBeCloseTo(1.5 / 9, 9);
    expect(stripCenterFraction({ point: 62, size: 64 }, 9)).toBeCloseTo(7.5 / 9, 9);
    expect(stripCenterFraction({ point: 80, size: 64 }, 9)).toBeNull();
  });

  it("labels a group once and every strip with its own ppm", () => {
    const { manager } = mockManager();
    (manager as unknown as { theme: object }).theme = {};
    const pane = new StripGridPane(manager, { rect: { x: 58, y: 34, width: 400, height: 300 }, stripWidthPx: 62 });
    const slot = (key: string, group: string, text: string, axis: string): StripSlotMeta => ({
      key,
      label: group,
      subLabel: "",
      group,
      spectrum: { key: "main" },
      center: { text, axis, point: 5, size: 20 },
    });
    pane.setSlots([slot("a", "G12", "8.863", "HN"), slot("b", "G12", "128.7", "15N"), slot("c", "A24", "8.100", "HN"), slot("d", "A24", "119.3", "15N")]);
    const texts: [string, number][] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => (k === "fillText" ? (text: string, x: number) => texts.push([text, x]) : (t[k] ?? (() => undefined))),
      set: (t, k: string, v) => {
        t[k] = v;
        return true;
      },
    });
    pane.drawHud(ctx as unknown as CanvasRenderingContext2D, 460, 380);
    const drawn = texts.filter(([t]) => t);
    expect(drawn.map(([t]) => t)).toEqual(["8.863", "HN", "G12", "128.7", "15N", "8.100", "HN", "A24", "119.3", "15N"]);
    // Over the middle of its two strips.
    expect(drawn.find(([t]) => t === "G12")![1]).toBe(58 + STRIP_GAPS.peak / 2 + (2 * 62 + STRIP_GAPS.view) / 2);

    // What the wheel changed stands at the label, and goes with the reset.
    pane.scaleLevel(1, 1.3);
    pane.scaleLevel(0, 1.3);
    texts.length = 0;
    pane.drawHud(ctx as unknown as CanvasRenderingContext2D, 460, 380);
    expect(texts.map(([t]) => t)).toEqual(expect.arrayContaining(["G12 ×1.7", "A24"]));
    pane.resetLevelScales();
    texts.length = 0;
    pane.drawHud(ctx as unknown as CanvasRenderingContext2D, 460, 380);
    expect(texts.map(([t]) => t)).toContain("G12");
  });

  it("sets peaks apart, less so their spectra, and views least", () => {
    const { manager } = mockManager();
    const slots = ["1", "2"].flatMap((group) =>
      ["ft", "smile"].flatMap((key) => ["x", "y"].map((v) => ({ key: `${key}${v}${group}`, label: group, subLabel: "", group, spectrum: { key } }))),
    );
    const { offsets, width } = stripLayout(slots, 48);
    const gaps = offsets.slice(1).map((x, i) => x - offsets[i]! - 48);
    const { view, spectrum, peak } = STRIP_GAPS;
    expect(gaps).toEqual([view, spectrum, view, peak, view, spectrum, view]);
    expect(width).toBe(8 * 48 + 4 * view + 2 * spectrum + 2 * peak);

    const pane = new StripGridPane(manager, { rect: { x: 0, y: 0, width: 600, height: 300 }, stripWidthPx: 48 });
    pane.setSlots(slots);
    const at = (x: number) => pane.hitStripIndex(x);
    expect(offsets.map((x) => at(x + 20))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // Between two spectra the nearer one, between two peaks none.
    expect([at(offsets[2]! - 2), at(offsets[1]! + 48 + 2)]).toEqual([2, 1]);
    expect([at(offsets[4]! - 15), at(offsets[4]! - 3), at(1)]).toEqual([-1, 4, -1]);
  });
});
