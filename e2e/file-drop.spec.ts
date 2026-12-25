// A file dropped on the desktop window opens in the Spectrum view, whatever is
// shown. Tested in the web app, with that call of the desktop's provider added
// to the web's one; `tauri.test.ts` tests the call itself.
import { expect, type Page, test } from "@playwright/test";

declare global {
  interface Window {
    __drop?: (paths: string[]) => void;
  }
}

/** Opens the app on `query` with a provider that `drop` can reach. */
async function openDesktopLike(page: Page, query: string) {
  // The module is changed as it is served: the viewer subscribes when it is first shown.
  await page.route(/spex-protocol\/src\/http\.ts/, async (route) => {
    const response = await route.fetch();
    const body = `${await response.text()}
HttpDataProvider.prototype.onFilesDropped = (onDrop) => {
  window.__drop = onDrop;
  return () => { if (window.__drop === onDrop) delete window.__drop; };
};`;
    await route.fulfill({ response, body });
  });
  await page.goto(query);
  await page.waitForFunction(() => !!window.__drop);
}

const drop = (page: Page, ...paths: string[]) => page.evaluate((p) => window.__drop!(p), paths);

test("a dropped file replaces the spectrum shown", async ({ page }) => {
  await openDesktopLike(page, "/?file=2d_real.ft2");
  const title = page.getByTestId("spex-title");
  await expect(title).toContainText("2d_real.ft2");
  // Several files: the first, here one plane of a series, which opens at its middle plane.
  await drop(page, "cube3d/test002.ft3", "2d_real.ft2");
  await expect(title).toContainText("test004.ft3");
  // The same file again, after another one.
  await drop(page, "2d_real.ft2");
  await expect(title).toContainText("2d_real.ft2");
});

test("a file dropped on another workspace opens in the Spectrum view", async ({ page }) => {
  await openDesktopLike(page, "/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await page.getByTestId("spex-workspace-nav").getByRole("button", { name: "Table" }).click();
  await expect(page.getByTestId("spex-title")).toHaveCount(0);
  await drop(page, "cube3d/test%03d.ft3");
  await expect(page.getByTestId("spex-title")).toContainText("test004.ft3");
});

test("a dropped file that is no spectrum is refused, and the next one opens", async ({ page }) => {
  await openDesktopLike(page, "/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await drop(page, "peaks.tab");
  await expect(page.getByText(/invalid NMRPipe header/)).toBeVisible();
  await drop(page, "cube3d/test%03d.ft3");
  await expect(page.getByTestId("spex-title")).toContainText("test004.ft3");
});
