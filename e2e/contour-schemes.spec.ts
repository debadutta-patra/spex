// The contour colour schemes of 2D Colors: one colour for each sign, in
// shades for each canvas, Okabe-Ito to begin with, remembered, and used in Strips too.
import { unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = {
  spexNmrDraw: { store: SpexStore };
  spexStrips: { load(spectrum: string, tab: string): Promise<void> };
};

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const set = (page: Page) => page.getByLabel("Contour colours");

async function open(page: Page) {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
}

/**
 * How many pixels of a canvas are drawn in each colour, more or less blended
 * with the background as thin lines are, and how many colours it has.
 */
async function pixels(page: Page, testId: string, hexes: readonly string[]): Promise<{ counts: number[]; colours: number }> {
  const png = (await page.getByTestId(testId).screenshot()).toString("base64");
  return page.evaluate(
    async ({ data, hexes }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const { data: rgba } = ctx.getImageData(0, 0, image.width, image.height);
      const wanted = hexes.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
      const counts = wanted.map(() => 0);
      const colours = new Set<number>();
      const back = [rgba[0]!, rgba[1]!, rgba[2]!]; // a corner, outside the peaks
      for (let i = 0; i < rgba.length; i += 4) {
        colours.add((rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!);
        wanted.forEach((w, n) => {
          const toward = w.map((v, c) => v - back[c]!);
          const share = toward.reduce((sum, d, c) => sum + d * (rgba[i + c]! - back[c]!), 0) / toward.reduce((sum, d) => sum + d * d, 0);
          counts[n]! += share > 0.4 && toward.every((d, c) => Math.abs(back[c]! + share * d - rgba[i + c]!) <= 4) ? 1 : 0;
        });
      }
      return { counts, colours: colours.size };
    },
    { data: png, hexes },
  );
}

const least = async (page: Page, testId: string, hexes: readonly string[]) => Math.min(...(await pixels(page, testId, hexes)).counts);

test("a scheme has its shades for each canvas, and is remembered", async ({ page }) => {
  await open(page);
  const okabeIto = ["#0072B2", "#D55E00"];
  await expect.poll(() => least(page, "spex-plane-canvas", ["#54AEF2", "#FF8743"])).toBeGreaterThan(50);
  await button(page, "Light canvas").click();
  await expect.poll(() => least(page, "spex-plane-canvas", okabeIto)).toBeGreaterThan(50);

  await button(page, "Colours…").click();
  await expect(set(page).locator("option:checked")).toHaveText("Okabe-Ito");
  await expect(set(page).locator("option")).toHaveCount(13);
  await set(page).selectOption("teal-rose");
  await expect(page.getByTestId("spex-colours-hint")).toContainText("Hard to tell apart");
  await button(page, "Done").click();
  const tealRose = ["#0D9488", "#D81B60"];
  await expect.poll(() => least(page, "spex-plane-canvas", tealRose)).toBeGreaterThan(50);
  expect((await pixels(page, "spex-plane-canvas", okabeIto)).counts).toEqual([0, 0]);

  await open(page);
  await expect.poll(() => least(page, "spex-plane-canvas", tealRose)).toBeGreaterThan(50);
  await button(page, "Light canvas").click();
  await expect.poll(() => least(page, "spex-plane-canvas", ["#46B8AB", "#FF7E9A"])).toBeGreaterThan(50);
  await button(page, "Colours…").click();
  await expect(set(page).locator("option:checked")).toHaveText("Teal and rose");

  // A slider changes its own value only: the scheme's others are no whole percents.
  const ramp = () => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().contour.positiveRamp);
  const before = await ramp();
  await page.getByLabel("Positive Endpoint H").fill("30");
  await expect.poll(ramp).toEqual({ ...before, hueEnd: 0.3 });
  await expect(set(page).locator("option:checked")).toHaveText("Your own");
});

test("PixMap in a scheme shades from the background to its colours", async ({ page }) => {
  await open(page);
  await page.getByTestId("spex-viewer").focus();
  await page.keyboard.press("i");
  await expect(page.getByTestId("spex-nmrdraw")).toHaveAttribute("data-draw-mode", "pixmap");
  await expect.poll(async () => (await pixels(page, "spex-plane-canvas", [])).colours).toBeGreaterThan(50);
});

test("Strips are drawn in the chosen colours", async ({ page }) => {
  const tab = `_e2e_schemes_${Date.now()}.tab`;
  const file = path.join(process.cwd(), "fixtures/golden", tab);
  const rows = Array.from({ length: 10 }, (_, i) => `${i + 1} ${10 + i} ${4 + i} ${1 + (i % 8)} ${(10.5 - i * 0.08).toFixed(3)} ${(128 - i * 0.7).toFixed(3)} ${(58 - (i % 8) * 1.2).toFixed(3)} 1.0e+02 R${i + 1}`);
  writeFileSync(
    file,
    ["VARS   INDEX X_AXIS Y_AXIS Z_AXIS X_PPM Y_PPM Z_PPM HEIGHT ASS", "FORMAT %5d %8.3f %8.3f %8.3f %8.3f %8.3f %8.3f %+e %s", "", ...rows, ""].join("\n"),
  );
  try {
    await page.addInitScript(() => localStorage.setItem("spex.ui.v1", JSON.stringify({ contourColours: "cyan-orchid" })));
    await page.goto("/?workspace=strips");
    await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexStrips);
    await page.evaluate((t) => (window as unknown as W).spexStrips.load("cube3d/test%03d.ft3", t), tab);
    await expect(page.getByTestId("spex-strip-canvas")).toHaveAttribute("data-strips", "10");
    await expect.poll(() => least(page, "spex-strip-canvas", ["#43B4D6"])).toBeGreaterThan(50);
  } finally {
    unlinkSync(file);
  }
});
