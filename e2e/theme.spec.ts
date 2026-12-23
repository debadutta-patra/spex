// The light theme: Draw ▸ Light theme changes the page, the plots and the
// contour colours at once, is remembered, and leaves the colours the user
// chose. What an application that embeds spex decides is tested in e2e/host.
import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = { spexNmrDraw: { store: SpexStore } };

const viewer = (page: Page) => page.locator("[data-spex-root]");
const canvas = (page: Page) => page.getByTestId("spex-plane-canvas");

async function open(page: Page, query: string) {
  await page.goto(`/?${query}`);
  await expect(canvas(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
}

async function toggle(page: Page) {
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Draw", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Light theme" }).click();
}

/** The shares of a canvas that are nearly white and nearly black. */
async function shares(page: Page, testId: string): Promise<{ white: number; black: number }> {
  const png = (await page.getByTestId(testId).screenshot()).toString("base64");
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const { data: rgba } = ctx.getImageData(0, 0, image.width, image.height);
    let [white, black] = [0, 0];
    for (let i = 0; i < rgba.length; i += 4) {
      const v = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
      white += Math.min(...v) > 240 ? 1 : 0;
      black += Math.max(...v) < 32 ? 1 : 0;
    }
    const n = rgba.length / 4;
    return { white: white / n, black: black / n };
  }, png);
}

test("Draw ▸ Light theme changes page, plot and contours, and is remembered", async ({ page }) => {
  await open(page, "file=2d_real.ft2");
  await expect(viewer(page)).toHaveAttribute("data-theme", "dark");
  expect((await shares(page, "spex-plane-canvas")).black).toBeGreaterThan(0.8);
  const ramps = () =>
    page.evaluate(() => {
      const { positiveRamp, negativeRamp } = (window as unknown as W).spexNmrDraw.store.getState().contour;
      return { positiveRamp, negativeRamp };
    });
  const dark = await ramps();

  await toggle(page);
  await expect(viewer(page)).toHaveAttribute("data-theme", "light");
  await expect(viewer(page)).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect.poll(async () => (await shares(page, "spex-plane-canvas")).white).toBeGreaterThan(0.8);
  await expect(canvas(page)).toHaveScreenshot("light-theme.png");
  const light = await ramps();
  expect(light.positiveRamp).not.toEqual(dark.positiveRamp);

  // Remembered; the next start is light at once.
  await open(page, "file=2d_real.ft2");
  await expect(viewer(page)).toHaveAttribute("data-theme", "light");
  expect((await shares(page, "spex-plane-canvas")).white).toBeGreaterThan(0.8);

  // Colours of the user's own stay when the theme changes back.
  await page.evaluate(() =>
    (window as unknown as W).spexNmrDraw.store.getState().actions.setContourRamps({
      negativeRamp: { hueStart: 0.8, hueEnd: 0.85, saturation: 1, value: 0.7 },
    }),
  );
  await toggle(page);
  await expect(viewer(page)).toHaveAttribute("data-theme", "dark");
  expect(await ramps()).toMatchObject({ positiveRamp: dark.positiveRamp, negativeRamp: { hueStart: 0.8, value: 0.7 } });
});

test("the script editor can be read in both themes", async ({ page }) => {
  await open(page, "file=2d_hypercomplex.fid");
  await page.getByRole("button", { name: "Edit Script" }).click();
  /** The least contrast between the editor's words and its background. */
  const contrast = () =>
    page.evaluate(() => {
      const light = (css: string) => {
        const [r, g, b] = css.match(/[\d.]+/g)!.map((v) => (Number(v) / 255 <= 0.04045 ? Number(v) / 255 / 12.92 : ((Number(v) / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const back = light(getComputedStyle(document.querySelector(".cm-editor")!).backgroundColor);
      const words = Array.from(document.querySelectorAll(".cm-line span"), (el) => light(getComputedStyle(el).color));
      return words.length > 5 ? Math.min(...words.map((w) => (Math.max(w, back) + 0.05) / (Math.min(w, back) + 0.05))) : 0;
    });
  await expect.poll(contrast).toBeGreaterThan(4.5);
  await toggle(page);
  await expect(viewer(page)).toHaveAttribute("data-theme", "light");
  await expect.poll(contrast).toBeGreaterThan(4.5);
});

for (const [workspace, query, testId] of [
  ["Overlay", "workspace=overlay", "spex-overlay-canvas"],
  ["Strips", "workspace=strips", "spex-strip-canvas"],
  ["Table", "workspace=plotTab&tab=relaxation.tab", "spex-plottab-canvas"],
] as const) {
  test(`the plot of ${workspace} is light too`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("spex.ui.v1", JSON.stringify({ theme: "light" })));
    await page.goto(`/?${query}`);
    await expect(page.getByTestId(testId)).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await shares(page, testId)).white).toBeGreaterThan(0.8);
  });
}
