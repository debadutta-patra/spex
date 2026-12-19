// P2-02 Multi-spectrum 2D overlay E2E: overlays 3 spectra (base, +0.2 ppm shifted,
// and heterogeneous SW/size) with independent styling, verifies synchronized panning
// and ppm peak alignment within <= 1 px.
import { expect, test } from "@playwright/test";

type W = Window & {
  spexOverlay?: {
    addLayer(path: string): Promise<void>;
    layerIds(): string[];
    layerCount(): number;
    ppmToLayerScreen(layerId: string, xPpm: number, yPpm: number): { x: number; y: number } | null;
    panBy(dx: number, dy: number): void;
    zoomBy(factor: number): void;
    view(): { x0: number; x1: number; y0: number; y1: number };
    lastFrameMs(): number;
  };
};

test("overlays 3 spectra aligned in ppm within 1 px and pans identically", async ({ page }) => {
  await page.goto("/?workspace=overlay");
  await expect(page.getByTestId("spex-overlay-workspace")).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as W).spexOverlay);

  // Add base spectrum, +0.2 ppm shifted variant, and heterogeneous SW/size variant.
  await page.evaluate(async () => {
    const ov = (window as unknown as W).spexOverlay!;
    await ov.addLayer("2d_real.ft2");
    await ov.addLayer("2d_overlay_shift.ft2");
    await ov.addLayer("2d_overlay_sw.ft2");
  });

  await expect(page.getByTestId("spex-overlay-canvas")).toHaveAttribute("data-layers", "3");
  await expect(page.getByTestId("spex-overlay-canvas")).toHaveAttribute("data-state", "ready");

  const ids = await page.evaluate(() => (window as unknown as W).spexOverlay!.layerIds());
  expect(ids).toHaveLength(3);

  // Peak G12 chemical shift in both 2d_real.ft2 (128x64) and 2d_overlay_sw.ft2 (96x48):
  const basePeak = { x_ppm: 10.452, y_ppm: 126.738 };
  const checkAligned = async () => {
    const coords = await page.evaluate(
      ({ id0, id2, xPpm, yPpm }) => {
        const ov = (window as unknown as W).spexOverlay!;
        return {
          a: ov.ppmToLayerScreen(id0, xPpm, yPpm),
          b: ov.ppmToLayerScreen(id2, xPpm, yPpm),
        };
      },
      { id0: ids[0]!, id2: ids[2]!, xPpm: basePeak.x_ppm, yPpm: basePeak.y_ppm },
    );
    expect(coords.a).not.toBeNull();
    expect(coords.b).not.toBeNull();
    expect(Math.abs(coords.a!.x - coords.b!.x)).toBeLessThanOrEqual(1.0);
    expect(Math.abs(coords.a!.y - coords.b!.y)).toBeLessThanOrEqual(1.0);
    return coords.a!;
  };

  // Zoom in so panning is unconstrained by full-view bounds, verify alignment, then pan.
  await page.evaluate(() => (window as unknown as W).spexOverlay!.zoomBy(2));
  const before = await checkAligned();

  // Panning the shared camera moves every layer identically and keeps alignment <= 1 px.
  await page.evaluate(() => (window as unknown as W).spexOverlay!.panBy(40, -25));
  const after = await checkAligned();
  expect(Math.abs(after.x - before.x - 40)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(after.y - before.y + 25)).toBeLessThanOrEqual(1.5);
});
