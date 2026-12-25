// A file dropped on the desktop window opens in the Spectrum view, a folder of
// spectrometer data on the conversion page, whatever is shown. Tested in the web app, with that call of the desktop's provider added
// to the web's one; `tauri.test.ts` tests the call itself.
import { promises as fs } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

declare global {
  interface Window {
    __drop?: (dropped: { file: string | null; conversionDir: string | null }) => void;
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

const drop = (page: Page, file: string) => page.evaluate((f) => window.__drop!({ file: f, conversionDir: null }), file);
const dropFolder = (page: Page, dir: string) => page.evaluate((d) => window.__drop!({ file: null, conversionDir: d }), dir);

test("a dropped file replaces the spectrum shown", async ({ page }) => {
  await openDesktopLike(page, "/?file=2d_real.ft2");
  const title = page.getByTestId("spex-title");
  await expect(title).toContainText("2d_real.ft2");
  // One plane of a series, which opens at its middle plane.
  await drop(page, "cube3d/test002.ft3");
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

const golden = path.join(__dirname, "../fixtures/golden");
const vendor = (page: Page) => page.getByTestId("spex-conv-vendor");
const folder = (page: Page) => page.getByLabel("Spectrometer directory");
const yCar = (page: Page) => page.getByLabel("Y CAR", { exact: true });

test("a dropped folder of raw data opens the conversion page, also a second and the same one", async ({ page }) => {
  await openDesktopLike(page, "/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await dropFolder(page, "bruker_2d");
  await expect(vendor(page)).toHaveText("bruker → bruk2pipe, 2D");
  await expect(folder(page)).toHaveValue("bruker_2d");

  // A folder without raw data says so, on the page already shown; the first one reads again after it.
  await dropFolder(page, "cube3d");
  await expect(page.getByTestId("spex-conv-scan-error")).not.toBeEmpty();
  await expect(folder(page)).toHaveValue("cube3d");
  await dropFolder(page, "bruker_2d");
  await expect(page.getByTestId("spex-conv-scan-error")).toHaveCount(0);
  await expect(folder(page)).toHaveValue("bruker_2d");
  await expect(vendor(page)).toBeVisible();

  // A spectrum opens from the conversion page too.
  await drop(page, "2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
});

test("a dropped folder asks before it replaces changed entries, unless the script holds them", async ({ page }) => {
  const copy = "e2e-drop-folder";
  const onDisk = path.join(golden, copy);
  await fs.rm(onDisk, { recursive: true, force: true });
  await fs.cp(path.join(golden, "bruker_2d"), onDisk, { recursive: true });
  try {
    await openDesktopLike(page, `/?workspace=conversion&dir=${copy}`);
    const read = await yCar(page).inputValue();
    await yCar(page).fill("119.5");
    // Also when another workspace is shown.
    await page.getByRole("button", { name: "Back to spectrum" }).click();
    await dropFolder(page, "bruker_2d");
    const question = page.getByTestId("spex-confirm");
    await expect(question).toContainText("Read bruker_2d and lose unsaved entries?");
    await question.getByRole("button", { name: "Keep them" }).click();
    await expect(yCar(page)).toHaveValue("119.5");
    await expect(folder(page)).toHaveValue(copy);

    await page.getByRole("button", { name: "Save Script" }).click();
    await expect(page.getByText(`Saved: ${copy}/fid.com`)).toBeVisible();
    await dropFolder(page, "bruker_2d");
    await expect(folder(page)).toHaveValue("bruker_2d");
    await expect(yCar(page)).toHaveValue(read);
    await expect(question).toHaveCount(0);
  } finally {
    await fs.rm(onDisk, { recursive: true, force: true });
  }
});

test("a folder dropped while a conversion runs is refused, with the reason", async ({ page }) => {
  const copy = "e2e-drop-running";
  const onDisk = path.join(golden, copy);
  await fs.rm(onDisk, { recursive: true, force: true });
  await fs.cp(path.join(golden, "bruker_2d"), onDisk, { recursive: true });
  try {
    await openDesktopLike(page, `/?workspace=conversion&dir=${copy}`);
    await expect(vendor(page)).toBeVisible();
    // The run hangs here, before anything is started.
    await page.route("**/api/v1/jobs", () => undefined);
    await page.getByRole("button", { name: "Execute Script" }).click();
    await expect(page.getByTestId("spex-conv-status")).toHaveText("Running…");
    await dropFolder(page, "bruker_2d");
    await expect(page.getByTestId("spex-conv-scan-error")).toContainText("bruker_2d was not read: a conversion is running");
    await expect(folder(page)).toHaveValue(copy);
  } finally {
    await fs.rm(onDisk, { recursive: true, force: true });
  }
});
