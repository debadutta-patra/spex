// The P1-13 shell: menu bar (every enabled item fires its command, keyboard
// use), File ▸ Convert as a full-window view, and
// the panel layout kept between visits. Runs apps/web against spex-server on
// the golden 2D plane (dev build: window.spexNmrDraw is mounted).
import { expect, type Locator, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

/** What the dev build exposes on window (packages/spex-ui NmrDrawDebugHandle). */
type W = Window & { spexNmrDraw?: { store: SpexStore } };

/**
 * Enabled items not clicked in the sweep: Convert leaves the spectrum view
 * (tested below), Execute script would run fixtures/golden/nmrproc.com and
 * Auto-Process 1D runs proc1d.com through NMRPipe (the sweep leaves a slice
 * shown: Phase pivot opens the phasing row, which picks one).
 */
const NOT_CLICKED = new Set(["convert", "executeScript", "autoProcess1D", "openRecent"]);

const MENUS = ["File", "Draw", "1D", "Mouse", "Peak", "Proc"];

async function openWorkspace(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto("/");
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-state", "ready");
  await page.waitForFunction(() => !!(window as W).spexNmrDraw);
  return problems;
}

function openMenu(page: Page, name: string): Promise<Locator> {
  return page
    .getByRole("menubar", { name: "Menu bar" })
    .getByRole("menuitem", { name, exact: true })
    .click()
    .then(() => page.getByRole("menu", { name }));
}

/** The menu's items as [command, disabled] in menu order. */
async function items(menu: Locator): Promise<[string, boolean][]> {
  return menu
    .locator("[data-command]")
    .evaluateAll((els) => els.map((e) => [e.getAttribute("data-command")!, e.getAttribute("aria-disabled") === "true"]));
}

test("every enabled menu item fires its command", async ({ page }) => {
  const problems = await openWorkspace(page);
  const root = page.getByTestId("spex-nmrdraw");
  const fired: string[] = [];
  const disabled: string[] = [];

  for (const name of MENUS) {
    const listed = await items(await openMenu(page, name));
    expect(listed.length, name).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    for (const [command, isDisabled] of listed) {
      if (isDisabled) {
        disabled.push(command);
        continue;
      }
      if (NOT_CLICKED.has(command)) {
        continue;
      }
      await root.evaluate((el) => delete (el as HTMLElement).dataset.lastCommand);
      const menu = await openMenu(page, name);
      await menu.locator(`[data-command="${command}"]`).click();
      await expect(menu, `${name} closes after ${command}`).toHaveCount(0);
      await expect(root, `${name} ▸ ${command}`).toHaveAttribute("data-last-command", command);
      fired.push(command);
      // Close what the command opened.
      if (command === "selectFile") {
        await page.getByRole("dialog", { name: "Open spectrum" }).getByRole("button", { name: "Cancel" }).click();
      } else if (command === "colors2D") {
        await expect(page.getByTestId("spex-colours")).toBeVisible();
        await page.getByTestId("spex-colours").getByRole("button", { name: "Done" }).click();
      } else if (command === "settings2D" || command === "settings1D" || command === "limits2D") {
        const id = { settings2D: "spex-settings-2d", settings1D: "spex-settings-1d", limits2D: "spex-limits-2d" }[command];
        await expect(page.getByTestId(id)).toBeVisible();
        await page.getByTestId(id).getByRole("button", { name: "Done" }).click();
      } else if (command === "calibrateAxis") {
        await expect(page.getByTestId("spex-calibrate-dialog")).toBeVisible();
        await page.getByTestId("spex-calibrate-dialog").getByRole("button", { name: "Done" }).click();
      } else if (command === "hardCopyPlot") {
        await expect(page.getByTestId("spex-export-dialog")).toBeVisible();
        await page.getByTestId("spex-export-dialog").getByRole("button", { name: "Done" }).click();
      } else if (command === "write") {
        // Left open, it can cover the × of the peaks panel: how far it reaches depends on the fonts.
        await page.getByTestId("spex-write-dialog").getByRole("button", { name: "Cancel" }).click();
      } else if (command === "infoWindow") {
        await page.getByTestId("spex-info-window").getByRole("button", { name: "Done" }).click();
      } else if (command === "about") {
        await page.getByTestId("spex-about").getByRole("button", { name: "Done" }).click();
      } else if (command === "nmrPipeCommand") {
        await page.getByTestId("spex-nmrpipe-command").getByRole("button", { name: "Done" }).click();
      } else if (command === "macroEdit") {
        await page.getByTestId("spex-script-window").getByRole("button", { name: "Close macro editor" }).click();
      } else if (command === "peakDetection" || command === "peakEdit" || command === "peakPick") {
        const panel = page.getByTestId("spex-peaks-panel");
        if (await panel.isVisible()) {
          await panel.getByRole("button", { name: "Close peaks panel" }).click();
        }
      }
    }
  }

  // Quit is a desktop item: hidden on the web.
  const file = await openMenu(page, "File");
  await expect(file.locator('[data-command="quit"]')).toHaveCount(0);
  await expect(file.getByRole("menuitem", { name: /Open…/ })).toHaveText(/^S\)\s*Open…/);
  await page.keyboard.press("Escape");

  expect(fired).toEqual(expect.arrayContaining(["selectFile", "drawContours", "drawPixmap", "dotPlot", "fullView", "zoomBack", "macroEdit", "procPanel"]));
  expect(problems).toEqual([]);
});

