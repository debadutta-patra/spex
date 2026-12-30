import { describe, expect, it, vi } from "vitest";

import type { ContextManager } from "./context-manager";
import { computeStripWindow, stripCenterFraction, StripGridPane, type StripSlotMeta } from "./strip-grid";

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
    const w0 = computeStripWindow(40, 480, 0, 96);
    expect(w0.firstVisible).toBe(0);
    expect(w0.visibleCount).toBe(5);
    expect(w0.keepEnd - w0.keepStart + 1).toBeLessThanOrEqual(w0.visibleCount + 4);

    const wMid = computeStripWindow(40, 480, 1500, 96);
    expect(wMid.keepEnd - wMid.keepStart + 1).toBeLessThanOrEqual(wMid.visibleCount + 4);

    const wEnd = computeStripWindow(40, 480, 3500, 96);
    expect(wEnd.lastVisible).toBe(39);
    expect(wEnd.keepEnd - wEnd.keepStart + 1).toBeLessThanOrEqual(wEnd.visibleCount + 4);
  });

  it("evicts textures outside visible + 4 as scroll advances", () => {
    const { manager, released } = mockManager();
    const pane = new StripGridPane(manager, { rect: { x: 0, y: 0, width: 480, height: 300 }, stripWidthPx: 92, gapPx: 4 });
    const slots = Array.from({ length: 40 }, (_, i) => ({
      key: `strip-${i}`,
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
    const pane = new StripGridPane(manager, { rect: { x: 58, y: 34, width: 400, height: 300 }, stripWidthPx: 62, gapPx: 4 });
    const slot = (key: string, group: string, text: string, axis: string): StripSlotMeta => ({
      key,
      label: group,
      subLabel: "",
      group,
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
    expect(drawn.find(([t]) => t === "G12")![1]).toBe(58 + (2 * 66 - 4) / 2);
  });
});
