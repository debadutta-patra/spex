import { describe, expect, it, vi } from "vitest";

import type { ContextManager } from "./context-manager";
import { computeStripWindow, StripGridPane } from "./strip-grid";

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
