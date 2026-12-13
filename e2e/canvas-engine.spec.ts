// @spex/canvas engine (P1-06): WebGL2 visual snapshots and interaction checks
// against packages/spex-canvas/harness, which renders a deterministic
// synthetic plane in one WebGL2 context (main 2D pane + X/Y projection panes)
// under a Canvas 2D HUD.
import { expect, type Page, test } from "@playwright/test";

import type { Camera2D, ContextManager } from "../packages/spex-canvas/src/index";

/** Served by the third webServer in playwright.config.ts. */
const HARNESS = "http://127.0.0.1:5198/";

interface Stats {
  frames: number;
  uploads: number;
  texturesCreated: number;
  tiles: number;
  panes: string[];
  maxTextureSize: number;
}

/** What packages/spex-canvas/harness/main.ts exposes as window.spexHarness. */
interface HarnessHandle {
  manager: ContextManager;
  camera: Camera2D;
  peak: { x: number; y: number };
  plot: { x: number; y: number; width: number; height: number };
  mainPanePixels(): string;
  renderNow(): void;
  errors(): number[];
  stats(): Stats;
}

declare global {
  interface Window {
    spexHarness?: HarnessHandle;
  }
}

async function open(page: Page, query: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(`${HARNESS}?${query}`);
  const canvas = page.getByTestId("gl-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-gl-errors", "0");
  await expect(canvas).toHaveAttribute("data-state", "ready");
  return problems;
}

const stats = (page: Page) => page.evaluate(() => window.spexHarness!.stats());
const pixels = (page: Page) => page.evaluate(() => window.spexHarness!.mainPanePixels());
const glErrors = (page: Page) => page.evaluate(() => window.spexHarness!.errors());

/** Fraction of RGBA pixels differing by more than `tolerance` in any channel. */
function diffRatio(a: string, b: string, tolerance = 2): number {
  const pa = Buffer.from(a, "base64");
  const pb = Buffer.from(b, "base64");
  expect(pa.length).toBe(pb.length);
  let differing = 0;
  for (let i = 0; i < pa.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs(pa[i + c]! - pb[i + c]!) > tolerance) {
        differing++;
        break;
      }
    }
  }
  return differing / (pa.length / 4);
}

/** Moves the mouse to plot coordinates (CSS px from the main pane's top-left). */
async function plotMouse(page: Page, x: number, y: number) {
  const box = await page.getByTestId("hud-canvas").boundingBox();
  const plot = await page.evaluate(() => window.spexHarness!.plot);
  await page.mouse.move(box!.x + plot.x + x, box!.y + plot.y + y);
}

test("contour mode: logarithmic iso-contours in one WebGL2 context", async ({ page }) => {
  const problems = await open(page, "scene=contour");
  const s = await stats(page);
  expect(s.panes).toEqual(["main", "x-proj", "y-proj"]);
  expect(s.tiles).toBe(1);
  await expect(page.getByTestId("stage")).toHaveScreenshot("contour.png");
  expect(await glErrors(page)).toEqual([]);
  expect(problems).toEqual([]);
});

test("pixmap mode: LUT raster with high ppm at the left and bottom", async ({ page }) => {
  const problems = await open(page, "scene=pixmap");
  // The tallest (positive) peak must draw at its camera position: point 0 is
  // the left of X and the bottom of Y.
  const probe = await page.evaluate(() => {
    const h = window.spexHarness!;
    const s = h.camera.pointToScreen(h.peak.x, h.peak.y);
    const ppm = h.camera.screenToPpm(s.x, s.y);
    h.renderNow();
    const gl = h.manager.gl;
    const px = new Uint8Array(4);
    gl.readPixels(Math.floor(h.plot.x + s.x), Math.floor(gl.drawingBufferHeight - h.plot.y - s.y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const mirrored = h.camera.pointToScreen(383 - h.peak.x, 191 - h.peak.y);
    return { rgb: Array.from(px.slice(0, 3)), ppm, s, mirrored, peak: h.peak };
  });
  expect(probe.rgb[0], JSON.stringify(probe)).toBeGreaterThan(200);
  // Screen x grows as ppm falls; screen y grows (downwards) as ppm falls.
  expect(probe.ppm.x).toBeCloseTo(10.5 - (4.5 * (probe.peak.x + 1)) / 384, 6);
  expect(probe.ppm.y).toBeCloseTo(135 - (35 * (probe.peak.y + 1)) / 192, 6);
  await expect(page.getByTestId("stage")).toHaveScreenshot("pixmap.png");
  expect(await glErrors(page)).toEqual([]);
  expect(problems).toEqual([]);
});

test("zoomed camera: rubber-band zoom, slices, crosshair, pivot and history", async ({ page }) => {
  const problems = await open(page, "scene=contour&slices=1&pivot=1");
  const full = await pixels(page);
  const before = await page.evaluate(() => window.spexHarness!.camera.view);

  // Rubber-band from the plot's upper left towards its centre.
  await plotMouse(page, 60, 40);
  await page.mouse.down();
  await plotMouse(page, 160, 110);
  await plotMouse(page, 260, 180);
  await page.mouse.up();
  const after = await page.evaluate(() => ({
    view: window.spexHarness!.camera.view,
    depth: window.spexHarness!.camera.historyDepth,
  }));
  expect(after.depth).toBe(1);
  expect(after.view.x0).toBeGreaterThan(before.x0);
  expect(after.view.x1).toBeLessThan(before.x1);
  expect(after.view.y1).toBeLessThan(before.y1);

  // Crosshair and readout: the left edge of the box is the high-ppm side.
  await plotMouse(page, 200, 120);
  await expect(page.getByTestId("readout")).toHaveText(/^\d+\.\d{3} ppm, \d+\.\d{2} ppm$/);
  await expect(page.getByTestId("stage")).toHaveScreenshot("zoomed.png");

  // Back restores the full view exactly.
  await page.keyboard.press("b");
  expect(diffRatio(await pixels(page), full, 0)).toBe(0);
  expect(await glErrors(page)).toEqual([]);
  expect(problems).toEqual([]);
});

test("tiling above the tile limit renders like a single texture", async ({ page }) => {
  await open(page, "scene=both");
  const single = await pixels(page);
  expect((await stats(page)).tiles).toBe(1);

  const problems = await open(page, "scene=both&tile=48");
  const s = await stats(page);
  // 384 x 192 points in tiles of at most 48 texels overlapping by 2.
  expect(s.tiles).toBe(9 * 5);
  // Each tile is its own quad, so varyings (and with them contour anti-aliasing)
  // can round differently by a few levels, notably on SwiftShader; a seam would
  // differ far more, along whole columns or rows.
  expect(diffRatio(await pixels(page), single, 16)).toBeLessThan(0.002);
  expect(problems).toEqual([]);
});

test("changing contour levels is a uniform-only update", async ({ page }) => {
  const problems = await open(page, "scene=contour");
  const before = await pixels(page);
  const s0 = await stats(page);
  await page.keyboard.press("+");
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const s1 = await stats(page);
  expect(s1.frames).toBeGreaterThan(s0.frames);
  expect(s1.uploads).toBe(s0.uploads);
  expect(s1.texturesCreated).toBe(s0.texturesCreated);
  expect(diffRatio(await pixels(page), before)).toBeGreaterThan(0.001);
  expect(await glErrors(page)).toEqual([]);
  expect(problems).toEqual([]);
});
