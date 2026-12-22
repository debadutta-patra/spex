// P3-02 SeriesFitWorkspace E2E: loads 12-peak × 8-delay golden relaxation
// series, pages across 2 pages of 6 cards, sorts by Rate R, checks 1D
// lineshape simulation and 2D DOSY 2-component diffusion recovery.
import { expect, test } from "@playwright/test";

type W = Window & {
  spexSeriesFit?: {
    cards(): Array<{ index: number; assignment: string; rate: number }>;
    page(): number;
    pageCount(): number;
    dosy(): { peaks: Array<{ ppm: number; diffCoeff: number }> } | null;
    sim1d(): { total: number[] } | null;
  };
};

test("pages 12 relaxation cards, sorts by Rate R, and fits 1D lineshapes + 2D DOSY", async ({ page }) => {
  await page.goto("/?workspace=seriesFit");
  const ws = page.getByTestId("seriesfit-workspace");
  await expect(ws).toBeVisible({ timeout: 30_000 });

  await page.waitForFunction(() => ((window as unknown as W).spexSeriesFit?.cards().length ?? 0) === 12, {
    timeout: 30_000,
  });

  // Page 1 of 2 shows 6 cards.
  await expect(page.getByTestId("seriesfit-page-label")).toHaveText("Page 1 / 2");
  await expect(page.getByTestId("seriesfit-card-1")).toBeVisible();

  // Next page shows cards 7..12.
  await page.getByTestId("seriesfit-next-page").click();
  await expect(page.getByTestId("seriesfit-page-label")).toHaveText("Page 2 / 2");
  await expect(page.getByTestId("seriesfit-card-12")).toBeVisible();

  // Sort by Rate R descending puts highest-rate peak (#12 R53, R≈1.85) first on page 1.
  await page.getByTestId("seriesfit-sort").selectOption("rate");
  await expect(page.getByTestId("seriesfit-page-label")).toHaveText("Page 1 / 2");
  const firstRate = await page.evaluate(() => (window as unknown as W).spexSeriesFit!.cards()[0]!.rate);
  expect(firstRate).toBeGreaterThan(1.75);

  // 1D Lineshapes tab renders simulated curve.
  await page.getByTestId("seriesfit-tab-sim1d").click();
  await expect(page.getByTestId("seriesfit-sim1d-view")).toBeVisible();
  const simLen = await page.evaluate(() => (window as unknown as W).spexSeriesFit!.sim1d()?.total.length ?? 0);
  expect(simLen).toBe(256);

  // 2D DOSY tab recovers both fast (~1.85) and slow (~0.42) components within 3%.
  await page.getByTestId("seriesfit-tab-dosy").click();
  await expect(page.getByTestId("seriesfit-dosy-view")).toBeVisible();
  await page.waitForFunction(() => ((window as unknown as W).spexSeriesFit?.dosy()?.peaks.length ?? 0) >= 2, {
    timeout: 30_000,
  });
  const dosyPeaks = await page.evaluate(() => (window as unknown as W).spexSeriesFit!.dosy()!.peaks);
  const fast = dosyPeaks.find((p) => Math.abs(p.ppm - 6.4) < 0.4);
  const slow = dosyPeaks.find((p) => Math.abs(p.ppm - 2.6) < 0.4);
  expect(fast).toBeDefined();
  expect(slow).toBeDefined();
  expect(Math.abs((fast!.diffCoeff - 1.85) / 1.85)).toBeLessThan(0.03);
  expect(Math.abs((slow!.diffCoeff - 0.42) / 0.42)).toBeLessThan(0.03);
});
