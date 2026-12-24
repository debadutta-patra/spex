// P1-14: the command row's X/Y/Z/A fields and axis units. A time-domain file
// reads in points and opens as nmrDraw's Dot Plot at its levels, a processed one in
// ppm; the unit menus and Draw ▸ Units change the ticks and the
// cursor readout. With SPEX_NMRPIPE=1, the FID is processed with
// fixtures/golden/nmrproc.com (on a scratch copy) and the output is in ppm.
//
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = { spexNmrDraw: { store: SpexStore }; __SPEX_DEV__: { commits: number } };

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p114";
const scratch = path.join(golden, SCRATCH);

async function openWorkspace(page: Page, file: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(`/?file=${encodeURIComponent(file)}`);
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas, (await page.getByRole("status").textContent()) ?? "").toHaveAttribute("data-state", "ready");
  await expect(canvas).toHaveAttribute("data-gl-errors", "0");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw && !!(window as unknown as Partial<W>).__SPEX_DEV__);
  return problems;
}

async function openFile(page: Page, file: string) {
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Open…/ }).click();
  await page.getByLabel("Spectrum path").fill(file);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByRole("status")).toContainText(file);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
}

async function hoverPlot(page: Page, fx: number, fy: number) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
}

/** Largest |value| of the rows spex shows of a 2D FID that is complex in X: the real vector of every stored row. */
function largestShown(file: string): number {
  const bytes = readFileSync(file);
  const floats = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const nx = floats[99]!; // FDSIZE
  let largest = 0;
  for (let at = 512; at < floats.length; at += 2 * nx) {
    for (const v of floats.subarray(at, at + nx)) {
      largest = Math.max(largest, Math.abs(v));
    }
  }
  return largest;
}

/** The values spex shows of that FID, and the share of dots nmrDraw's rule gives them: 1 − First/|v| of each. */
function dotShare(file: string, first: number): number {
  const bytes = readFileSync(file);
  const floats = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const nx = floats[99]!;
  let [sum, n] = [0, 0];
  for (let at = 512; at < floats.length; at += 2 * nx) {
    for (const v of floats.subarray(at, at + nx)) {
      sum += Math.max(0, 1 - first / Math.abs(v));
      n++;
    }
  }
  return sum / n;
}

/** The share of a plot's pixels that are blue (positive dots) or grey (negative ones). */
async function dotsDrawn(page: Page): Promise<number> {
  const png = (await page.getByTestId("spex-plane-canvas").screenshot()).toString("base64");
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    // The data fill the plot up to its frame; what lies outside is background.
    const { data: rgba, width, height } = ctx.getImageData(0, 0, image.width, image.height);
    const lit = (x: number, y: number) => Math.max(...rgba.subarray(4 * (y * width + x), 4 * (y * width + x) + 3)) > 90;
    const cols = Array.from({ length: width }, (_, x) => x).filter((x) => Array.from({ length: height }, (_, y) => lit(x, y)).filter(Boolean).length > 5);
    const rows = Array.from({ length: height }, (_, y) => y).filter((y) => Array.from({ length: width }, (_, x) => lit(x, y)).filter(Boolean).length > 5);
    const [x0, x1, y0, y1] = [cols[0]!, cols.at(-1)!, rows[0]!, rows.at(-1)!];
    let n = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        n += lit(x, y) ? 1 : 0;
      }
    }
    return n / ((x1 - x0 + 1) * (y1 - y0 + 1));
  }, png);
}

const viewer = (page: Page) => page.getByTestId("spex-viewer");
const readout = (page: Page) => page.getByTestId("spex-cursor-readout");
const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);

