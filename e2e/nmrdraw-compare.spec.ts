// P1-33 (C9): the compare pane draws with the store's contour colours and
// levels (nmrDraw's ramps), as the main view does, and on 3D data follows the
// main view's plane as well as its ppm region, outside React.
//
// The pane is opened through the debug handle (`openCompare`, what Compare
// does after its run): on the golden 2D and cube, and, when the IST and SMILE
// references are here (~/spex-try/nus-ref/ist-ref, or $SPEX_NUS_REF), on a
// 3D reconstruction (IST) beside another (SMILE) of the demo HNCA cut.
import { cpSync, existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { ContourLevels, ContourStyle } from "../packages/spex-canvas/src";
import type { PlaneSelection, SpexStore } from "../packages/spex-ui/src/state/store";

type ContourDebug = { style: ContourStyle; levels: ContourLevels };

type W = {
  spexNmrDraw: {
    store: SpexStore;
    contour(): ContourDebug;
    compare(): (ContourDebug & { plane: PlaneSelection }) | null;
    openCompare(path: string | null): void;
  };
  __SPEX_DEV__: { commits: number };
};

const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p133";
const scratch = path.join(golden, SCRATCH);
const istRef = path.join(process.env.SPEX_NUS_REF ?? path.join(os.homedir(), "spex-try/nus-ref"), "ist-ref");
const HAVE_RECON = existsSync(path.join(istRef, "ist3d/ist/test001.ft3")) && existsSync(path.join(istRef, "smile3d/smile/test001.ft3"));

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
  await expect(canvas).toHaveAttribute("data-state", "ready");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw && !!(window as unknown as Partial<W>).__SPEX_DEV__);
  return problems;
}

async function openCompare(page: Page, file: string) {
  await page.evaluate((f) => (window as unknown as W).spexNmrDraw.openCompare(f), file);
  await expect(page.getByTestId("spex-compare")).toHaveAttribute("data-path", file);
  await expect(page.getByTestId("spex-compare-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
}

const contours = (page: Page) =>
  page.evaluate(() => {
    const d = (window as unknown as W).spexNmrDraw;
    return { main: d.contour(), compare: d.compare() };
  });
const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);
const plane = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().plane);

async function hoverPlot(page: Page) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

test("the compare pane draws with the main view's contour colours and levels", async ({ page }) => {
  const problems = await openWorkspace(page, "2d_real.ft2");
  await openCompare(page, "2d_real.ft2");
  // nmrDraw's ramps and the store's levels, in both shaders.
  let c = await contours(page);
  expect(c.compare).not.toBeNull();
  expect(c.compare!.style).toEqual(c.main.style);
  expect(c.compare!.levels).toEqual(c.main.levels);

  // 2D Colors: a new ramp reaches both (uniforms only).
  await page.evaluate(() => {
    const s = (window as unknown as W).spexNmrDraw.store.getState();
    s.actions.setContourRamps({ positiveRamp: { ...s.contour.positiveRamp, hueStart: 0.1, hueEnd: 0.3 } });
  });
  // The contour keys (+ raises the lowest level by Factor) too.
  await hoverPlot(page);
  await page.keyboard.press("+");
  await expect.poll(async () => (await contours(page)).main.style.positiveRamp.hueStart).toBe(0.1);
  c = await contours(page);
  expect(c.compare!.style).toEqual(c.main.style);
  expect(c.compare!.levels).toEqual(c.main.levels);
  const store = await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().contour.levels);
  expect(c.compare!.levels.fhi).toBeCloseTo(store!.fhi);

  await page.getByTestId("spex-compare").getByRole("button", { name: "Close compare" }).click();
  await expect(page.getByTestId("spex-compare")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.compare())).toBeNull();
  expect(problems).toEqual([]);
});

