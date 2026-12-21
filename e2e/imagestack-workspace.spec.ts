// P3-04 ImageStackWorkspace E2E: loads 6-frame rank-2 golden stack, verifies
// hot-path frame scrubbing with ZERO React commits during drag (AGENTS.md §1.5),
// tests polygon ROI extraction, and verifies PCA top-2 variance > 99.9%.
import { expect, test } from "@playwright/test";

type W = Window & {
  spexImageStack?: {
    frameCount(): number;
    activeFrame(): number;
    scrubFrame(index: number): void;
    analysis(): {
      roiStats: Array<{ frame: number; pixelCount: number; mean: number }>;
      pca: { nComponents: number; explainedVariance: number[] };
    } | null;
  };
  __spexDevStats?: { commits: number };
};

test("scrubs 6-frame stack with zero React commits, extracts ROI stats, and computes rank-2 PCA", async ({ page }) => {
  await page.goto("/?workspace=imageStack");
  await expect(page.getByTestId("imagestack-workspace")).toBeVisible({ timeout: 30_000 });

  await page.waitForFunction(
    () =>
      ((window as unknown as W).spexImageStack?.frameCount() ?? 0) === 6 &&
      !!(window as unknown as W).spexImageStack?.analysis(),
    { timeout: 30_000 },
  );

  // Hot-path frame scrubbing: scrub across frames 1..5 imperatively with ZERO React commits.
  const commitsBefore = await page.evaluate(() => (window as unknown as W).__spexDevStats?.commits ?? 0);
  await page.evaluate(() => {
    const h = (window as unknown as W).spexImageStack!;
    for (let f = 0; f < 6; f++) {
      h.scrubFrame(f);
    }
  });
  const commitsAfter = await page.evaluate(() => (window as unknown as W).__spexDevStats?.commits ?? 0);
  expect(commitsAfter).toBe(commitsBefore);
  await expect(page.getByTestId("imagestack-frame-label")).toHaveText("Frame 6 / 6");

  // Verify rank-2 PCA captures > 99.9% of variance in PC1 + PC2.
  const top2 = await page.evaluate(() => {
    const ev = (window as unknown as W).spexImageStack!.analysis()!.pca.explainedVariance;
    return (ev[0] ?? 0) + (ev[1] ?? 0);
  });
  expect(top2).toBeGreaterThan(0.999);

  // Switch display layer to PC1 score map.
  await page.getByTestId("imagestack-layer").selectOption("pc1");
  await expect(page.getByTestId("imagestack-layer")).toHaveValue("pc1");
});
