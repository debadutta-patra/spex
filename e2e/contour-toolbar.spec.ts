// The workspace tabs in a row of their own, and the contour toolbar that the
// Spectrum, Overlay and Strips workspaces share (docs/specs/INTERFACE_WORK.md §3).
import { unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

interface Levels {
  fhi: number;
  mult: number;
  plev: number;
  nlev: number;
}
interface W {
  spexNmrDraw?: { store: SpexStore; pixels(): string; view(): object; contour(): { levels: Levels } };
  spexOverlay?: { addLayer(path: string): Promise<void>; zoomBy(factor: number): void; view(): object };
  spexStrips?: { load(spectrumPath: string, tabPath: string): Promise<void>; scrollToEnd(): Promise<void> };
  __SPEX_DEV__?: { commits: number };
}

const first = (page: Page) => page.getByLabel("First contour");
const firstValue = async (page: Page) => Number(await first(page).inputValue());
const button = (page: Page, name: string) => page.getByTestId("spex-command-row").getByRole("button", { name, exact: true });
const show = (page: Page, workspace: string) => page.locator(`[data-workspace="${workspace}"]`).click();
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
const pixels = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw!.pixels());
/** The levels the plot draws. */
const drawn = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw!.contour().levels);

async function openSpectrum(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => msg.type() === "error" && problems.push(`console: ${msg.text()}`));
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto("/?file=2d_real.ft2");
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as W).spexNmrDraw && !!(window as unknown as W).__SPEX_DEV__);
  await settle(page);
  return problems;
}

test("the tabs stay in place in every workspace, with the open file at their right end", async ({ page }) => {
  const problems = await openSpectrum(page);
  const nav = page.getByTestId("spex-workspace-nav");
  const place = await nav.boundingBox();
  await expect(page.getByTestId("spex-menubar").locator("nav")).toHaveCount(0);
  const title = page.getByTestId("spex-tab-row").getByTestId("spex-title");
  await expect(title).toHaveText("2D, Plane: ./2d_real.ft2 (128)(64)");
  await expect(title.locator("span").first()).toHaveAttribute("title", /2d_real\.ft2$/);
  for (const workspace of ["overlay", "strips", "plotTab", "seriesFit", "coupling", "imageStack"]) {
    await show(page, workspace);
    await expect(nav.locator(`[data-workspace="${workspace}"]`)).toHaveAttribute("aria-pressed", "true");
    expect(await nav.boundingBox()).toEqual(place);
  }
  expect(problems).toEqual([]);
});

test("the wheel over First changes it by Factor, finer with Shift, without a React commit", async ({ page }) => {
  const problems = await openSpectrum(page);
  const start = await firstValue(page);
  const { mult } = await drawn(page);
  await first(page).hover();
  await settle(page);
  const commits = await page.evaluate(() => (window as unknown as W).__SPEX_DEV__!.commits);
  const kept = () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.store.getState().contour.levels!.fhi);

  await page.mouse.wheel(0, -120);
  // Drawn at once; kept when the wheel rests.
  await expect.poll(async () => (await drawn(page)).fhi / start).toBeCloseTo(mult, 3);
  expect((await firstValue(page)) / start).toBeCloseTo(mult, 3);
  await expect.poll(async () => (await kept()) / start).toBeCloseTo(mult, 3);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await kept()) / start).toBeCloseTo(1, 3);

  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Shift");
  await expect.poll(async () => (await kept()) / start).toBeCloseTo(mult ** 0.1, 3);
  expect(await page.evaluate(() => (window as unknown as W).__SPEX_DEV__!.commits)).toBe(commits);

  // A button pressed while the wheel still holds a step back counts from that step.
  const before = await kept();
  await page.mouse.wheel(0, -120);
  await button(page, "(+)").click();
  await expect.poll(async () => (await kept()) / before).toBeCloseTo(mult ** 2, 3);
  expect(problems).toEqual([]);
});