/** Steps Z with the wheel over the main view and checks the pane follows, with no React commit. */
async function stepsFollow(page: Page, match: (z: number) => number) {
  const compare = page.getByTestId("spex-compare-canvas");
  const z0 = (await plane(page)).z;
  await expect(compare).toHaveAttribute("data-plane", `${match(z0)},0`);
  const before = await commits(page);
  await hoverPlot(page);
  await page.mouse.wheel(0, -100);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-plane", `${z0 + 1},0`);
  await expect(compare).toHaveAttribute("data-plane", `${match(z0 + 1)},0`);
  await page.mouse.wheel(0, 100);
  await page.mouse.wheel(0, 100);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-plane", `${z0 - 1},0`);
  await expect(compare).toHaveAttribute("data-plane", `${match(z0 - 1)},0`);
  expect((await page.evaluate(() => (window as unknown as W).spexNmrDraw.compare()))!.plane).toMatchObject({ z: match(z0 - 1), a: 0 });
  // The plane steps are store writes the pane's listener follows: no React render (invariant 5).
  expect(await commits(page)).toBe(before);

  // Follow view off: the pane keeps its plane.
  await page.getByTestId("spex-compare").getByLabel("Follow view").uncheck();
  await hoverPlot(page);
  await page.mouse.wheel(0, -100);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-plane", `${z0},0`);
  await expect(compare).toHaveAttribute("data-plane", `${match(z0 - 1)},0`);
  // On again: it catches up.
  await page.getByTestId("spex-compare").getByLabel("Follow view").check();
  await expect(compare).toHaveAttribute("data-plane", `${match(z0)},0`);
}

test("on the cube, stepping planes in the main view moves the compare pane", async ({ page }) => {
  const problems = await openWorkspace(page, "cube3d/test%03d.ft3");
  await openCompare(page, "cube3d/test%03d.ft3");
  await stepsFollow(page, (z) => z);
  const c = await contours(page);
  expect(c.compare!.style).toEqual(c.main.style);
  expect(c.compare!.levels).toEqual(c.main.levels);
  expect(problems).toEqual([]);
});

test("the compare pane shows the same XZ plane as the main view", async ({ page }) => {
  const problems = await openWorkspace(page, "cube3d/test%03d.ft3");
  await openCompare(page, "cube3d/test%03d.ft3");
  const compare = page.getByTestId("spex-compare-canvas");
  await page.getByRole("menubar").getByText("Draw", { exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Plane XZ" }).click();
  await expect(compare).toHaveAttribute("data-plane", "15,0");
  await hoverPlot(page);
  await page.mouse.wheel(0, -100);
  await expect(compare).toHaveAttribute("data-plane", "16,0");
  expect((await page.evaluate(() => (window as unknown as W).spexNmrDraw.compare()))!.plane).toMatchObject({ xAxis: 0, yAxis: 2, y: 16 });
  expect(problems).toEqual([]);
});

test.describe("on a 3D reconstruction", () => {
  test.skip(!HAVE_RECON, `needs the IST and SMILE references of the HNCA cut in ${istRef}`);
  test.beforeAll(() => {
    rmSync(scratch, { recursive: true, force: true });
    cpSync(path.join(istRef, "ist3d/ist"), path.join(scratch, "ist"), { recursive: true });
    cpSync(path.join(istRef, "smile3d/smile"), path.join(scratch, "smile"), { recursive: true });
  });
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("stepping planes in the IST reconstruction moves the SMILE one beside it", async ({ page }) => {
    const problems = await openWorkspace(page, `${SCRATCH}/ist/test%03d.ft3`);
    await openCompare(page, `${SCRATCH}/smile/test%03d.ft3`);
    // Both have the same Z axis (256 planes, the same ppm): plane for plane.
    await stepsFollow(page, (z) => z);
    const c = await contours(page);
    expect(c.compare!.style).toEqual(c.main.style);
    expect(c.compare!.levels).toEqual(c.main.levels);
    expect(problems).toEqual([]);
  });
});
