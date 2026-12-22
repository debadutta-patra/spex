// P2-01 Peak picking, interactive peak editing, undo/redo, .tab round-trip, and
// zero-React-commit peak dragging.
import { unlinkSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

type W = Window & {
  spexNmrDraw?: {
    peaks(): { count: number; dirty: boolean; labels: string[]; xyPpm: number[] };
    clientOfPoint(x: number, y: number): { x: number; y: number };
  };
  __spexDevStats?: { commits: number };
};

test("picks golden peaks, labels/saves/reloads/undoes, and drags without React commits", async ({ page }) => {
  const tempName = `_e2e_peaks_${Date.now()}.tab`;
  const tempPath = path.join(process.cwd(), "fixtures/golden", tempName);

  try {
    await page.goto("/");
    const canvas = page.getByTestId("spex-plane-canvas");
    await expect(canvas).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await page.waitForFunction(() => !!(window as unknown as W).spexNmrDraw);

    // Open Peak ▸ Peak detection and pick peaks on 2d_real.ft2.
    await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Peak", exact: true }).click();
    await page.getByRole("menu", { name: "Peak" }).getByRole("menuitem", { name: /Peak detection/ }).click();
    const panel = page.getByTestId("spex-peaks-panel");
    await expect(panel).toBeVisible();

    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect.poll(async () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.peaks().count)).toBe(3);

    // Label the first peak, save to a temporary .tab, reload, and verify round-trip.
    await panel.locator('[data-peak-row="0"]').click();
    await panel.getByLabel("Peak label").fill("G12_test");
    await panel.getByRole("button", { name: "Set", exact: true }).click();
    await expect.poll(async () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.peaks().labels[0])).toBe("G12_test");

    await panel.getByLabel("Peak table path").fill(tempName);
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.peaks().dirty)).toBe(false);

    // Undo restores unlabeled state; Load restores the saved labeled table.
    await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.peaks().labels[0])).toBe("");

    // The undone table is not what the file holds, so Load asks before it replaces it.
    await panel.getByRole("button", { name: "Load", exact: true }).click();
    await page.getByTestId("spex-confirm").getByRole("button", { name: "Load and lose edits" }).click();
    await expect.poll(async () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.peaks().labels[0])).toBe("G12_test");

    // Enter Edit Mode, close panel to clear view, and drag peak 0 (at ~x=32, y=16).
    await panel.getByTestId("spex-peak-edit-toggle").click();
    await panel.getByRole("button", { name: "Close peaks panel" }).click();

    const p0 = await page.evaluate(() => (window as unknown as W).spexNmrDraw!.clientOfPoint(32, 16));
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    const commitsBefore = await page.evaluate(() => (window as unknown as W).__spexDevStats?.commits ?? 0);
    await page.mouse.move(p0.x + 15, p0.y - 10, { steps: 6 });
    const commitsDuring = await page.evaluate(() => (window as unknown as W).__spexDevStats?.commits ?? 0);
    await page.mouse.up();

    // Hot-path peak drag MUST NOT commit React during pointermove!
    expect(commitsDuring).toBe(commitsBefore);
  } finally {
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore if never created
    }
  }
});
