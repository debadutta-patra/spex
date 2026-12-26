// The log file of the desktop app: File ▸ Show log file, and the error screen's
// button and report. Tested here in the web app, with the calls of the
// desktop's provider added to the web's one.
import { expect, type Page, test } from "@playwright/test";

const openFile = (page: Page) => page.getByRole("menubar").getByText("File", { exact: true }).click();

type Written = [level: string, message: string, detail: string];

/** Adds the two calls of the desktop. The second time and after, the log does not show. */
async function addLogCalls(page: Page) {
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").find((r) => /spex-protocol\/src\/http\.ts/.test(r.name))!.name;
    const { HttpDataProvider } = (await import(/* @vite-ignore */ url)) as { HttpDataProvider: { prototype: Record<string, unknown> } };
    let calls = 0;
    const written: unknown[] = [];
    Object.assign(window, { written });
    HttpDataProvider.prototype.writeLog = async (...entry: unknown[]) => void written.push(entry);
    HttpDataProvider.prototype.showLogFile = async () => {
      document.documentElement.dataset.logShown = String(++calls);
      if (calls > 1) {
        throw new Error("There is no log file at /tmp/spex.log");
      }
    };
  });
}

const written = (page: Page) => page.evaluate(() => (window as unknown as { written: Written[] }).written);

/** Shows the Table workspace with an answer that no table view can show. */
async function breakTable(page: Page) {
  await page.route("**/api/v1/files/tab*", (route) => route.fulfill({ json: { vars: ["X"], formats: null, remarks: [], data: [], rows: null } }));
  await page.getByTestId("spex-workspace-nav").getByRole("button", { name: "Table" }).click();
  const screen = page.getByTestId("spex-error-screen");
  await expect(screen).toContainText("This workspace stopped working");
  return screen;
}

test("the web app has no such item: the server's log is not the user's", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await openFile(page);
  await expect(page.getByRole("menuitem", { name: "Print/Export…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Show log file" })).toHaveCount(0);
});

test("the item shows the log file, and the status bar says why it cannot", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await addLogCalls(page);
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

test("a workspace that fails to render is reported, and its screen shows the log file", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await addLogCalls(page);
  const screen = await breakTable(page);
  const reports = await written(page);
  expect(reports).toHaveLength(1);
  const [level, message, detail] = reports[0]!;
  expect(level).toBe("error");
  expect(message).toMatch(/^the Table workspace stopped working: ./);
  // Where the error was thrown, then the components around it.
  expect(detail).toMatch(/\bat [^]*\nin:\n\s+at /);
  expect(detail).toContain("PlotTabWorkspace");

  const button = screen.getByRole("button", { name: "Show log file" });
  await button.click();
  await expect(page.locator("html")).toHaveAttribute("data-log-shown", "1");
  await expect(screen).not.toContainText("There is no log file");
  await button.click();
  await expect(screen).toContainText("There is no log file at /tmp/spex.log");
});

test("in the web app the error screen has no log to show", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  const screen = await breakTable(page);
  await expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(screen.getByRole("button", { name: "Show log file" })).toHaveCount(0);
  await expect(screen).not.toContainText("log file");
});
