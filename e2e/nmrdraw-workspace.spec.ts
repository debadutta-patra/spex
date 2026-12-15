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

test("rubber-band zoom then history back restores the image", async ({ page }) => {
  const problems = await openWorkspace(page);
  const before = await pixels(page);
  const fullView = await view(page);

  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.75, { steps: 5 });
  await page.mouse.up();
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

  // Keyboard: zoom again, then Backspace (classic spex extension) goes back.
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 });
  await page.mouse.up();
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
  expect(fhi1 / fhi0).toBeCloseTo(1.4, 3);

  await page.keyboard.press("-");
  await settle(page);
  expect(await pixels(page)).toBe(before);
  expect(await commits(page)).toBe(commits0);

  // Wheel zoom and panning are hot too.
  await page.mouse.wheel(0, -240);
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
  await expect(page.getByTestId("spex-mouse-mode")).toHaveText("2D Location");
  await page.keyboard.press("z");
  await expect(page.getByTestId("spex-mouse-mode")).toHaveText("2D Zoom: drag a box");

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
