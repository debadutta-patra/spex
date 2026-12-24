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

/** The shares of a canvas that are nearly white, nearly black, and yellow (nmrDraw's highest negative levels). */
async function shares(page: Page, testId: string): Promise<{ white: number; black: number; yellow: number }> {
  const png = (await page.getByTestId(testId).screenshot()).toString("base64");
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const { data: rgba } = ctx.getImageData(0, 0, image.width, image.height);
    let [white, black, yellow] = [0, 0, 0];
    for (let i = 0; i < rgba.length; i += 4) {
      const v = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
      white += Math.min(...v) > 240 ? 1 : 0;
      black += Math.max(...v) < 32 ? 1 : 0;
      yellow += v[0]! > 120 && v[1]! > 110 && v[2]! < 70 ? 1 : 0;
    }
    const n = rgba.length / 4;
    return { white: white / n, black: black / n, yellow: yellow / n };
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
  // The default scheme has the same colours on both.
  expect(await ramps()).toEqual(dark);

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

/** The colour behind the axis labels: the plot's edge, outside the spectrum. */
const behindLabels = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => getComputedStyle(el).backgroundColor);
const toggleCanvas = (page: Page) => page.getByTestId("spex-command-row").getByRole("button", { name: "Light canvas" });
const WHITE = "rgb(255, 255, 255)";

test("a light canvas in the dark interface, and a dark one in the light interface", async ({ page }) => {
  await open(page, "file=2d_real.ft2");
  await toggleCanvas(page).click();
  await expect(toggleCanvas(page)).toHaveAttribute("aria-pressed", "true");
  await expect(viewer(page)).toHaveAttribute("data-theme", "dark");
  await expect.poll(async () => (await shares(page, "spex-plane-canvas")).white).toBeGreaterThan(0.8);
  // The axes are part of the canvas; what lies around it is not.
  expect(await behindLabels(page, "spex-viewer")).toBe(WHITE);
  await expect(viewer(page)).not.toHaveCSS("background-color", WHITE);
  // The same picture as in the light interface.
  await expect(canvas(page)).toHaveScreenshot("light-theme.png");

  // Overlay and Strips are drawn on it too, and can change it.
  await page.locator('[data-workspace="overlay"]').click();
  await expect.poll(async () => (await shares(page, "spex-overlay-canvas")).white).toBeGreaterThan(0.8);
  await page.locator('[data-workspace="strips"]').click();
  expect(await behindLabels(page, "spex-strip-stage")).toBe(WHITE);
  await toggleCanvas(page).click();
  await expect.poll(() => behindLabels(page, "spex-strip-stage")).not.toBe(WHITE);
  await page.locator('[data-workspace="nmrDraw"]').click();
  await expect.poll(async () => (await shares(page, "spex-plane-canvas")).black).toBeGreaterThan(0.8);

  // Draw ▸ Light canvas does the same, here for a dark canvas in the light interface.
  await toggle(page);
  await expect.poll(async () => (await shares(page, "spex-plane-canvas")).white).toBeGreaterThan(0.8);
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Draw", exact: true }).click();
  const item = page.getByRole("menuitemcheckbox", { name: "Light canvas" });
  await expect(item).toHaveAttribute("aria-checked", "true");
  await item.click();
  await expect.poll(async () => (await shares(page, "spex-plane-canvas")).black).toBeGreaterThan(0.8);
  await expect(viewer(page)).toHaveAttribute("data-theme", "light");
  expect(await behindLabels(page, "spex-viewer")).not.toBe(WHITE);

  // Remembered, apart from the theme.
  await open(page, "file=2d_real.ft2");
  await expect(viewer(page)).toHaveAttribute("data-theme", "light");
  expect((await shares(page, "spex-plane-canvas")).black).toBeGreaterThan(0.8);
});

test("2D Colors offers sets of contour colours with shades for both canvases", async ({ page }) => {
  await open(page, "file=2d_real.ft2");
  const yellow = async () => (await shares(page, "spex-plane-canvas")).yellow;
  const colours = page.getByRole("button", { name: "Colours…" });
  const done = page.getByTestId("spex-colours").getByRole("button", { name: "Done" });
  await colours.click();
  const set = page.getByLabel("Contour colours");
  await set.selectOption("nmrdraw");
  await done.click();
  await expect.poll(yellow).toBeGreaterThan(0);
  await colours.click();
  const hue = () => page.getByLabel("Positive Origin H").inputValue();
  await set.selectOption("blue-red");
  await expect.poll(hue).toBe("60");
  await toggleCanvas(page).click();
  await expect.poll(hue).toBe("61");
  await expect(set.locator("option:checked")).toHaveText("Blue and red");

  // Drawn in them: no yellow is left on the dark canvas.
  await toggleCanvas(page).click();
  await done.click();
  await expect.poll(yellow).toBe(0);
  await toggleCanvas(page).click();
  await colours.click();

  // A slider makes the colours the user's own: they stay when the canvas changes.
  await page.getByLabel("Positive Origin H").fill("30");
  await expect(set.locator("option:checked")).toHaveText("Your own");
  await toggleCanvas(page).click();
  await expect(page.getByLabel("Negative Origin H")).toHaveValue("0");
  expect(await hue()).toBe("30");
  await page.getByRole("button", { name: "Defaults" }).click();
  await expect(set.locator("option:checked")).toHaveText("Okabe-Ito");
  expect(await hue()).toBe("56");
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
