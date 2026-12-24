// The status bar (cursor readout, mouse mode, paths, Shortcuts), the tooltips
// and their keys, and the key map that is remembered.
import { expect, type Page, test } from "@playwright/test";

const canvas = (page: Page) => page.getByTestId("spex-plane-canvas");
const readout = (page: Page) => page.getByTestId("spex-cursor-readout");
const window_ = (page: Page) => page.getByTestId("spex-shortcuts");

async function open(page: Page, file = "2d_real.ft2") {
  await page.goto(`/?file=${file}`);
  await expect(canvas(page)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
}

async function hover(page: Page, fx: number, fy: number) {
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
}

test("the readout names the axes, gives the intensity and moves nothing beside it", async ({ page }) => {
  await open(page);
  const places = () => page.getByTestId("spex-status-bar").evaluate((bar) => Array.from(bar.children, (el) => Math.round(el.getBoundingClientRect().left)));
  const before = await places();
  const seen = new Set<string>();
  for (const [x, y] of [[0.25, 0.75], [0.5, 0.5], [0.75, 0.25], [0.02, 0.98], [0.98, 0.02]] as const) {
    await hover(page, x, y);
    await expect(readout(page)).toHaveText(/^HN: \d+\.\d{3} ppm \| N15: \d+\.\d\d ppm \| Int: -?\d\.\d\de[+-]\d+$/);
    seen.add((await readout(page).textContent())!);
    expect(await places()).toEqual(before);
  }
  expect(seen.size).toBe(5);
});

test("Shortcuts lists the keys of the map in use and what the mouse does; the plot keeps the keys", async ({ page }) => {
  await open(page);
  const button = page.getByRole("button", { name: "? Shortcuts" });
  await expect(button).toHaveAttribute("title", "Keys and mouse buttons (?)");
  await button.click();
  await expect(window_(page)).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const mouse = page.getByTestId("spex-shortcuts-mouse");
  await expect(mouse).toHaveText(/^Mouse Wheel Enabled\./);
  const draw = window_(page).getByRole("region", { name: "Draw" });
  await expect(draw).toContainText("i");
  await expect(draw).toContainText("PixMap");

  await expect(window_(page)).not.toContainText("Shell Command");

  // The keys work while it is open, and it follows the mouse mode.
  await page.keyboard.press("i");
  await expect(page.getByTestId("spex-nmrdraw")).toHaveAttribute("data-draw-mode", "pixmap");
  await page.keyboard.press("z");
  await expect(mouse).toHaveText(/^2D Zoom\. Inside: \[Corner\/Edge\]/);
  await expect(page.getByTestId("spex-mouse-mode")).toHaveText("2D Zoom");

  await page.getByLabel("Keymap mode").selectOption("modern");
  await expect(window_(page)).toContainText("Modern keys");
  await expect(window_(page).getByRole("region", { name: "Draw" })).toContainText("Home");
  await window_(page).getByRole("button", { name: "Done" }).click();
  await expect(window_(page)).toHaveCount(0);
  await page.keyboard.press("?");
  await expect(window_(page)).toBeVisible();
  await page.keyboard.press("?");
  await expect(window_(page)).toHaveCount(0);
});

test("the key map is remembered, and tooltips name its keys only", async ({ page }) => {
  await open(page);
  const noise = page.getByRole("button", { name: "Noise" });
  const edit = page.getByRole("button", { name: "Edit Script" });
  await expect(noise).toHaveAttribute("title", /\(T\)$/);
  await expect(edit).toHaveAttribute("title", /\(m\)$/);
  await page.getByLabel("Keymap mode").selectOption("modern");
  await expect(noise).not.toHaveAttribute("title", /\(T\)/);
  await expect(edit).toHaveAttribute("title", /\(M\)$/);

  await open(page);
  await expect(page.getByLabel("Keymap mode")).toHaveValue("modern");
  // It works from the start: 2 is PixMap in Modern, 2D Toggle in Classic.
  await hover(page, 0.5, 0.5);
  await page.keyboard.press("2");
  await expect(page.getByTestId("spex-nmrdraw")).toHaveAttribute("data-draw-mode", "pixmap");
});

test("every control of toolbar, processing panel, phasing row and status bar has a tooltip", async ({ page }) => {
  await open(page, "2d_hypercomplex.fid");
  await expect(page.getByTestId("spex-proc-axis-x")).toBeVisible();
  await hover(page, 0.5, 0.5);
  await page.keyboard.press("$");
  await expect(page.getByRole("button", { name: "Hide phasing row" })).toBeVisible();
  const bare = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="spex-nmrdraw"]')!;
    const outside = '[role="menubar"], [data-testid="spex-viewer"], [role="tablist"]';
    return Array.from(root.querySelectorAll<HTMLElement>("button, select, input"))
      .filter((el) => !el.closest(outside) && el.offsetParent !== null)
      .filter((el) => !el.closest("[title]:not([title=''])"))
      .map((el) => el.getAttribute("aria-label") ?? el.textContent);
  });
  expect(bare).toEqual([]);
});

test("a long path keeps its folder and file name", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  // The bar shows any path the same way: give it one too long for the room it has.
  const status = page.getByTestId("spex-status-bar").getByRole("status");
  const [head, tail] = [status.locator("span").first(), status.locator("span").last()];
  const long = "data/2026/protein-with-a-long-name/relaxation-series-at-800-MHz/second-attempt-with-more-scans/processed";
  await head.evaluate((el, text) => (el.textContent = text), long);
  await tail.evaluate((el) => (el.textContent = `/hsqc/test.ft2: HN 1024 × N15 512`));
  const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth;
  expect(await head.evaluate(cut)).toBe(true);
  expect(await tail.evaluate(cut)).toBe(false);

  // How a job ended can be read beside a message.
  const job = page.getByTestId("spex-job-status");
  await job.evaluate((el) => (el.textContent = "nmrproc.com: finished"));
  await page.getByRole("button", { name: "Noise" }).click();
  await expect(page.getByTestId("spex-message")).toHaveText(/^Estimate Noise/);
  expect(await page.getByTestId("spex-message").evaluate(cut)).toBe(false);
  expect(await page.getByTestId("spex-mouse-mode").evaluate(cut)).toBe(false);
  expect(await job.evaluate(cut)).toBe(false);
});
