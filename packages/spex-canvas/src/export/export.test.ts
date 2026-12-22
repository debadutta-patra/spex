import { describe, expect, it } from "vitest";

import { type AxisCalibration, axisTicksInRange, niceTickStep } from "../axis";
import { NMRDRAW_NEGATIVE_RAMP, NMRDRAW_POSITIVE_RAMP } from "../color";
import { formatTick } from "../hud";
import { type ContourLevels, contourLevelHeights, contourLevelIndex } from "../levels";
import { extractContours } from "./marching-squares";
import { exportEps, exportPdf, exportSvg, prepareVectorScene, type VectorExportScene } from "./vector-exporter";

function syntheticPlane(nx = 32, ny = 24): Float32Array {
  const data = new Float32Array(nx * ny);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const dx1 = x - 10;
      const dy1 = y - 8;
      const dx2 = x - 22;
      const dy2 = y - 16;
      const p1 = 100 / (1 + (dx1 * dx1 + dy1 * dy1) / 4);
      const p2 = -80 / (1 + (dx2 * dx2 + dy2 * dy2) / 4);
      data[y * nx + x] = p1 + p2;
    }
  }
  return data;
}

const CAL: [AxisCalibration, AxisCalibration] = [
  { size: 32, swHz: 3200, origHz: 4800, obsMhz: 800 },
  { size: 24, swHz: 2400, origHz: 8500, obsMhz: 80 },
];

const LEVELS: ContourLevels = { fhi: 10, mult: 1.8, plev: 4, nlev: 3 };

describe("P2-04 VectorExporter (marching-squares, SVG, PDF, EPS)", () => {
  const data = syntheticPlane();
  const scene: VectorExportScene = {
    widthPt: 640,
    heightPt: 480,
    view: { x0: 2, x1: 29, y0: 2, y1: 21 },
    calibration: CAL,
    axisLabels: ["HN", "N15"],
    layers: [
      {
        id: "base",
        plane: { width: 32, height: 24, data },
        calibration: CAL,
        levels: LEVELS,
        positiveRamp: NMRDRAW_POSITIVE_RAMP,
        negativeRamp: NMRDRAW_NEGATIVE_RAMP,
      },
    ],
    peaks: [{ xPoint: 10, yPoint: 8, xPpm: 8.6, yPpm: 125.0, negative: false, label: "G12" }],
    includePeaks: true,
    includeLabels: true,
  };

  it("extracts contours matching Contour2DShader level heights and indices, clipped to view", () => {
    const groups = extractContours(
      { width: 32, height: 24, data },
      LEVELS,
      scene.view,
      NMRDRAW_POSITIVE_RAMP,
      NMRDRAW_NEGATIVE_RAMP,
    );
    const heights = contourLevelHeights(LEVELS);
    expect(groups).toHaveLength(heights.positive.length + heights.negative.length);
    for (const g of groups) {
      // Every height lands on its exact contourLevelIndex!
      const expectedIdx = g.negative ? -(g.levelIndex + 1) : g.levelIndex + 1;
      expect(contourLevelIndex(g.height, LEVELS)).toBe(expectedIdx);
      for (const pl of g.polylines) {
        for (const [x, y] of pl) {
          expect(x).toBeGreaterThanOrEqual(scene.view.x0 - 1e-6);
          expect(x).toBeLessThanOrEqual(scene.view.x1 + 1e-6);
          expect(y).toBeGreaterThanOrEqual(scene.view.y0 - 1e-6);
          expect(y).toBeLessThanOrEqual(scene.view.y1 + 1e-6);
        }
      }
    }
  });

  it("exports SVG with exact axisTicksInRange labels, clipped polylines, and matching PDF/EPS polyline counts", () => {
    const prepared = prepareVectorScene(scene);
    expect(prepared.totalPolylines).toBeGreaterThan(5);

    const svg = exportSvg(scene);
    expect(svg).toContain("<svg");
    expect(svg).toContain("G12");

    // Check SVG X tick labels match axisTicksInRange verbatim.
    const expectedXTicks = axisTicksInRange(CAL[0], scene.view.x0, scene.view.x1, 6, "ppm");
    const stepX = expectedXTicks.length > 1 ? Math.abs(expectedXTicks[1]!.value - expectedXTicks[0]!.value) : niceTickStep(1, 1);
    const svgXTickLabels = Array.from(svg.matchAll(/<text data-axis="x"[^>]*>([^<]+)<\/text>/g)).map((m) => m[1]);
    expect(svgXTickLabels).toEqual(expectedXTicks.map((t) => formatTick(t.value, stepX)));

    const svgContourPolylines = (svg.match(/<polyline stroke="/g) ?? []).length;
    expect(svgContourPolylines).toBe(prepared.totalPolylines);

    // PDF structure & matching contour stroke count
    const pdfBytes = exportPdf(scene);
    const pdfText = new TextDecoder("latin1").decode(pdfBytes);
    expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdfText).toContain("xref\n");
    expect(pdfText).toContain("startxref\n");
    expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdfText).toContain("(G12) Tj");
    const pdfClipBlock = pdfText.slice(pdfText.indexOf("re W n"), pdfText.indexOf("\nQ\n"));
    const pdfContourCount = (pdfClipBlock.match(/ l S/g) ?? []).length;
    expect(pdfContourCount).toBe(svgContourPolylines);

    // EPS structure, BoundingBox, and matching contour stroke count
    const eps = exportEps(scene);
    expect(eps).toContain("%!PS-Adobe-3.0 EPSF-3.0");
    expect(eps).toContain("%%BoundingBox: 0 0 640 480");
    expect(eps).toContain("(G12) show");
    const epsClipBlock = eps.slice(eps.indexOf("rectclip"), eps.indexOf("grestore"));
    const epsContourCount = (epsClipBlock.match(/ lineto stroke/g) ?? []).length;
    expect(epsContourCount).toBe(svgContourPolylines);
  });

  it("exports P3-01 XY plot scenes with error bars in SVG, PDF 1.4, and EPS Level 2", () => {
    const xyScene = {
      kind: "xy" as const,
      widthPt: 600,
      heightPt: 400,
      domain: { xMin: 0, xMax: 1600, yMin: 0, yMax: 1100 },
      xScale: "linear" as const,
      yScale: "linear" as const,
      axisLabels: ["DELAY_MS", "INTENSITY_G12"] as [string, string],
      title: "T1 Decay",
      series: [
        {
          id: "g12",
          label: "INTENSITY_G12",
          x: new Float32Array([10, 150, 400, 850, 1500]),
          y: new Float32Array([988, 776, 565, 300, 99]),
          yError: new Float32Array([28, 31, 27, 32, 28]),
          mode: "scatter+line" as const,
          color: "#2563eb",
        },
      ],
    };

    const svg = exportSvg(xyScene);
    expect(svg).toContain("<svg");
    expect(svg).toContain("DELAY_MS");
    expect(svg).toContain("INTENSITY_G12");
    expect((svg.match(/data-errorbar="1"/g) ?? []).length).toBe(5);
    expect((svg.match(/<circle /g) ?? []).length).toBeGreaterThanOrEqual(5);

    const pdfBytes = exportPdf(xyScene);
    const pdfText = new TextDecoder("latin1").decode(pdfBytes);
    expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdfText).toContain("xref\n");
    expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdfText).toContain("(DELAY_MS) Tj");

    const eps = exportEps(xyScene);
    expect(eps).toContain("%!PS-Adobe-3.0 EPSF-3.0");
    expect(eps).toContain("%%BoundingBox: 0 0 600 400");
    expect(eps).toContain("(DELAY_MS) show");
  });
});
