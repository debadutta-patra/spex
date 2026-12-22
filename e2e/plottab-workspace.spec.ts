// P3-01 PlotTabWorkspace E2E: loads synthetic relaxation.tab, verifies XY plot
// with error bars (visual snapshot across both GPU and SwiftShader backends),
// tests spex-core WASM exponential fit overlay, hot-path brush-to-grid selection
// with zero React commits during drag, reverse grid-to-plot selection, vector
// export, and typed cell edit + staged save round-trip.
import { unlinkSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

type W = Window & {
  spexPlotTab?: {
    openTab(path: string): Promise<void>;
    saveTab(path?: string): Promise<void>;
    selectedRows(): number[];
    pointScreenCoords(seriesId: string, pointIndex: number): { x: number; y: number } | null;
    exportPlot(format: "svg" | "pdf" | "eps"): string | Uint8Array;
    table(): { vars: string[]; rows: Array<Array<number | string | null>> } | null;
  };
  __spexDevStats?: { commits: number };
};

test("renders relaxation XY plot with error bars, brushes rows without React commits, fits exponential, and round-trips edits", async ({
  page,
}) => {
  const tempName = `_e2e_plottab_${Date.now()}.tab`;
  const tempPath = path.join(process.cwd(), "fixtures/golden", tempName);

  try {
    await page.goto("/?workspace=plotTab&tab=relaxation.tab");
    const ws = page.getByTestId("spex-plottab-workspace");
    await expect(ws).toBeVisible({ timeout: 30_000 });

    const canvas = page.getByTestId("spex-plottab-canvas");
    await expect(canvas).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await expect(canvas).toHaveAttribute("data-gl-errors", "");
    await page.waitForFunction(() => !!(window as unknown as W).spexPlotTab?.table());

    // Confirm default columns loaded: DELAY_MS vs INTENSITY_G12 with DINT_G12 error bars.
    await expect(ws.getByLabel("X column")).toHaveValue("DELAY_MS");
    await expect(ws.getByLabel("Error column")).toHaveValue("DINT_G12");

    // Visual snapshot of the WebGL2 XY plot + 2D HUD (ticks, legend, error bars).
    await expect(page.getByTestId("spex-plottab-stage")).toHaveScreenshot("plottab-relaxation-errorbars.png");

    // Enable spex-core WASM exponential fit overlay and check recovered parameters.
    await ws.getByLabel("Fit overlay").selectOption("exponential");
    const fitBox = page.getByTestId("spex-plottab-fit-params");
    await expect(fitBox).toBeVisible();
    await expect(fitBox).toContainText(/amp/i);
    await expect(fitBox).toContainText(/rate/i);
    await expect(fitBox).toContainText(/0\.0014|0\.0015/);

    // Brush-select the first 4 points on the plot; verify zero React commits during drag.
    const p0 = await page.evaluate(() => (window as unknown as W).spexPlotTab!.pointScreenCoords("INTENSITY_G12", 0));
    const p3 = await page.evaluate(() => (window as unknown as W).spexPlotTab!.pointScreenCoords("INTENSITY_G12", 3));
    expect(p0).not.toBeNull();
    expect(p3).not.toBeNull();

    const startX = Math.min(p0!.x, p3!.x) - 10;
    const startY = Math.min(p0!.y, p3!.y) - 10;
    const endX = Math.max(p0!.x, p3!.x) + 10;
    const endY = Math.max(p0!.y, p3!.y) + 10;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    const commitsBefore = await page.evaluate(() => (window as unknown as W).__spexDevStats?.commits ?? 0);
    await page.mouse.move((startX + endX) / 2, (startY + endY) / 2, { steps: 5 });
    await page.mouse.move(endX, endY, { steps: 5 });
    const commitsDuring = await page.evaluate(() => (window as unknown as W).__spexDevStats?.commits ?? 0);
    await page.mouse.up();

    expect(commitsDuring).toBe(commitsBefore);

    // Matching grid rows [0, 1, 2, 3] are highlighted and summary stats update to count 4.
    const selected = await page.evaluate(() => (window as unknown as W).spexPlotTab!.selectedRows());
    expect(selected).toEqual([0, 1, 2, 3]);
    await expect(canvas).toHaveAttribute("data-selected-count", "4");

    const grid = page.getByTestId("spex-gdb-grid");
    for (const r of [0, 1, 2, 3]) {
      await expect(grid.locator(`tr[data-source-row="${r}"]`)).toHaveAttribute("data-selected", "true");
    }
    await expect(grid.locator('tr[data-source-row="5"]')).toHaveAttribute("data-selected", "false");
    await expect(page.getByTestId("spex-plottab-stats")).toContainText("4 selected rows");

    // Reverse selection: clicking row 6 in GdbGrid selects only row 6 on the plot.
    await grid.locator('tr[data-source-row="6"]').click();
    await expect(canvas).toHaveAttribute("data-selected-count", "1");

    // Double-click NOTE cell of row 0, edit to "edited", save to temp file, reload, and verify round-trip.
    const noteCell = grid.locator('tr[data-source-row="0"] td[data-col="NOTE"]');
    await noteCell.dblclick();
    const input = grid.getByLabel("Edit NOTE row 1");
    await expect(input).toBeVisible();
    await input.fill("edited");
    await input.press("Enter");
    await expect(noteCell).toHaveText("edited");

    await ws.getByLabel("Table path").fill(tempName);
    await ws.getByRole("button", { name: /^Save/ }).click();
    await expect(ws.getByRole("status")).toContainText(`Saved ${tempName}`);

    // Reload from disk and confirm persistence.
    await ws.getByRole("button", { name: "Load", exact: true }).click();
    await expect(ws.getByRole("status")).toContainText(`Loaded ${tempName}`);
    await expect(grid.locator('tr[data-source-row="0"] td[data-col="NOTE"]')).toHaveText("edited");

    // Verify vector export produces valid SVG and PDF from the live plot.
    const exportCheck = await page.evaluate(() => {
      const api = (window as unknown as W).spexPlotTab!;
      const svg = api.exportPlot("svg") as string;
      const pdf = api.exportPlot("pdf") as Uint8Array;
      return { hasSvg: svg.includes("<svg") && svg.includes("DELAY_MS"), pdfLen: pdf.byteLength };
    });
    expect(exportCheck.hasSvg).toBe(true);
    expect(exportCheck.pdfLen).toBeGreaterThan(200);
  } finally {
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore if never created
    }
  }
});
