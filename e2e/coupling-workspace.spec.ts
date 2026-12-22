// P3-03 CouplingWorkspace E2E: loads synthetic IP/AP golden doublets, checks
// auto-pairing + RDCs, manually re-pairs V31 to the decoy peak, exports `.tab`,
// and runs COSY ACME multiplet fitting.
import { existsSync, unlinkSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

type W = Window & {
  spexCoupling?: {
    pairs(): Array<{ id: number; assignment: string; jHz: number; rdcHz?: number | null; manual: boolean }>;
    acme(): { signal: { jActive: number }; rms: number } | null;
  };
};

test("pairs IP/AP doublets, manually re-pairs V31, exports .tab, and fits COSY ACME", async ({ page }) => {
  const tempRel = `ipap/_e2e_rdc_${Date.now()}.tab`;
  const tempAbs = path.join(process.cwd(), "fixtures/golden", tempRel);

  try {
    await page.goto("/?workspace=coupling");
    await expect(page.getByTestId("coupling-workspace")).toBeVisible({ timeout: 30_000 });

    await page.waitForFunction(() => ((window as unknown as W).spexCoupling?.pairs().length ?? 0) === 5, {
      timeout: 30_000,
    });

    await expect(page.getByTestId("coupling-status")).toContainText("5 RDCs");

    // V31 starts paired to its true isotropic partner (J ≈ 93.6 Hz).
    const beforeJ = await page.evaluate(
      () => (window as unknown as W).spexCoupling!.pairs().find((p) => p.assignment === "V31")!.jHz,
    );
    expect(Math.abs(beforeJ - 93.6)).toBeLessThan(0.2);

    // Manually re-pair V31 to decoy DIF #6 (~108 Hz).
    await page.getByTestId("coupling-repair-V31").selectOption("6");
    const afterPair = await page.evaluate(() =>
      (window as unknown as W).spexCoupling!.pairs().find((p) => p.assignment === "V31")!,
    );
    expect(afterPair.manual).toBe(true);
    expect(Math.abs(afterPair.jHz - 108.0)).toBeLessThan(0.5);

    // Export .tab and confirm file was written.
    await page.getByTestId("coupling-export-path").fill(tempRel);
    await page.getByTestId("coupling-export-btn").click();
    await expect(page.getByTestId("coupling-status")).toContainText("Exported 5 couplings");
    expect(existsSync(tempAbs)).toBe(true);

    // Switch to COSY ACME tab and confirm J_active ≈ 8.4 Hz.
    await page.getByTestId("coupling-tab-acme").click();
    await expect(page.getByTestId("coupling-acme-view")).toBeVisible();
    await page.waitForFunction(() => !!(window as unknown as W).spexCoupling?.acme(), { timeout: 30_000 });
    const acmeJ = await page.evaluate(() => (window as unknown as W).spexCoupling!.acme()!.signal.jActive);
    expect(Math.abs(acmeJ - 8.4)).toBeLessThan(0.15);
  } finally {
    try {
      unlinkSync(tempAbs);
    } catch {
      // ignore if never created
    }
  }
});
