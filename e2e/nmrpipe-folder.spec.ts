// Proc ▸ NMRPipe folder…: a window of the desktop app, tested here in the web
// app with the two calls of the desktop's provider added to the web's one.
// `spex-service` tests what they do (`config.rs`).
import { expect, type Page, test } from "@playwright/test";

interface Settings {
  nmrbase: string | null;
  bintype: string | null;
  problem: string | null;
  fromEnvironment: boolean;
  file: string | null;
}

const NONE: Settings = { nmrbase: null, bintype: null, problem: null, fromEnvironment: false, file: "/home/u/.config/spex.toml" };
const GOOD = "/opt/nmrpipe";

/** Opens the app with a backend that knows one good folder, `GOOD`. */
async function openDesktopLike(page: Page, settings: Settings) {
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
  await page.evaluate(
    async ({ settings, GOOD }) => {
      const url = performance.getEntriesByType("resource").find((r) => /spex-protocol\/src\/http\.ts/.test(r.name))!.name;
      const { HttpDataProvider } = (await import(/* @vite-ignore */ url)) as { HttpDataProvider: { prototype: Record<string, unknown> } };
      let now = settings;
      Object.assign(HttpDataProvider.prototype, {
        pickPath: async () => `${GOOD}/com`,
        nmrPipeSettings: async () => now,
        setNmrPipeFolder: async (folder: string) => {
          if (folder && !folder.startsWith(GOOD)) {
            throw new Error(`no 64-bit NMRPipe in ${folder}`);
          }
          now = { ...now, nmrbase: folder ? GOOD : null, bintype: folder ? "linux239_64" : null, problem: null };
          return now;
        },
      });
    },
    { settings, GOOD },
  );
  // The Spectrum view looks at what its provider can do when it is made.
  const nav = page.getByTestId("spex-workspace-nav");
  await nav.getByRole("button", { name: "Table" }).click();
  await page.getByRole("button", { name: "Back to spectrum" }).click();
  await expect(page.getByTestId("spex-title")).toContainText("2d_real.ft2");
}

async function openWindow(page: Page) {
  await page.getByRole("menubar").getByText("Proc", { exact: true }).click();
  await page.getByRole("menuitem", { name: "NMRPipe folder…" }).click();
  return page.getByTestId("spex-nmrpipe-folder");
}

test("the web app has no such menu item: the server's folder is not the user's to choose", async ({ page }) => {
  await page.goto("/?file=2d_real.ft2");
  await page.getByRole("menubar").getByText("Proc", { exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Execute script" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "NMRPipe folder…" })).toHaveCount(0);
});

test("a folder is chosen, refused when it does not work, and taken out again", async ({ page }) => {
  await openDesktopLike(page, NONE);
  const window = await openWindow(page);
  const field = window.getByRole("textbox", { name: "NMRPipe folder" });
  const save = window.getByRole("button", { name: "Save" });
  await expect(field).toBeFocused();
  await expect(window.getByRole("status")).toContainText("No folder is chosen");
  await expect(window).toContainText("Kept in /home/u/.config/spex.toml");
  await expect(save).toBeDisabled();

  await field.fill("/tmp");
  await save.click();
  await expect(window.getByRole("alert")).toContainText("no 64-bit NMRPipe in /tmp");
  await expect(field).toHaveValue("/tmp");

  // The folder of the scripts was chosen: the one around it is used.
  await window.getByRole("button", { name: "Browse…" }).click();
  await expect(field).toHaveValue(`${GOOD}/com`);
  await expect(window.getByRole("alert")).toHaveCount(0);
  await field.press("Enter");
  await expect(window.getByRole("status")).toHaveText("In use: the programs in nmrbin.linux239_64.");
  await expect(field).toHaveValue(GOOD);
  await expect(save).toBeDisabled();

  await field.press("Escape");
  await expect(window).toHaveCount(0);
  await expect(page.getByTestId("spex-viewer")).toBeFocused();

  const again = await openWindow(page);
  await expect(field).toHaveValue(GOOD);
  await field.fill("");
  await save.click();
  await expect(again.getByRole("status")).toContainText("No folder is chosen");
});

test("a folder that stopped working says why, and SPEX_NMRBASE leaves nothing to choose", async ({ page }) => {
  await openDesktopLike(page, { ...NONE, nmrbase: "/old", bintype: "linux239_64", problem: "/old/nmrbin.linux239_64 is not a directory" });
  const window = await openWindow(page);
  await expect(window.getByRole("status")).toContainText("No script can run with this folder: /old/nmrbin.linux239_64 is not a directory");
  await expect(window.getByRole("button", { name: "Save" })).toBeEnabled();

  await openDesktopLike(page, { ...NONE, nmrbase: GOOD, bintype: "linux239_64", fromEnvironment: true });
  await openWindow(page);
  await expect(window.getByRole("status")).toContainText("In use");
  await expect(window).toContainText("SPEX_NMRBASE is set");
  await expect(window.getByRole("textbox", { name: "NMRPipe folder" })).toHaveAttribute("readonly", "");
  await expect(window.getByRole("button", { name: "Browse…" })).toBeDisabled();
  await expect(window.getByRole("button", { name: "Save" })).toBeDisabled();
});
