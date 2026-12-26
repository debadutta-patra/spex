// File ▸ Show log file: an item of the desktop app, tested here in the web app
// with the call of the desktop's provider added to the web's one.
import { expect, type Page, test } from "@playwright/test";

const openFile = (page: Page) => page.getByRole("menubar").getByText("File", { exact: true }).click();

test("the web app has no such item: the server's log is not the user's", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await openFile(page);
  await expect(page.getByRole("menuitem", { name: "Print/Export…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Show log file" })).toHaveCount(0);
});

test("the item shows the log file, and the status bar says why it cannot", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").find((r) => /spex-protocol\/src\/http\.ts/.test(r.name))!.name;
    const { HttpDataProvider } = (await import(/* @vite-ignore */ url)) as { HttpDataProvider: { prototype: Record<string, unknown> } };
    let calls = 0;
    HttpDataProvider.prototype.showLogFile = async () => {
      document.documentElement.dataset.logShown = String(++calls);
      if (calls > 1) {
        throw new Error("There is no log file at /tmp/spex.log");
      }
    };
  });
  // The Spectrum view looks at what its provider can do when it is made.
  await page.getByTestId("spex-workspace-nav").getByRole("button", { name: "Table" }).click();
  await page.getByRole("button", { name: "Back to spectrum" }).click();
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");

  for (const time of ["1", "2"]) {
    await openFile(page);
    await page.getByRole("menuitem", { name: "Show log file" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-log-shown", time);
  }
  await expect(page.getByText("There is no log file at /tmp/spex.log")).toBeVisible();
});
