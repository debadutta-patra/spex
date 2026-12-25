// Draw ▸ Plane XZ and YZ of a cube: the wheel, the page keys and the Z field
// step along the axis that is not shown, and every step draws other data.
import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = { spexNmrDraw: { store: SpexStore; pixels(): string }; __SPEX_DEV__: { commits: number } };

const CUBE = "cube3d/test%03d.ft3";

async function openCube(page: Page) {
  await page.goto(`/?file=${encodeURIComponent(CUBE)}`);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
}

async function choosePlane(page: Page, name: "Plane XZ" | "Plane YZ" | "Plane XY") {
  await page.getByRole("menubar").getByText("Draw", { exact: true }).click();
  await page.getByRole("menuitemradio", { name }).click();
}

const plane = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().plane);
const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);

/** The positions (x, y, z, a) of the planes asked for, in order. */
function planeRequests(page: Page) {
  const seen: number[][] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (/\/plane$/.test(url.pathname)) {
      seen.push(["x", "y", "z", "a"].map((k) => Number(url.searchParams.get(k) ?? 0)));
    }
  });
  return seen;
}

for (const { name, axis, size, peak, label } of [
  { name: "Plane XZ", axis: 1, size: 32, peak: 23, label: "C13" },
  { name: "Plane YZ", axis: 0, size: 64, peak: 45, label: "HN" },
] as const) {
  test(`${name}: the wheel, the keys and the Z field step along ${label}`, async ({ page }) => {
    await openCube(page);
    const canvas = page.getByTestId("spex-plane-canvas");
    const field = page.getByTestId("spex-z-plane");
    const title = page.getByTestId("spex-title");
    const requests = planeRequests(page);
    const z = (await plane(page)).z;
    await choosePlane(page, name);

    // It opens at the middle of the axis not shown, as the cube does along Z.
    const middle = Math.floor((size - 1) / 2);
    await expect(canvas).toHaveAttribute("data-plane", `${middle},0`);
    await expect(field).toHaveValue(String(middle + 1));
    await expect(title).toContainText(`${label}=${middle + 1}`);
    expect(requests[0]![axis]).toBe(middle);

    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const commits0 = await commits(page);
    await page.mouse.wheel(0, -100);
    await expect(canvas).toHaveAttribute("data-plane", `${middle + 1},0`);
    await page.mouse.wheel(0, 100);
    await page.mouse.wheel(0, 100);
    await expect(canvas).toHaveAttribute("data-plane", `${middle - 1},0`);
    await expect(field).toHaveValue(String(middle));
    await page.keyboard.press("PageDown");
    await expect(canvas).toHaveAttribute("data-plane", `${middle},0`);
    expect(await commits(page)).toBe(commits0);

    // A plane through a peak: other data, not the same plane with another number (the middle holds only noise).
    const pixels = () => page.evaluate(() => (window as unknown as W).spexNmrDraw.pixels());
    const before = await pixels();
    await field.fill(String(peak));
    await field.press("Enter");
    await expect(canvas).toHaveAttribute("data-plane", `${peak - 1},0`);
    await expect.poll(pixels).not.toBe(before);
    expect(new Set(requests.map((r) => r[axis])).size).toBeGreaterThan(3);

    // The plane of the cube along Z is the one it was.
    await choosePlane(page, "Plane XY");
    await expect(canvas).toHaveAttribute("data-plane", `${z},0`);
    await expect(title).toContainText(`N15=${z + 1}`);
  });
}