test("Pos and Neg hide one sign and keep Plus and Minus; the keys stay with the plot", async ({ page }) => {
  const problems = await openSpectrum(page);
  const both = await pixels(page);
  const levels = await drawn(page);
  const pos = button(page, "Positive contours");
  const neg = button(page, "Negative contours");
  await expect(pos).toHaveAttribute("aria-pressed", "true");

  await neg.click();
  await expect(neg).toHaveAttribute("aria-pressed", "false");
  await settle(page);
  expect(await drawn(page)).toEqual({ ...levels, nlev: 0 });
  expect(await pixels(page)).not.toBe(both);
  await expect(page.getByLabel("Negative levels")).toHaveValue(String(levels.nlev));

  // The click left the keyboard with the plot. A step does not bring the sign back.
  await page.keyboard.press("+");
  await expect.poll(async () => (await drawn(page)).fhi / levels.fhi).toBeCloseTo(levels.mult, 3);
  expect((await drawn(page)).nlev).toBe(0);
  await page.keyboard.press("-");

  await pos.click();
  await settle(page);
  expect(await drawn(page)).toMatchObject({ plev: 0, nlev: 0 });
  await pos.click();
  await neg.click();
  await settle(page);
  expect(await pixels(page)).toBe(both);

  // A value that cannot be used: the kept one is shown and drawn again.
  const text = await first(page).inputValue();
  await first(page).fill("50");
  expect((await drawn(page)).fhi).toBe(50);
  await first(page).fill("-1");
  await first(page).press("Tab");
  await expect(first(page)).toHaveValue(text);
  expect((await drawn(page)).fhi).toBeCloseTo(levels.fhi, 3);
  expect(problems).toEqual([]);
});

test("Contours changes how many there are between First and the highest level", async ({ page }) => {
  const problems = await openSpectrum(page);
  const count = page.getByLabel("Number of contours");
  const start = await drawn(page);
  const highest = (l: Levels) => l.fhi * l.mult ** (Math.max(l.plev, l.nlev) - 1);
  const most = Math.max(start.plev, start.nlev);
  await expect(count).toHaveValue(String(most));
  const before = await pixels(page);

  await count.fill(String(2 * most));
  // Drawn while typing.
  expect(Math.max((await drawn(page)).plev, (await drawn(page)).nlev)).toBe(2 * most);
  await count.press("Enter");
  await settle(page);
  const more = await drawn(page);
  expect(more.fhi).toBe(start.fhi);
  expect(more.mult).toBeLessThan(start.mult);
  expect(highest(more) / highest(start)).toBeCloseTo(1, 6);
  await expect(page.getByLabel("Positive levels")).toHaveValue(String(more.plev));
  await expect(page.getByLabel("Contour factor")).toHaveValue(String(Number(more.mult.toPrecision(4))));
  expect(await pixels(page)).not.toBe(before);

  // Few contours and back again: nothing is lost on the way.
  for (const n of [2, 3, most]) {
    await count.fill(String(n));
    await count.press("Enter");
  }
  await settle(page);
  expect(await drawn(page)).toEqual(start);
  expect(await pixels(page)).toBe(before);

  // One contour has no range: the kept number comes back.
  await count.fill("1");
  await count.press("Tab");
  await expect(count).toHaveValue(String(most));
  expect(await drawn(page)).toEqual(start);
  expect(problems).toEqual([]);
});

test("Full and Projections do what their Draw menu items do", async ({ page }) => {
  const problems = await openSpectrum(page);
  const view = () => page.evaluate(() => (window as unknown as W).spexNmrDraw!.view());
  const whole = await view();
  await page.evaluate(() => (window as unknown as W).spexNmrDraw!.store.getState().actions.commitView({ x0: 20, x1: 60, y0: 10, y1: 40 }));
  await settle(page);
  expect(await view()).not.toEqual(whole);
  await button(page, "Full").click();
  await settle(page);
  expect(await view()).toEqual(whole);

  const plain = await pixels(page);
  const projections = button(page, "Edge projections");
  await expect(projections).toHaveAttribute("aria-pressed", "false");
  await projections.click();
  await expect(projections).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pixels(page)).not.toBe(plain);
  await page.getByRole("menuitem", { name: "Draw" }).click();
  const item = page.getByRole("menuitemcheckbox", { name: /Edge projections/ });
  await expect(item).toHaveAttribute("aria-checked", "true");
  await item.click();
  await expect(projections).toHaveAttribute("aria-pressed", "false");
  expect(problems).toEqual([]);
});

