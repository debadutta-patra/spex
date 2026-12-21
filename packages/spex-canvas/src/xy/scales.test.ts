import { describe, expect, it } from "vitest";

import { autoDomain, dataToNorm, normToData, xyTicks } from "./scales";
import { hitTestSeries, selectRowsInRect, type XySeriesSpec } from "./xy-pane";

describe("XYPlot scales and ticks (P3-01)", () => {
  it("round-trips linear and log10 coordinates cleanly", () => {
    expect(dataToNorm(5, 0, 10, "linear")).toBeCloseTo(0.5, 10);
    expect(normToData(0.5, 0, 10, "linear")).toBeCloseTo(5, 10);

    expect(dataToNorm(100, 10, 1000, "log")).toBeCloseTo(0.5, 10);
    expect(normToData(0.5, 10, 1000, "log")).toBeCloseTo(100, 8);
    expect(Number.isNaN(dataToNorm(0, 10, 1000, "log"))).toBe(true);
    expect(Number.isNaN(dataToNorm(-5, 10, 1000, "log"))).toBe(true);
  });

  it("computes autoDomain including error bars and skipping NaN / non-positive log points", () => {
    const dom = autoDomain(
      [
        {
          x: new Float32Array([10, 100, Number.NaN, 1000]),
          y: new Float32Array([200, 50, 999, 10]),
          yError: new Float32Array([20, 5, 0, 2]),
        },
      ],
      "linear",
      "linear",
      0,
    );
    expect(dom.xMin).toBe(10);
    expect(dom.xMax).toBe(1000);
    expect(dom.yMin).toBe(8);
    expect(dom.yMax).toBe(220);

    const logDom = autoDomain(
      [
        {
          x: new Float32Array([-5, 1, 100]),
          y: new Float32Array([10, 10, 1000]),
        },
      ],
      "log",
      "log",
      0,
    );
    expect(logDom.xMin).toBeCloseTo(1, 6);
    expect(logDom.xMax).toBeCloseTo(100, 6);
    expect(logDom.yMin).toBeCloseTo(10, 6);
    expect(logDom.yMax).toBeCloseTo(1000, 6);
  });

  it("generates monotonic linear and log ticks inside [0, 1]", () => {
    const lin = xyTicks(0, 100, "linear", 5);
    expect(lin.length).toBeGreaterThanOrEqual(4);
    expect(lin[0]!.value).toBe(0);
    expect(lin[lin.length - 1]!.value).toBe(100);

    const log = xyTicks(1, 1000, "log", 5);
    expect(log.map((t) => t.value)).toEqual([1, 10, 100, 1000]);
    expect(log[1]!.norm).toBeCloseTo(1 / 3, 6);
  });
});

describe("XYPlot brush-to-row mapping and hit-testing (P3-01)", () => {
  const plot = { x: 100, y: 50, width: 400, height: 200 };
  const domain = { xMin: 0, xMax: 100, yMin: 0, yMax: 100 };
  const series: XySeriesSpec[] = [
    {
      id: "y1",
      label: "G12",
      x: new Float32Array([10, 30, 50, 80]),
      y: new Float32Array([90, 70, 50, 20]),
      rowIndices: new Int32Array([2, 5, 7, 9]),
      mode: "scatter+line",
      color: [0.3, 0.7, 1.0, 1.0],
    },
    {
      id: "fit",
      label: "Fit",
      x: new Float32Array([10, 30, 50, 80]),
      y: new Float32Array([90, 70, 50, 20]),
      mode: "line",
      color: [1.0, 0.6, 0.2, 1.0],
      isOverlay: true,
    },
  ];

  it("maps a screen brush rectangle to exact sorted source table row indices and ignores overlays", () => {
    // x in [0..40] => screen x in [100..260]; y in [60..100] => screen y in [50..130].
    const selected = selectRowsInRect(series, plot, domain, "linear", "linear", {
      x0: 100,
      y0: 50,
      x1: 260,
      y1: 130,
    });
    expect(selected).toEqual([2, 5]);
  });

  it("hit-tests the nearest non-overlay point in screen space", () => {
    // Point index 2 (row 7) is at (50, 50) -> screen (300, 150).
    const hit = hitTestSeries(series, plot, domain, "linear", "linear", 302, 148, 8);
    expect(hit).not.toBeNull();
    expect(hit!.rowIndex).toBe(7);
    expect(hit!.seriesId).toBe("y1");
    expect(hitTestSeries(series, plot, domain, "linear", "linear", 495, 55, 8)).toBeNull();
  });
});
