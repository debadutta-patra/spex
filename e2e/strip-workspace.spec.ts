// P2-03 3D/4D Strip-Plot Browser E2E: loads a synthetic 40-strip table on
// cube3d/test%03d.ft3, verifies horizontal virtual scrolling keeps
// data-resident-textures <= visible + 4, and verifies -pair interleaving.
import { unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

type W = Window & {
  spexStrips?: {
    load(spectrumPath: string, tabPath: string): Promise<void>;
    setPair(enabled: boolean, pairPath?: string): Promise<void>;
    scrollTo(px: number): Promise<void>;
    scrollToEnd(): Promise<void>;
    residentTextures(): number;
    visibleCount(): number;
    stripCount(): number;
    slotLabels(): string[];
  };
};

test("renders 40 virtualized strips with bounded resident textures and -pair interleaving", async ({ page }) => {
  const tabName = `_e2e_strips40_${Date.now()}.tab`;
  const tabFile = path.join(process.cwd(), "fixtures/golden", tabName);

  const lines = [
    "REMARK synthetic 40-strip table for P2-03",
    "VARS   INDEX X_AXIS Y_AXIS Z_AXIS X_PPM Y_PPM Z_PPM HEIGHT ASS",
    "FORMAT %5d %8.3f %8.3f %8.3f %8.3f %8.3f %8.3f %+e %s",
    "",
  ];
  for (let i = 0; i < 40; i++) {
    const x = 10 + (i % 45);
    const y = 4 + (i % 24);
    const z = 1 + (i % 8);
    const xPpm = 10.5 - (i % 45) * 0.08;
    const yPpm = 128.0 - (i % 24) * 0.7;
    const zPpm = 58.0 - (i % 8) * 1.2;
    lines.push(
      `${String(i + 1).padStart(5)} ${x.toFixed(3).padStart(8)} ${y.toFixed(3).padStart(8)} ${z.toFixed(3).padStart(8)} ${xPpm.toFixed(3).padStart(8)} ${yPpm.toFixed(3).padStart(8)} ${zPpm.toFixed(3).padStart(8)} +1.000000e+02 R${i + 1}`,
    );
  }
  writeFileSync(tabFile, lines.join("\n") + "\n", "utf-8");

  try {
    await page.goto("/?workspace=strips");
    await expect(page.getByTestId("spex-strip-workspace")).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => !!(window as unknown as W).spexStrips);

    await page.evaluate(
      async ({ tab }) => {
        await (window as unknown as W).spexStrips!.load("cube3d/test%03d.ft3", tab);
      },
      { tab: tabName },
    );

    // HN and 15N strips side by side; then the HN strips alone.
    const canvas = page.getByTestId("spex-strip-canvas");
    await expect(canvas).toHaveAttribute("data-state", "ready");
    await expect(canvas).toHaveAttribute("data-strips", "80");
    await page.getByLabel("Strip axes", { exact: true }).selectOption("XZ");
    await expect(canvas).toHaveAttribute("data-strips", "40");

    // Scroll to the end and verify resident texture count stays bounded by visible + 4.
    await page.evaluate(async () => {
      await (window as unknown as W).spexStrips!.scrollToEnd();
    });
    const stats = await page.evaluate(() => {
      const s = (window as unknown as W).spexStrips!;
      return { resident: s.residentTextures(), visible: s.visibleCount() };
    });
    expect(stats.resident).toBeGreaterThan(0);
    expect(stats.resident).toBeLessThanOrEqual(stats.visible + 4);
    expect(Number(await canvas.getAttribute("data-resident-textures"))).toBe(stats.resident);

    // Enable -pair mode and confirm primary/pair interleaving (80 strips total).
    await page.evaluate(async () => {
      await (window as unknown as W).spexStrips!.setPair(true, "cube3d/test%03d.ft3");
    });
    await expect(canvas).toHaveAttribute("data-strips", "80");
    const firstFour = await page.evaluate(() => (window as unknown as W).spexStrips!.slotLabels().slice(0, 4));
    expect(firstFour).toEqual(["primary:R1", "pair:R1", "primary:R2", "pair:R2"]);
  } finally {
    try {
      unlinkSync(tabFile);
    } catch {
      // ignore
    }
  }
});
