// File ▸ About spex: in the web app as it is, and with the calls of the desktop's
// provider added to the web's one.
import { expect, type Page, test } from "@playwright/test";

async function openAbout(page: Page) {
  await page.getByRole("menubar").getByText("File", { exact: true }).click();
  await page.getByRole("menuitem", { name: "About spex" }).click();
  const about = page.getByRole("dialog", { name: "About spex" });
  await expect(about.getByRole("button", { name: "Copy details" })).toBeEnabled();
  return about;
}

/** Keeps what is copied on the page: a headless browser may refuse the clipboard. */
const watchClipboard = (page: Page, allowed = true) =>
  page.evaluate((ok) => {
    const writeText = async (text: string) => {
      if (!ok) {
        throw new Error("not allowed");
      }
      document.documentElement.dataset.copied = text;
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  }, allowed);

test("the web app shows its version, the browser and the graphics, and copies them", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await watchClipboard(page);
  const about = await openAbout(page);
  const details = (await about.getByTestId("spex-about-details").textContent())!;
  expect(details).toMatch(/^spex \d+\.\d+\.\d+ \([0-9a-f]{7}( with changes)?\), web app\nBrowser: Mozilla.*\nGraphics: .*WebGL 2.*$/);
  await expect(about.getByRole("button", { name: "Show log file" })).toHaveCount(0);
  await expect(about).not.toContainText("log file");
  await expect(about.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "https://github.com/debadutta-patra/spex/issues");

  await about.getByRole("button", { name: "Copy details" }).click();
  await expect(about.getByRole("status")).toHaveText("Copied");
  await expect(page.locator("html")).toHaveAttribute("data-copied", details);

  await watchClipboard(page, false);
  await about.getByRole("button", { name: "Copy details" }).click();
  await expect(about.getByRole("status")).toContainText("Select the text above");

  // Escape closes it, and the plot has the keys again.
  await page.keyboard.press("Escape");
  await expect(about).toHaveCount(0);
  await page.keyboard.press("i");
  await expect(page.getByTestId("spex-nmrdraw")).toHaveAttribute("data-draw-mode", "pixmap");
});

test("the desktop app describes the computer and shows the log file", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").find((r) => /spex-protocol\/src\/http\.ts/.test(r.name))!.name;
    const { HttpDataProvider } = (await import(/* @vite-ignore */ url)) as { HttpDataProvider: { prototype: Record<string, unknown> } };
    HttpDataProvider.prototype.systemDetails = async () => ({
      system: "Ubuntu 24.04, x86_64",
      webView: "2.48",
      appImage: true,
      nmrPipe: "nmrbin.linux239_64",
    });
    HttpDataProvider.prototype.showLogFile = async () => {
      throw new Error("There is no log file at /tmp/spex.log");
    };
  });
  const about = await openAbout(page);
  await expect(about.getByTestId("spex-about-details")).toHaveText(
    /^spex [\d.]+ \([^)]+\), desktop app \(AppImage\)\s+System: Ubuntu 24\.04, x86_64\s+Web view: 2\.48\s+NMRPipe: nmrbin\.linux239_64\s+Graphics: /,
  );
  await about.getByRole("button", { name: "Show log file" }).click();
  await expect(about.getByRole("status")).toHaveText("There is no log file at /tmp/spex.log");
  await about.getByRole("button", { name: "Done" }).click();
  await expect(about).toHaveCount(0);
});