test("a FID opens in points with nmrDraw's levels; units switch per axis and from Draw ▸ Units", async ({ page }) => {
  const problems = await openWorkspace(page, "2d_hypercomplex.fid");
  const root = page.getByTestId("spex-nmrdraw");

  // Time-domain defaults: points on both axes, and a Dot Plot from the lowest
  // of ten levels of each sign, the highest at the largest point.
  await expect(viewer(page)).toHaveAttribute("data-units", "pts,pts");
  await expect(root).toHaveAttribute("data-draw-mode", "dot");
  const levels = await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().contour.levels!);
  expect(levels).toMatchObject({ mult: 1.3, plev: 10, nlev: 10 });
  expect((levels.fhi * 1.3 ** 10) / largestShown(path.join(golden, "2d_hypercomplex.fid"))).toBeCloseTo(1, 6);
  await expect(page.getByLabel("Positive levels")).toHaveValue("10");
  await expect(page.getByLabel("Negative levels")).toHaveValue("10");
  // As many dots as nmrDraw's rule gives.
  expect(Math.abs((await dotsDrawn(page)) - dotShare(path.join(golden, "2d_hypercomplex.fid"), levels.fhi))).toBeLessThan(0.02);
  // Draw ▸ PixMap is the grey image of |v|.
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("i");
  await expect(root).toHaveAttribute("data-draw-mode", "pixmap");
  const pixmap = await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().pixmap);
  expect(pixmap).toMatchObject({ abs: true, lut: "grayscale" });
  await expect(page.getByTestId("spex-title")).toHaveText(/^2D, Plane: \.\/2d_hypercomplex\.fid \(\d+x2\)\(\d+x2\)$/);
  await expect(page.getByLabel("X unit")).toHaveValue("pts");
  await expect(page.getByLabel("Y unit")).toHaveValue("pts");

  // X/Y follow the cursor without React commits; the readout is in points.
  const commits0 = await commits(page);
  await hoverPlot(page, 0.25, 0.75);
  await expect(readout(page)).toHaveText(/^\w+: \d+ pts \| \w+: \d+ pts \| Int: /);
  const [px, py] = ((await readout(page).textContent()) ?? "").match(/\d+(?= pts)/g)!;
  await expect(page.getByTestId("spex-x-point")).toHaveValue(px!);
  await expect(page.getByTestId("spex-y-point")).toHaveValue(py!);
  await hoverPlot(page, 0.6, 0.3);
  await expect(page.getByTestId("spex-x-point")).not.toHaveValue(px!);
  expect(await commits(page)).toBe(commits0);

  // Typing a position places the crosshair there.
  await page.getByLabel("X point").fill("10");
  await page.getByLabel("Y point").fill("5");
  await expect(readout(page)).toHaveText(/^\w+: 10 pts \| \w+: 5 pts \| Int: /);

  // The X unit menu: Hz on X only.
  await page.getByLabel("X unit").selectOption("hz");
  await expect(viewer(page)).toHaveAttribute("data-units", "hz,pts");
  await hoverPlot(page, 0.5, 0.5);
  await expect(readout(page)).toHaveText(/^\w+: -?\d+\.\d Hz \| \w+: \d+ pts \| Int: /);

  // Draw ▸ Units: each shown axis to its next unit (Hz → ppm, pts → Hz).
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Draw", exact: true }).click();
  await page.getByRole("menuitem", { name: /Units/ }).click();
  await expect(viewer(page)).toHaveAttribute("data-units", "ppm,hz");
  await expect(page.getByLabel("X unit")).toHaveValue("ppm");
  await expect(page.getByLabel("Y unit")).toHaveValue("hz");
  await hoverPlot(page, 0.5, 0.5);
  await expect(readout(page)).toHaveText(/^\w+: -?\d+\.\d{3} ppm \| \w+: -?\d+\.\d Hz \| Int: /);

  // A frequency-domain spectrum after it: ppm and contours again.
  await openFile(page, "2d_real.ft2");
  await expect(viewer(page)).toHaveAttribute("data-units", "ppm,ppm");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");
  await hoverPlot(page, 0.5, 0.5);
  await expect(readout(page)).toHaveText(/^\w+: \d+\.\d{3} ppm \| \w+: \d+\.\d{2} ppm \| Int: /);
  await expect(page.getByTestId("spex-z-plane")).toBeDisabled();
  expect(problems).toEqual([]);
});

test("Z and A fields step planes of a 3D series and name the plane in the title", async ({ page }) => {
  const problems = await openWorkspace(page, "cube3d/test%03d.ft3");
  const z = page.getByLabel("Z plane");
  // A 3D series opens at its middle plane, as in nmrDraw (4 of 8).
  await expect(z).toHaveValue("4");
  await expect(page.getByLabel("A plane")).toBeDisabled();
  const title = page.getByTestId("spex-title");
  await expect(title).toHaveText(/^3D, Plane Series: \.\/cube3d\/test004\.ft3 \(\d+\)\(\d+\)\(\d+\) \S+=4$/);
  const commits0 = await commits(page);
  await z.fill("3");
  await z.press("Enter");
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-plane", "2,0");
  await expect(title).toHaveText(/test003\.ft3 .*=3$/);
  // A value past the last plane clamps to it.
  await z.fill("999");
  await z.press("Enter");
  await expect(z).toHaveValue(await z.getAttribute("max").then((m) => m!));
  expect(await commits(page)).toBe(commits0);
  expect(problems).toEqual([]);
});

test.describe("with NMRPipe", () => {
  test.beforeAll(() => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    for (const f of ["nmrproc.com", "2d_hypercomplex.fid"]) {
      cpSync(path.join(golden, f), path.join(scratch, f));
    }
  });

  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("the FID is in points; after processing, the spectrum is in ppm", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    const problems = await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    await expect(viewer(page)).toHaveAttribute("data-units", "pts,pts");

    // Proc ▸ Execute script runs nmrproc.com beside the data.
    await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Proc", exact: true }).click();
    await page.getByRole("menuitem", { name: /Execute script/ }).click();
    await expect(page.getByTestId("spex-job-status")).toHaveAttribute("data-state", "finished", { timeout: 60_000 });
    expect(existsSync(path.join(scratch, "2d_processed.ft2"))).toBe(true);

    await openFile(page, `${SCRATCH}/2d_processed.ft2`);
    await expect(viewer(page)).toHaveAttribute("data-units", "ppm,ppm");
    await expect(page.getByTestId("spex-nmrdraw")).toHaveAttribute("data-draw-mode", "contour");
    await hoverPlot(page, 0.5, 0.5);
    await expect(readout(page)).toHaveText(/^\w+: -?\d+\.\d{3} ppm \| \w+: -?\d+\.\d{2} ppm \| Int: /);
    await expect(page.getByTestId("spex-title")).toHaveText(/^2D, Plane: \.\/e2e-p114\/2d_processed\.ft2 \(\d+\)\(\d+\)$/);
    expect(problems).toEqual([]);
  });
});
