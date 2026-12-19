// P2-04 Edge 1D projections and SVG/PDF/EPS vector export dialog E2E.
import { expect, test } from "@playwright/test";

type W = Window & {
  spexNmrDraw?: {
    traces(): string[];
  };
};

test("toggles 1D edge projections and previews/exports SVG, PDF, and EPS", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as W).spexNmrDraw);

  // Toggle Draw ▸ Edge projections on -> adds proj-x and proj-y traces in Trace1DRenderer.
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Draw", exact: true }).click();
  await page.getByRole("menu", { name: "Draw" }).getByRole("menuitemcheckbox", { name: /Edge projections/ }).click();
  await expect
    .poll(async () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.traces()))
    .toEqual(expect.arrayContaining(["proj-x", "proj-y"]));

  // Open File ▸ Print/Export… (`P`).
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menu", { name: "File" }).getByRole("menuitem", { name: /Print\/Export/ }).click();

  const dialog = page.getByTestId("spex-export-dialog");
  await expect(dialog).toBeVisible();
  const polyCount = Number(await dialog.locator("[data-polylines]").getAttribute("data-polylines"));
  expect(polyCount).toBeGreaterThan(5);
  await expect(dialog.getByTestId("spex-export-preview").locator("img")).toBeVisible();

  // Switch between SVG, PDF, and EPS formats.
  const formatSelect = dialog.getByLabel("Export format");
  for (const fmt of ["svg", "pdf", "eps"] as const) {
    await formatSelect.selectOption(fmt);
    await dialog.getByRole("button", { name: new RegExp(`Download \\.${fmt.toUpperCase()}`) }).click();
    await expect(dialog.getByTestId("spex-export-status")).toContainText(`spex-spectrum.${fmt}`);
  }
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
});
