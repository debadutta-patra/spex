// The zoom of the Spectrum workspace while another workspace is shown: the
// spectrum comes back as it was left, with plot and store agreeing. A spectrum
// opened anew starts at the full view, and 2D Settings ▸ Freeze Zoom decides
// for both.
import { unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type View = { x0: number; x1: number; y0: number; y1: number };
type W = {
  spexNmrDraw?: { store: SpexStore; view(): View; pixels(): string };
  spexStrips?: { load(spectrumPath: string, tabPath: string): Promise<void> };
};

const canvas = (page: Page) => page.getByTestId("spex-plane-canvas");
const view = (page: Page) => page.evaluate(() => (window as unknown as Required<W>).spexNmrDraw.view());
const pixels = (page: Page) => page.evaluate(() => (window as unknown as Required<W>).spexNmrDraw.pixels());
const store = (page: Page) =>
  page.evaluate(() => {
    const { view, plane } = (window as unknown as Required<W>).spexNmrDraw.store.getState();
    return { view, plane };
  });

async function ready(page: Page): Promise<void> {
  await expect(canvas(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as W).spexNmrDraw);
}

async function open(page: Page, file: string): Promise<View> {
  await page.goto(`/?file=${encodeURIComponent(file)}`);
  await ready(page);
  return view(page);
}

/** File ▸ Open…, in the workspace on screen. */
async function openFromMenu(page: Page, file: string): Promise<void> {
  const loads = Number(await canvas(page).getAttribute("data-loads"));
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Open…/ }).click();
  await page.getByLabel("Spectrum path").fill(file);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(canvas(page)).toHaveAttribute("data-loads", String(loads + 1));
  await ready(page);
}

/** Ctrl+wheel off the middle of the plot: a zoom on both axes. Without `settled` it returns at once. */
async function zoom(page: Page, { settled = true } = {}): Promise<View> {
  const full = await view(page);
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.4);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -400);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await view(page)).x1).toBeLessThan(full.x1);
  const zoomed = await view(page);
  expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.6 * (full.x1 - full.x0));
  expect(zoomed.y1 - zoomed.y0).toBeLessThan(0.6 * (full.y1 - full.y0));
  if (settled) {
    await expect.poll(async () => (await store(page)).view).toEqual(zoomed);
  }
  return zoomed;
}

async function leave(page: Page, workspace = "overlay"): Promise<void> {
  await page.locator(`[data-workspace="${workspace}"]`).click();
  await expect(page.getByTestId(`spex-${workspace}-view`)).toBeVisible();
}

async function comeBack(page: Page): Promise<void> {
  await page.locator('[data-workspace="nmrDraw"]').click();
  await ready(page);
}

const selectZ = (page: Page, z: number) =>
  page.evaluate((next) => (window as unknown as Required<W>).spexNmrDraw.store.getState().actions.selectPlane({ z: next }), z);

const setFreezeZoom = (page: Page, freezeZoom: "never" | "sometimes" | "always") =>
  page.evaluate((mode) => (window as unknown as Required<W>).spexNmrDraw.store.getState().actions.setSettings2D({ freezeZoom: mode }), freezeZoom);

function expectView(actual: View | null, expected: View): void {
  expect(actual).not.toBeNull();
  for (const edge of ["x0", "x1", "y0", "y1"] as const) {
    expect(actual![edge], edge).toBeCloseTo(expected[edge], 6);
  }
}

test("a 2D zoom is still there after another workspace was shown", async ({ page }) => {
  await open(page, "2d_real.ft2");
  const zoomed = await zoom(page);
  const drawn = await pixels(page);
  await leave(page);
  await comeBack(page);
  expectView(await view(page), zoomed);
  expectView((await store(page)).view, zoomed);
  expect(await pixels(page)).toBe(drawn);

  // The other way back, "← Back to spectrum".
  await leave(page);
  await page.getByRole("button", { name: /Back to spectrum/ }).click();
  await ready(page);
  expectView(await view(page), zoomed);
});

test("a wheel zoom counts although another workspace is shown before it settles", async ({ page }) => {
  await open(page, "2d_real.ft2");
  // Dispatched in one go: a click of the test runner may take longer than the wheel's settling time.
  const zoomed = await page.evaluate(() => {
    const el = document.querySelector<HTMLCanvasElement>('[data-testid="spex-plane-canvas"]')!;
    const box = el.getBoundingClientRect();
    const at = { clientX: box.x + box.width * 0.35, clientY: box.y + box.height * 0.4 };
    el.dispatchEvent(new WheelEvent("wheel", { ...at, deltaY: -400, ctrlKey: true, bubbles: true, cancelable: true }));
    const shown = (window as unknown as Required<W>).spexNmrDraw.view();
    document.querySelector<HTMLElement>('[data-workspace="overlay"]')!.click();
    return shown;
  });
  expect(zoomed.x0).toBeGreaterThan(0);
  await expect(page.getByTestId("spex-overlay-view")).toBeVisible();
  await comeBack(page);
  expectView(await view(page), zoomed);
});

