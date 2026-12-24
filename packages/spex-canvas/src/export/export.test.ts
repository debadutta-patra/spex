import { describe, expect, it } from "vitest";

import { type AxisCalibration, axisTicksInRange, niceTickStep } from "../axis";
import { fadedRamp, NMRDRAW_NEGATIVE_RAMP, NMRDRAW_POSITIVE_RAMP } from "../color";
import { formatTick } from "../hud";
import { type ContourLevels, contourLevelHeights, contourLevelIndex } from "../levels";
import { extractContours } from "./marching-squares";
import { exportEps, exportPdf, exportSvg, prepareVectorScene, type TraceVectorExportScene, type VectorExportScene } from "./vector-exporter";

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

  it("writes a scheme's levels as opacity in SVG, and as they look on the page in PDF and EPS", () => {
    const faded: VectorExportScene = {
      ...scene,
      background: "#ffffff",
      layers: [{ ...scene.layers[0]!, positiveRamp: fadedRamp("#0000ff", 0.6), negativeRamp: fadedRamp("#ff0000", 0.6) }],
    };
    const svg = exportSvg(faded);
    expect(svg).toContain('stroke="#0000ff" stroke-opacity="0.60"');
    expect(svg).toMatch(/stroke="#0000ff" points/);
    // Negative contours are drawn over positive ones.
    expect(svg.indexOf('stroke="#ff0000"')).toBeGreaterThan(svg.lastIndexOf('stroke="#0000ff"'));
    const pdf = new TextDecoder("latin1").decode(exportPdf(faded));
    expect(pdf).toContain("0.40 0.40 1.00 RG");
    expect(pdf).toContain("0.00 0.00 1.00 RG");
    expect(exportEps(faded)).toContain("0.40 0.40 1.00 setrgbcolor");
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

describe("a 1D file's plot (SVG, PDF, EPS)", () => {
  const cal: AxisCalibration = { size: 64, swHz: 6400, origHz: 1600, obsMhz: 800 };
  const data = new Float32Array(64).map((_, i) => 100 / (1 + ((i - 20) / 2) ** 2));
  const scene: TraceVectorExportScene = {
    kind: "trace1d",
    widthPt: 640,
    heightPt: 480,
    view: { x0: 9.5, x1: 40.5 },
    calibration: cal,
    axisLabel: "1H",
    axisUnit: "ppm",
    traces: [
      { id: "slice-x", data, along: [9.5, 40.5], valueRange: [-20, 120], color: [0.4, 0.2, 0, 1] },
      { id: "zero-x", data: new Float32Array(2), along: [0, 1], valueRange: [-20, 120], color: [1, 0.5, 0, 0.8] },
    ],
  };
  const pdfText = (s: TraceVectorExportScene) => new TextDecoder("latin1").decode(exportPdf(s));
  /** The points of every line inside the plot's clip, y up from the page's bottom. */
  const svgLines = (svg: string) =>
    Array.from(svg.matchAll(/<polyline [^>]*points="([^"]+)"/g)).map((m) => m[1]!.split(" ").map((p) => p.split(",").map(Number)));
  const pathLines = (text: string, point: RegExp) =>
    text
      .split("\n")
      .filter((l) => / (S|stroke)$/.test(l))
      .map((l) => Array.from(l.matchAll(point)).map((m) => [Number(m[1]), Number(m[2])]));

  it("writes the same lines in all three formats: the trace and its zero line", () => {
    const svg = svgLines(exportSvg(scene));
    // Points 9 to 41: those in view and one more at each end.
    expect(svg.map((l) => l.length)).toEqual([33, 2]);
    const plot = prepareVectorScene(scene).plot;
    const zero = plot.y + plot.height * (1 - 20 / 140);
    expect(svg[1]!.map((p) => p[1])).toEqual([Number(zero.toFixed(2)), Number(zero.toFixed(2))]);
    expect(svg[1]!.map((p) => p[0])).toEqual([plot.x, plot.x + plot.width]);

    const pdf = pdfText(scene);
    const eps = exportEps(scene);
    const clipped = [
      pathLines(pdf.slice(pdf.indexOf("re W n"), pdf.indexOf("\nQ\n")), /(\S+) (\S+) [ml]\b/g),
      pathLines(eps.slice(eps.indexOf("rectclip"), eps.indexOf("grestore")), /(\S+) (\S+) (?:moveto|lineto)/g),
    ];
    for (const lines of clipped) {
      expect(lines.map((l) => l.length)).toEqual([33, 2]);
      lines.forEach((l, i) =>
        l.forEach(([x, y], j) => {
          expect(x).toBe(svg[i]![j]![0]);
          expect(y).toBeCloseTo(480 - svg[i]![j]![1]!, 2);
        }),
      );
    }
  });

  it.each(["ppm", "hz", "pts"] as const)("has the plot's X axis in %s and no Y axis", (axisUnit) => {
    const s = { ...scene, axisUnit };
    const svg = exportSvg(s);
    const ticks = axisTicksInRange(cal, 9.5, 40.5, 6, axisUnit);
    const step = Math.abs(ticks[1]!.value - ticks[0]!.value);
    const labels = ticks.map((t) => formatTick(t.value, step));
    expect(Array.from(svg.matchAll(/<text data-axis="x"[^>]*>([^<]+)</g)).map((m) => m[1])).toEqual(labels);
    expect(svg).not.toContain('data-axis="y"');
    const title = { ppm: "1H (ppm)", hz: "1H (Hz)", pts: "1H (pts)" }[axisUnit];
    // The only texts are the tick labels and the X title.
    expect(svg.match(/<text /g)).toHaveLength(labels.length + 1);
    expect(svg).toContain(`>${title}</text>`);
    const texts = [...labels, title.replace("(", "\\(").replace(")", "\\)")];
    expect(Array.from(pdfText(s).matchAll(/ Td \((.*)\) Tj ET/g)).map((m) => m[1])).toEqual(texts);
    expect(pdfText(s)).not.toContain(" Tm ");
    expect(Array.from(exportEps(s).matchAll(/moveto \((.*)\) show/g)).map((m) => m[1])).toEqual(texts);
    expect(exportEps(s)).not.toContain("rotate");
  });

  it("mixes a transparent colour with the page, as PDF and EPS lines are opaque", () => {
    // 0.8 of (1, 0.5, 0) over white, and over black.
    expect(exportSvg(scene)).toContain('stroke="#ff9933"');
    expect(pdfText(scene)).toContain("1.00 0.60 0.20 RG");
    expect(exportEps({ ...scene, background: "#000000" })).toContain("0.80 0.40 0.00 setrgbcolor");
  });

  it("stays small for a FID of half a million points", () => {
    const n = 1 << 19;
    const fid = new Float32Array(n).map((_, i) => Math.exp(-i / 1e5) * Math.cos(i * 1.3));
    const long: TraceVectorExportScene = {
      ...scene,
      view: { x0: -0.5, x1: n - 0.5 },
      calibration: { ...cal, size: n },
      axisUnit: "pts",
      traces: [{ ...scene.traces[0]!, data: fid, along: [-0.5, n - 0.5], valueRange: [-1, 1] }],
    };
    expect(exportSvg(long).length).toBeLessThan(100_000);
    expect(exportPdf(long).length).toBeLessThan(100_000);
    expect(exportEps(long).length).toBeLessThan(150_000);
  });
});
