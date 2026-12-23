import { describe, expect, it } from "vitest";

import { TRACE_COLUMNS_PER_PT, traceLines } from "./trace-lines";

const PLOT = { x: 20, y: 10, width: 100, height: 50 };
const whole = (n: number): [number, number] => [-0.5, n - 0.5];

describe("traceLines", () => {
  it("puts every point of a short trace where the plot draws it", () => {
    const data = new Float32Array([0, 5, 10, -10]);
    const [line, ...rest] = traceLines({ data, along: whole(4), valueRange: [-10, 10] }, PLOT);
    expect(rest).toEqual([]);
    // Points sit in the middle of their cell; the top of the plot is the smaller y.
    expect(line).toEqual([
      [32.5, 35],
      [57.5, 22.5],
      [82.5, 10],
      [107.5, 60],
    ]);
  });

  it("keeps the visible points and one more at each end", () => {
    const data = new Float32Array(100).map((_, i) => i);
    const [line] = traceLines({ data, along: [10.5, 20.5], valueRange: [0, 100] }, PLOT);
    expect(line).toHaveLength(12);
    expect(line![0]![0]).toBeLessThan(PLOT.x);
    expect(line!.at(-1)![0]).toBeGreaterThan(PLOT.x + PLOT.width);
  });

  it("starts at firstIndex and follows a reversed axis", () => {
    const data = new Float32Array([1, 2]);
    const [line] = traceLines({ data, firstIndex: 5, along: [10, 0], valueRange: [0, 2] }, PLOT);
    expect(line).toEqual([
      [70, 35],
      [60, 10],
    ]);
  });

  it("reduces a long FID to the page's columns without losing a peak", () => {
    const n = 1 << 19;
    const data = new Float32Array(n).map((_, i) => Math.exp(-i / 1e5) * Math.cos(i * 1.3));
    // Peaks of one point, up and down.
    data[300_001] = 7;
    data[300_777] = -6;
    const [line, ...rest] = traceLines({ data, along: whole(n), valueRange: [-10, 10] }, PLOT);
    expect(rest).toEqual([]);
    const columns = PLOT.width * TRACE_COLUMNS_PER_PT;
    expect(line!.length).toBeLessThanOrEqual(2 * columns);
    expect(line!.length).toBeGreaterThan(1.9 * columns);
    const y = (v: number) => PLOT.y + (1 - (v + 10) / 20) * PLOT.height;
    const x = (i: number) => PLOT.x + ((i + 0.5) / n) * PLOT.width;
    expect(line).toContainEqual([x(300_001), y(7)]);
    expect(line).toContainEqual([x(300_777), y(-6)]);
    // Every column reaches its own extremes, and the line never runs backwards.
    for (let c = 0; c < columns; c += 37) {
      const inColumn = (px: number) => Math.floor((px - PLOT.x) * TRACE_COLUMNS_PER_PT) === c;
      const near = Array.from({ length: Math.ceil(n / columns) + 4 }, (_, k) => Math.floor((c * n) / columns) - 2 + k);
      const expected = near.filter((i) => i >= 0 && inColumn(x(i))).map((i) => y(data[i]!));
      const drawn = line!.filter(([px]) => inColumn(px)).map(([, py]) => py);
      expect(Math.min(...drawn)).toBe(Math.min(...expected));
      expect(Math.max(...drawn)).toBe(Math.max(...expected));
    }
    expect(line!.every(([px], i) => i === 0 || px > line![i - 1]![0])).toBe(true);
  });

  it("cuts what lies far outside the plot and leaves the rest in its place", () => {
    // Zoomed in on the noise: the peak is a million plot heights tall.
    const data = new Float32Array([0, 1e6, 0, -1e6, 0]);
    const [line] = traceLines({ data, along: [0, 4], valueRange: [0, 1] }, PLOT);
    const ys = line!.map(([, y]) => y);
    expect(Math.min(...ys)).toBe(PLOT.y - PLOT.height);
    expect(Math.max(...ys)).toBe(PLOT.y + 2 * PLOT.height);
    // The flank still crosses the plot where the uncut line does: next to point 0.
    const [start, cut] = line!;
    expect(start).toEqual([20, 60]);
    expect((cut![0] - start![0]) / (cut![1] - start![1])).toBeCloseTo(25 / (-1e6 * PLOT.height), 9);
  });

  it("interrupts the line at values that are not finite", () => {
    const data = new Float32Array([1, 2, NaN, 3, Infinity, 4, 5, 6]);
    const lines = traceLines({ data, along: whole(8), valueRange: [0, 10] }, PLOT);
    // The single point between the gaps draws nothing.
    expect(lines.map((l) => l.length)).toEqual([2, 3]);
  });

  it("draws nothing without two points or a range", () => {
    const data = new Float32Array([1, 2, 3]);
    expect(traceLines({ data: data.subarray(0, 1), along: [0, 1], valueRange: [0, 1] }, PLOT)).toEqual([]);
    expect(traceLines({ data, along: [1, 1], valueRange: [0, 1] }, PLOT)).toEqual([]);
    expect(traceLines({ data, along: [0, 2], valueRange: [1, 1] }, PLOT)).toEqual([]);
    expect(traceLines({ data, along: [10, 20], valueRange: [0, 1] }, PLOT)).toEqual([]);
  });
});