test("a 3D plane and its zoom are still there after another workspace was shown", async ({ page }) => {
  await open(page, "cube3d/test%03d.ft3");
  const first = (await store(page)).plane.z;
  await selectZ(page, first + 1);
  await expect(canvas(page)).toHaveAttribute("data-plane", `${first + 1},0`);
  const zoomed = await zoom(page);
  await leave(page);
  await comeBack(page);
  await expect(canvas(page)).toHaveAttribute("data-plane", `${first + 1},0`);
  expectView(await view(page), zoomed);
});

test("a spectrum opened anew starts at the full view", async ({ page }) => {
  const full = await open(page, "cube3d/test%03d.ft3");
  await zoom(page);
  await leave(page);
  await comeBack(page);
  // The same file again: plot and store both go to the full view, also on the next plane.
  await openFromMenu(page, "cube3d/test%03d.ft3");
  expectView(await view(page), full);
  expect((await store(page)).view).toBeNull();
  const { z } = (await store(page)).plane;
  await selectZ(page, z + 1);
  await expect(canvas(page)).toHaveAttribute("data-plane", `${z + 1},0`);
  expectView(await view(page), full);

  await zoom(page);
  await openFromMenu(page, "2d_real.ft2");
  expect((await store(page)).view).toBeNull();
  const other = await view(page);
  expect(other.x0).toBe(-0.5);
  expect(other.y0).toBe(-0.5);
});

test("Freeze Zoom keeps its meaning when the workspace comes back", async ({ page }) => {
  const full = await open(page, "2d_real.ft2");

  // Never: every read starts at the full view, and the store says so.
  await setFreezeZoom(page, "never");
  await zoom(page);
  await leave(page);
  await comeBack(page);
  expectView(await view(page), full);
  expect((await store(page)).view).toBeNull();

  // Always: the zoom stays, for this spectrum and for the next one.
  await setFreezeZoom(page, "always");
  const zoomed = await zoom(page);
  await leave(page);
  await comeBack(page);
  expectView(await view(page), zoomed);
  await openFromMenu(page, "2d_overlay_shift.ft2");
  expectView(await view(page), zoomed);
});

test("a click on a strip opens its spectrum, with its peak in sight", async ({ page }) => {
  const table = `_e2e_keep_view_${Date.now()}.tab`;
  const file = path.join(process.cwd(), "fixtures/golden", table);
  writeFileSync(
    file,
    [
      "VARS   INDEX X_AXIS Y_AXIS Z_AXIS X_PPM Y_PPM Z_PPM HEIGHT ASS",
      "FORMAT %5d %8.3f %8.3f %8.3f %8.3f %8.3f %8.3f %+e %s",
      "",
      "    1   20.000   10.000    6.000    9.000  120.000   55.000 +1.000000e+02 A1",
      "",
    ].join("\n"),
  );
  const clickStrip = async () => {
    await page.waitForFunction(() => !!(window as unknown as W).spexStrips);
    await page.evaluate((tab) => (window as unknown as Required<W>).spexStrips.load("cube3d/test%03d.ft3", tab), table);
    await expect(page.getByTestId("spex-strip-canvas")).toHaveAttribute("data-strips", "1");
    await page.getByTestId("spex-strip-hud").click({ position: { x: 100, y: 200 } });
    await ready(page);
  };
  try {
    // The spectrum that is already active: its plane is the strip's, and no zoom hides the peak.
    const full = await open(page, "cube3d/test%03d.ft3");
    await zoom(page);
    await leave(page, "strips");
    await clickStrip();
    await expect(canvas(page)).toHaveAttribute("data-plane", "5,0");
    expectView(await view(page), full);
    expect((await store(page)).view).toBeNull();

    // Another spectrum with Freeze Zoom on Always: the zoom of the one before, though the workspace is new.
    await openFromMenu(page, "2d_real.ft2");
    await setFreezeZoom(page, "always");
    const zoomed = await zoom(page);
    await leave(page, "strips");
    await clickStrip();
    const shown = await view(page);
    expect(shown.x1 - shown.x0).toBeCloseTo(Math.min(zoomed.x1 - zoomed.x0, full.x1 - full.x0), 6);
    expect(shown.y1 - shown.y0).toBeCloseTo(Math.min(zoomed.y1 - zoomed.y0, full.y1 - full.y0), 6);
  } finally {
    unlinkSync(file);
  }
});