test("Overlay: the toolbar works on the chosen layer", async ({ page }) => {
  await page.goto("/?workspace=overlay");
  await page.waitForFunction(() => !!(window as unknown as W).spexOverlay);
  await page.evaluate(async () => {
    await (window as unknown as W).spexOverlay!.addLayer("2d_real.ft2");
    await (window as unknown as W).spexOverlay!.addLayer("2d_overlay_shift.ft2");
  });
  const canvas = page.getByTestId("spex-overlay-canvas");
  await expect(canvas).toHaveAttribute("data-layers", "2");
  const layer = page.getByLabel("Contour layer");
  const session = async () => {
    await page.getByRole("button", { name: "Session…" }).click();
    const text = await page.getByLabel("Session JSON text").inputValue();
    await page.getByRole("button", { name: "Close" }).click();
    return JSON.parse(text) as { layers: { levels: Levels; signs: object; thresholdMultiplier: number }[] };
  };
  const [base, shifted] = (await session()).layers;
  expect(await firstValue(page)).toBeCloseTo(base!.levels.fhi, 3);

  // Choosing a card chooses the layer in the menu.
  await page.locator("[data-overlay-layer]").nth(1).click({ position: { x: 150, y: 60 } });
  await expect(layer.locator("option:checked")).toHaveText("2d_overlay_shift.ft2");
  // First is the height that is drawn: the layer's own times its multiplier.
  await page.getByLabel("Multiplier 2d_overlay_shift.ft2").fill("2");
  await expect.poll(() => firstValue(page)).toBeCloseTo(2 * shifted!.levels.fhi, 3);

  const before = await canvas.screenshot();
  await button(page, "Negative contours").click();
  await expect.poll(async () => before.equals(await canvas.screenshot())).toBe(false);
  await first(page).fill("9");
  await first(page).press("Enter");
  // What the wheel holds back goes to its own layer, although another is chosen at once.
  await first(page).hover();
  await page.mouse.wheel(0, -120);
  await layer.selectOption({ label: "2d_real.ft2" });
  await expect(button(page, "Negative contours")).toHaveAttribute("aria-pressed", "true");
  expect(await firstValue(page)).toBeCloseTo(base!.levels.fhi, 3);

  const after = (await session()).layers;
  expect(after[0]).toEqual(base);
  expect(after[1]).toMatchObject({ thresholdMultiplier: 2, signs: { positive: true, negative: false } });
  expect(after[1]!.levels.fhi).toBeCloseTo(4.5 * shifted!.levels.mult, 6);

  // Noise sets First of the chosen layer; Full shows the whole plot again.
  await button(page, "Noise").click();
  await expect.poll(() => firstValue(page)).not.toBeCloseTo(base!.levels.fhi, 3);
  const view = () => page.evaluate(() => (window as unknown as W).spexOverlay!.view());
  const whole = await view();
  await page.evaluate(() => (window as unknown as W).spexOverlay!.zoomBy(2));
  expect(await view()).not.toEqual(whole);
  await button(page, "Full").click();
  expect(await view()).toEqual(whole);
});

test("Strips: the levels are the user's and stay while strips scroll in", async ({ page }) => {
  const tab = `_e2e_contour_strips_${Date.now()}.tab`;
  const file = path.join(process.cwd(), "fixtures/golden", tab);
  const rows = Array.from({ length: 40 }, (_, i) => `${i + 1} ${10 + i} ${4 + (i % 24)} ${1 + (i % 8)} ${(10.5 - i * 0.08).toFixed(3)} ${(128 - (i % 24) * 0.7).toFixed(3)} ${(58 - (i % 8) * 1.2).toFixed(3)} 1.0e+02 R${i + 1}`);
  writeFileSync(
    file,
    ["VARS   INDEX X_AXIS Y_AXIS Z_AXIS X_PPM Y_PPM Z_PPM HEIGHT ASS", "FORMAT %5d %8.3f %8.3f %8.3f %8.3f %8.3f %8.3f %+e %s", "", ...rows, ""].join("\n"),
  );
  try {
    await page.goto("/?workspace=strips");
    await page.waitForFunction(() => !!(window as unknown as W).spexStrips);
    await expect(first(page)).toBeDisabled();
    await page.evaluate((t) => (window as unknown as W).spexStrips!.load("cube3d/test%03d.ft3", t), tab);
    const canvas = page.getByTestId("spex-strip-canvas");
    await expect(canvas).toHaveAttribute("data-strips", "40");
    await expect(first(page)).toBeEnabled();
    const start = await firstValue(page);
    expect(start).toBeGreaterThan(0);

    await page.evaluate(() => (window as unknown as W).spexStrips!.scrollToEnd());
    expect(await firstValue(page)).toBe(start);
    const before = await canvas.screenshot();
    await button(page, "(+)").click();
    await button(page, "(+)").click();
    const factor = Number(await page.getByLabel("Contour factor").inputValue());
    await expect.poll(async () => (await firstValue(page)) / start).toBeCloseTo(factor ** 2, 3);
    await expect.poll(async () => before.equals(await canvas.screenshot())).toBe(false);
    await button(page, "(-)").click();
    await button(page, "(-)").click();
    await expect.poll(async () => before.equals(await canvas.screenshot())).toBe(true);

    await button(page, "Positive contours").click();
    await button(page, "Negative contours").click();
    await expect.poll(async () => before.equals(await canvas.screenshot())).toBe(false);
    await button(page, "Noise").click();
    await expect.poll(() => firstValue(page)).not.toBe(start);
  } finally {
    unlinkSync(file);
  }
});