test("menu items act like their keys", async ({ page }) => {
  const problems = await openWorkspace(page);
  const root = page.getByTestId("spex-nmrdraw");

  // Draw ▸ PixMap and ▸ Both, by mouse; the radio items follow the draw mode.
  await (await openMenu(page, "Draw")).getByRole("menuitemradio", { name: /PixMap/ }).click();
  await expect(root).toHaveAttribute("data-draw-mode", "pixmap");
  const draw = await openMenu(page, "Draw");
  await expect(draw.getByRole("menuitemradio", { name: /PixMap/ })).toHaveAttribute("aria-checked", "true");
  await expect(draw.getByRole("menuitemradio", { name: /Contours/ })).toHaveAttribute("aria-checked", "false");
  // Typing an item's key letter in an open menu runs it ("d) Contours").
  await page.keyboard.press("d");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Keyboard only: focus the menu bar, Right to Draw, Down into it, Down to PixMap, Enter.
  await page.getByRole("menubar").getByRole("menuitem", { name: "File", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menu", { name: "Draw" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(root).toHaveAttribute("data-draw-mode", "pixmap");
  // The plot has the keys again: "d" is Contours.
  await page.keyboard.press("d");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");

  // Proc ▸ Macro edit opens the script editor over the plot, as "m" does. A menu opens over it.
  await (await openMenu(page, "Proc")).getByRole("menuitem", { name: /Macro edit/ }).click();
  await expect(page.getByTestId("spex-script-window").getByTestId("spex-macro-editor")).toBeVisible();

  // Proc ▸ Processing panel collapses the left panel to its rail.
  const panel = page.getByTestId("spex-left-panel");
  await expect(panel).toHaveAttribute("data-open", "true");
  await (await openMenu(page, "Proc")).getByRole("menuitem", { name: /Processing panel/ }).click();
  await expect(panel).toHaveAttribute("data-open", "false");

  // File ▸ Open… replaces the toolbar's file box; recent files are listed in File.
  await (await openMenu(page, "File")).getByRole("menuitem", { name: /Open…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Open spectrum" });
  await expect(dialog.getByLabel("Spectrum path")).toBeFocused();
  await dialog.getByLabel("Spectrum path").fill("cube3d/test%03d.ft3");
  await dialog.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("cube3d/test%03d.ft3");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveTitle("cube3d/test%03d.ft3 — spex");
  const file = await openMenu(page, "File");
  await file.getByRole("menuitem", { name: "2d_real.ft2", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("2d_real.ft2:");
  await expect(page).toHaveTitle("2d_real.ft2 — spex");
  expect(problems).toEqual([]);
});

test("File ▸ Convert shows the conversion view; Back returns to the spectrum", async ({ page }) => {
  const problems = await openWorkspace(page);
  // nmrDraw's title form (P1-14): dimensions, kind, file and axis sizes.
  await expect(page.getByTestId("spex-title")).toHaveText(/^2D, Plane: \.\/2d_real\.ft2 \(\d+\)\(\d+\)$/);
  await (await openMenu(page, "File")).getByRole("menuitem", { name: /Convert spectrometer data/ }).click();
  await expect(page.getByTestId("spex-conversion-view")).toBeVisible();
  await expect(page.getByLabel("Spectrometer directory")).toBeVisible();
  await expect(page.getByTestId("spex-nmrdraw")).toHaveCount(0);
  await expect(page).toHaveTitle("Convert spectrometer data — spex");

  await page.getByRole("button", { name: "Back to spectrum" }).click();
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", "ready");
  await expect(page.getByRole("status")).toContainText("2d_real.ft2:");
  await expect(page).toHaveTitle("2d_real.ft2 — spex");
  expect(problems).toEqual([]);
});

test("the left panel and the dock keep their size and state across reloads", async ({ page }) => {
  const problems = await openWorkspace(page);
  const layout = () => page.evaluate(() => (window as W).spexNmrDraw!.store.getState().layout);
  const initial = await layout();

  // Collapse the left panel; open the dock on the job log and make it taller by keyboard.
  await page.getByRole("button", { name: "Collapse processing panel" }).click();
  await page.getByRole("tab", { name: "Job log" }).click();
  await expect(page.getByTestId("spex-dock")).toHaveAttribute("data-open", "true");
  await page.getByRole("separator", { name: "Resize dock" }).focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  expect((await layout()).dock.height).toBe(initial.dock.height + 32);

  // Dragging the dock's splitter resizes it live and commits once on release.
  const handle = (await page.getByRole("separator", { name: "Resize dock" }).boundingBox())!;
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 20, { steps: 4 });
  await page.mouse.move(x, y - 40, { steps: 4 });
  await page.mouse.up();
  const saved = await layout();
  expect(saved.dock.height).toBe(initial.dock.height + 32 + 40);

  await openWorkspace(page);
  expect(await layout()).toEqual({ ...saved, leftPanel: { ...saved.leftPanel, open: false } });
  await expect(page.getByTestId("spex-left-panel")).toHaveAttribute("data-open", "false");
  await expect(page.getByTestId("spex-dock")).toHaveAttribute("data-open", "true");
  await expect(page.getByRole("tab", { name: "Job log" })).toHaveAttribute("aria-selected", "true");
  expect(problems).toEqual([]);
});
