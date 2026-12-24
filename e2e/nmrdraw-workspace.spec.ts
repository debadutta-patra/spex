// NmrDrawWorkspace (P1-07a): rubber-band zoom and history, contour stepping
// without React commits, and keymap mode switching, on the golden 2D plane
// served by spex-server through apps/web (dev build: DevProfiler and the
// window.spexNmrDraw debug handle are mounted).
import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

/** What NmrDrawWorkspace's `debugHandle` exposes (packages/spex-ui NmrDrawDebugHandle). */
interface NmrDrawDebugHandle {
  store: SpexStore;
  pixels(): string;
  view(): { x0: number; x1: number; y0: number; y1: number };
  historyDepth(): number;
  mouseMode(): string;
}

/** DevProfiler's commit counter (packages/spex-ui SpexDevStats). */
interface SpexDevStats {
  commits: number;
}

declare global {
  interface Window {
    spexNmrDraw?: NmrDrawDebugHandle;
    __SPEX_DEV__?: SpexDevStats;
  }
}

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
  await expect(canvas).toHaveAttribute("data-gl-errors", "0");
  await page.waitForFunction(() => !!window.spexNmrDraw && !!window.__SPEX_DEV__);
  return problems;
}

const pixels = (page: Page) => page.evaluate(() => window.spexNmrDraw!.pixels());
const view = (page: Page) => page.evaluate(() => window.spexNmrDraw!.view());
const commits = (page: Page) => page.evaluate(() => window.__SPEX_DEV__!.commits);
/** Waits two animation frames so any pending render or React commit has run. */
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Hovers the plane at fractions of the plot (0,0 = top-left). */
async function hoverPlot(page: Page, fx: number, fy: number) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
}

test("2D Zoom box (z, then right click) and history back restore the image", async ({ page }) => {
  const problems = await openWorkspace(page);
  const before = await pixels(page);
  const fullView = await view(page);

  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  const drag = async (fx0: number, fy0: number, fx1: number, fy1: number) => {
    await page.mouse.move(box.x + box.width * fx0, box.y + box.height * fy0);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * ((fx0 + fx1) / 2), box.y + box.height * ((fy0 + fy1) / 2), { steps: 5 });
    await page.mouse.move(box.x + box.width * fx1, box.y + box.height * fy1, { steps: 5 });
    await page.mouse.up();
  };
  // Classic, no mouse mode: a left-drag does nothing (nmrDraw).
  await expect(page.getByTestId("spex-mouse-mode")).toHaveAttribute("title", /^Mouse Wheel Enabled/);
  await drag(0.3, 0.25, 0.7, 0.75);
  await settle(page);
  expect(await view(page)).toEqual(fullView);

  // 2D Zoom: the left button draws the box, the right button zooms to it.
  await page.keyboard.press("z");
  await drag(0.3, 0.25, 0.7, 0.75);
  await settle(page);
  expect(await view(page)).toEqual(fullView);
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5, { button: "right" });
  await settle(page);

  const zoomed = await view(page);
  expect(zoomed.x1 - zoomed.x0).toBeLessThan(fullView.x1 - fullView.x0);
  expect(await page.evaluate(() => window.spexNmrDraw!.historyDepth())).toBe(1);
  expect(await pixels(page)).not.toBe(before);
  // The settled view went to the store on release.
  expect(await page.evaluate(() => window.spexNmrDraw!.store.getState().view)).toEqual(zoomed);

  // Draw ▸ Back (the toolbar button moved into the menu bar, P1-13).
  await page.getByRole("menuitem", { name: "Draw" }).click();
  await page.getByRole("menu", { name: "Draw" }).getByRole("menuitem", { name: /Back/ }).click();
  await settle(page);
  expect(await view(page)).toEqual(fullView);
  expect(await pixels(page)).toBe(before);

  // Modern keymap: a left-drag zooms at once; Backspace goes back.
  await page.getByLabel("Keymap mode").selectOption("modern");
  await expect(page.getByTestId("spex-mouse-mode")).toHaveAttribute("title", /^2D Zoom: drag a box/);
  await drag(0.2, 0.2, 0.6, 0.6);
  expect(await pixels(page)).not.toBe(before);
  await page.keyboard.press("Backspace");
  await settle(page);
  expect(await pixels(page)).toBe(before);
  expect(problems).toEqual([]);
});

test("stepping the contour level redraws without a React commit", async ({ page }) => {
  const problems = await openWorkspace(page);
  await hoverPlot(page, 0.5, 0.5);
  await settle(page);
  const first = page.getByLabel("First contour");
  const fhi0 = Number(await first.inputValue());
  expect(fhi0).toBeGreaterThan(0);
  const before = await pixels(page);
  const commits0 = await commits(page);

  await page.keyboard.press("+");
  await settle(page);
  const after = await pixels(page);
  expect(after).not.toBe(before);
  expect(await commits(page)).toBe(commits0);
  // The panel field followed through the store, written to the DOM directly.
  const fhi1 = Number(await first.inputValue());
  // nmrDraw's default Factor, 1.30.
  expect(fhi1 / fhi0).toBeCloseTo(1.3, 3);

  await page.keyboard.press("-");
  await settle(page);
  expect(await pixels(page)).toBe(before);
  expect(await commits(page)).toBe(commits0);

  // Ctrl+wheel zoom is hot too.
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -240);
  await page.keyboard.up("Control");
  await settle(page);
  expect(await commits(page)).toBe(commits0);
  expect(problems).toEqual([]);
});

test("keymap mode switching changes which keys act", async ({ page }) => {
  const problems = await openWorkspace(page);
  const root = page.getByTestId("spex-nmrdraw");
  await expect(root).toHaveAttribute("data-keymap", "classic");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");

  // Classic: "i" is Draw > PixMap, "d" Contours; "2" (2D Toggle) is not available yet.
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("i");
  await expect(root).toHaveAttribute("data-draw-mode", "pixmap");
  await page.keyboard.press("d");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");
  await page.keyboard.press("2");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");
  await expect(page.getByTestId("spex-message")).toHaveText("2) 2D Toggle: not available yet");
  // Classic mouse modes: "l" 2D Location, "z" 2D Zoom.
  await page.keyboard.press("l");
  await expect(page.getByTestId("spex-mouse-mode")).toHaveAttribute("title", /^Location and Intensity\. /);
  await page.keyboard.press("z");
  await expect(page.getByTestId("spex-mouse-mode")).toHaveAttribute("title", /^2D Zoom\. Inside: \[Corner\/Edge\]/);

  await page.getByLabel("Keymap mode").selectOption("modern");
  await expect(root).toHaveAttribute("data-keymap", "modern");
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("2");
  await expect(root).toHaveAttribute("data-draw-mode", "pixmap");
  await page.keyboard.press("i");
  await expect(root).toHaveAttribute("data-draw-mode", "pixmap");
  await page.keyboard.press("3");
  await expect(root).toHaveAttribute("data-draw-mode", "both");
  await page.keyboard.press("1");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");

  await page.getByLabel("Keymap mode").selectOption("classic");
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("2");
  await expect(root).toHaveAttribute("data-draw-mode", "contour");
  expect(problems).toEqual([]);
});
