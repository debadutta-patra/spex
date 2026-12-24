// P1-26: nmrDraw's mouse modes, the wheel, Estimate Noise and the display
// windows, in the Classic keymap.
//
// - Each mode's key puts nmrDraw's title-bar text on the status line; `e` exits.
// - The wheel over the cube steps Z (a 3D series opens at its middle plane);
//   over an axis strip it multiplies or divides First by Factor (1.30); Ctrl
//   zooms. No step re-renders React.
// - `T` sets First = 6 × the reported noise and nothing else.
// - A slice mode's left click on the border below the plot sets the pivot.
// - 2D Settings, 1D Settings, 2D Colors and 2D Limits open with nmrDraw's defaults.
import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = {
  spexNmrDraw: { store: SpexStore; pixels(): string; view(): { x0: number; x1: number; y0: number; y1: number }; traces(): string[] };
  __SPEX_DEV__: { commits: number };
};

async function openWorkspace(page: Page, file?: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(file ? `/?file=${encodeURIComponent(file)}` : "/");
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-state", "ready");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw && !!(window as unknown as Partial<W>).__SPEX_DEV__);
  return problems;
}

const state = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as W).spexNmrDraw.store.getState();
    return { plane: s.plane, levels: s.contour.levels!, view: s.view, phase: s.nmrdraw.phase };
  });
const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Moves the pointer to fractions of the plot; outside [0, 1] lands on the border (axis strips). */
async function hoverPlot(page: Page, fx: number, fy: number) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
}

/** Pixels from the plot's bottom edge into the bottom axis strip (ticks and labels). */
async function bottomStrip(page: Page, fx: number) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height + 18);
}

async function leftStrip(page: Page, fy: number) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x - 30, box.y + box.height * fy);
}

test("each mouse mode shows nmrDraw's title text; e exits", async ({ page }) => {
  const problems = await openWorkspace(page);
  const mode = page.getByTestId("spex-mouse-mode");
  await hoverPlot(page, 0.5, 0.5);
  await expect(mode).toHaveAttribute("title", /^Mouse Wheel Enabled\./);
  const texts: [string, string][] = [
    ["h", "Horizontal 1D. Inside: [Select] [Pan] [Zoom] Outside: [Phase Pivot] [Scale] [Offset] Use 'e' to exit."],
    ["v", "Vertical 1D. Inside: [Select] [Pan] [Zoom] Outside: [Phase Pivot] [Scale] [Offset] Use 'e' to exit."],
    ["b", "Horizontal and Vertical 1D. Inside: [Select] [Pan] [Zoom] Outside: [Phase Pivot] [Scale] [Offset] Use 'e' to exit."],
    ["l", "Location and Intensity. [Select] [Select] [Save as Info] Use 'e' to exit."],
    [
      ".",
      "1D Zoom. Inside: [Corner/Edge] [Center] [Click to Zoom] Outside: [Exit] [Click for Statistics] [Click for Full 1D] Use 'e' to exit.",
    ],
    [
      "z",
      "2D Zoom. Inside: [Corner/Edge] [Center] [Click to Zoom] Outside: [Exit] [Click for Statistics] [Click for Full 2D] Use 'e' to exit.",
    ],
    [
      "%",
      "Peak Editing. Inside: [Insert Peak] [Modify Peak] [Delete Peak] Outside: [Exit] [2D Zoom] [Change Edit Mode] Use 'e' to exit.",
    ],
  ];
  for (const [key, text] of texts) {
    await page.keyboard.press(key);
    await expect(mode, key).toHaveAttribute("title", text);
  }
  await page.keyboard.press("e");
  await expect(mode).toHaveAttribute("title", /^Mouse Wheel Enabled\./);

  // 1D Location needs a 1D shown, as in nmrDraw.
  await page.keyboard.press("@");
  await expect(mode).toHaveAttribute("title", /^Mouse Wheel Enabled\./);
  await expect(page.getByTestId("spex-message")).toHaveText(/1D Location: show a 1D slice first/);
  await page.keyboard.press("h");
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.traces())).toContain("slice-x");
  await page.keyboard.press("@");
  await expect(mode).toHaveAttribute("title",
    "1D Location and Intensity. Inside: [Move Point 1] [Move Both] [Move Point 2] Outside: [Select Plane 1] [None] [Select Plane 2] Use 'e' to exit.",
  );
  await hoverPlot(page, 0.3, 0.5);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("spex-message")).toHaveText(/^1: .* ppm .* 2: .* ppm .*Δ .* ppm \(.* Hz\)$/);

  // 2D Location: the right button saves the position and intensity to the Information window.
  await page.keyboard.press("l");
  await hoverPlot(page, 0.4, 0.4);
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  await expect(page.getByTestId("spex-info-text")).toHaveText(/^X \d+ \(.*\) Y \d+ \(.*\) Intensity /);
  expect(problems).toEqual([]);
});

test("the wheel steps Z over the cube and changes First by Factor over an axis, with no React commit", async ({ page }) => {
  const problems = await openWorkspace(page, "cube3d/test%03d.ft3");
  const canvas = page.getByTestId("spex-plane-canvas");
  const s0 = await state(page);
  const nz = await page.evaluate(() => {
    const s = (window as unknown as W).spexNmrDraw.store.getState();
    return s.spectra[s.activeId!]!.axes[2]!.size;
  });
  // A 3D series opens at its middle plane (nmrDraw: 4 of 8).
  const middle = Math.floor((nz - 1) / 2);
  expect(s0.plane.z).toBe(middle);
  await expect(canvas).toHaveAttribute("data-plane", `${middle},0`);
  await expect(page.getByTestId("spex-z-plane")).toHaveValue(String(middle + 1));
  const commits0 = await commits(page);

  // Over the plot: wheel up is the next plane, down the previous one.
  await hoverPlot(page, 0.5, 0.5);
  await page.mouse.wheel(0, -100);
  await expect(canvas).toHaveAttribute("data-plane", `${middle + 1},0`);
  await expect(page.getByTestId("spex-z-plane")).toHaveValue(String(middle + 2));
  await page.mouse.wheel(0, 100);
  await page.mouse.wheel(0, 100);
  await expect(canvas).toHaveAttribute("data-plane", `${middle - 1},0`);
  // The levels and the view did not move.
  const s1 = await state(page);
  expect(s1.levels).toEqual(s0.levels);

  // Over an axis strip: up multiplies First by Factor (1.30), down divides; nothing else changes.
  const first = page.getByLabel("First contour");
  expect(s1.levels.mult).toBeCloseTo(1.3, 6);
  for (const [strip, at] of [
    [bottomStrip, 0.5],
    [leftStrip, 0.5],
  ] as const) {
    await strip(page, at);
    const before = (await state(page)).levels;
    // One notch, one step: ×1.3, ×1.3, then ÷1.3.
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await state(page)).levels.fhi / before.fhi).toBeCloseTo(1.3, 6);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await state(page)).levels.fhi / before.fhi).toBeCloseTo(1.3 ** 2, 6);
    await page.mouse.wheel(0, 100);
    await expect.poll(async () => (await state(page)).levels.fhi / before.fhi).toBeCloseTo(1.3, 6);
    const after = (await state(page)).levels;
    expect({ ...after, fhi: 0 }).toEqual({ ...before, fhi: 0 });
    // The First field follows (written to the DOM, not rendered).
    expect(Number(await first.inputValue()) / after.fhi).toBeCloseTo(1, 4);
  }
  expect((await state(page)).plane.z).toBe(middle - 1);
  await settle(page);
  expect(await commits(page)).toBe(commits0);

  // Ctrl+wheel zooms (Classic); the plane stays.
  const viewBefore = await page.evaluate(() => (window as unknown as W).spexNmrDraw.view());
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -240);
  await page.keyboard.up("Control");
  await settle(page);
  const viewAfter = await page.evaluate(() => (window as unknown as W).spexNmrDraw.view());
  expect(viewAfter.x1 - viewAfter.x0).toBeLessThan(viewBefore.x1 - viewBefore.x0);
  expect((await state(page)).plane.z).toBe(middle - 1);

  // Modern keeps the wheel zoom over the plot.
  await page.getByLabel("Keymap mode").selectOption("modern");
  await hoverPlot(page, 0.5, 0.5);
  await page.mouse.wheel(0, -240);
  await settle(page);
  const modern = await page.evaluate(() => (window as unknown as W).spexNmrDraw.view());
  expect(modern.x1 - modern.x0).toBeLessThan(viewAfter.x1 - viewAfter.x0);
  expect((await state(page)).plane.z).toBe(middle - 1);
  expect(problems).toEqual([]);
});

test("Estimate Noise sets only First, to 6 × the reported noise", async ({ page }) => {
  const problems = await openWorkspace(page);
  await hoverPlot(page, 0.5, 0.5);
  // Change Plus, Minus and Factor first: T must keep them.
  for (const [label, value] of [
    ["Positive levels", "7"],
    ["Negative levels", "3"],
    ["Contour factor", "1.5"],
  ] as const) {
    await page.getByLabel(label).fill(value);
    await page.getByLabel(label).press("Enter");
  }
  const before = (await state(page)).levels;
  expect(before).toMatchObject({ plev: 7, nlev: 3, mult: 1.5 });
  // Keys go to the plot, not the field typed in last.
  await page.getByLabel("Spectrum view").focus();
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("T");
  const message = page.getByTestId("spex-message");
  await expect(message).toHaveText(/^Estimate Noise: noise \S+, First \S+$/);
  const noise = Number(/noise (\S+),/.exec((await message.textContent())!)![1]);
  expect(noise).toBeGreaterThan(0);
  const after = (await state(page)).levels;
  expect(after.fhi / (6 * noise)).toBeCloseTo(1, 3);
  expect(after).toMatchObject({ plev: 7, nlev: 3, mult: 1.5 });
  expect(problems).toEqual([]);
});

test("a slice mode's left click on the border below the plot sets the phasing pivot", async ({ page }) => {
  const problems = await openWorkspace(page);
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("h");
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.traces())).toContain("slice-x");
  await page.keyboard.press("$");
  await expect(page.getByTestId("spex-ps-text")).toHaveText("PS -p0 0.0 -p1 0.0");
  const pivot = page.getByLabel("Pivot", { exact: true });
  const nx = Number(await pivot.getAttribute("max")) + 1;

  // Left button on the border below the plot, a quarter of the way across.
  await bottomStrip(page, 0.25);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => Number(await pivot.inputValue())).toBeGreaterThan(0);
  expect(Math.abs(Number(await pivot.inputValue()) - 0.25 * nx)).toBeLessThanOrEqual(2);
  await expect.poll(async () => (await state(page)).phase.pivotPpm).not.toBeNull();

  // With no mode the border does nothing.
  await page.keyboard.press("e");
  const set = (await state(page)).phase.pivotPpm;
  await bottomStrip(page, 0.75);
  await page.mouse.down();
  await page.mouse.up();
  await settle(page);
  expect((await state(page)).phase.pivotPpm).toBe(set);
  expect(problems).toEqual([]);
});

test("2D Settings, 1D Settings, 2D Colors and 2D Limits open with nmrDraw's defaults", async ({ page }) => {
  const problems = await openWorkspace(page);
  await hoverPlot(page, 0.5, 0.5);

  await page.keyboard.press("t");
  const s2 = page.getByTestId("spex-settings-2d");
  await expect(s2).toBeVisible();
  for (const [label, on] of [
    ["Auto Read", true],
    ["Auto Clear", true],
    ["Auto Draw", true],
    ["Grid Lines", false],
    ["Transpose", false],
    ["Auto Scale", false],
  ] as const) {
    const box = s2.getByLabel(label, { exact: true });
    if (on) {
      await expect(box, label).toBeChecked();
    } else {
      await expect(box, label).not.toBeChecked();
    }
  }
  await expect(s2.getByLabel("Auto Clear")).toBeDisabled();
  await expect(s2.getByLabel("Transpose")).toBeDisabled();
  await expect(s2.getByLabel("Freeze Zoom")).toHaveValue("sometimes");
  await expect(s2.getByLabel("Freeze Levels")).toHaveValue("sometimes");
  await expect(s2.getByLabel("X-Axis Units")).toHaveValue("ppm");
  await s2.getByLabel("Grid Lines").check();
  expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().display.settings2D.gridLines)).toBe(true);
  await s2.getByRole("button", { name: "Done" }).click();
  await expect(s2).toHaveCount(0);

  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("s");
  const s1 = page.getByTestId("spex-settings-1d");
  await expect(s1.getByRole("checkbox", { name: "Vertical 1D Plots", exact: true })).toBeChecked();
  await expect(s1.getByRole("checkbox", { name: "Cursor Bars", exact: true })).toBeChecked();
  await expect(s1.getByRole("checkbox", { name: "Zero Line", exact: true })).toBeChecked();
  await expect(s1.getByRole("checkbox", { name: "Phase Pivot Bar", exact: true })).not.toBeChecked();
  await expect(s1.getByRole("checkbox", { name: "Relative Scaling", exact: true })).not.toBeChecked();
  await expect(s1.getByRole("checkbox", { name: "1D Compression", exact: true })).not.toBeChecked();
  const colours: [string, string][] = [
    ["Cursor Bar", "magenta"],
    ["Active 1D", "yellow"],
    ["Zero Line", "orange"],
    ["X-Axis 1D", "green"],
    ["Grid Line", "dimGrey"],
    ["Y-Axis 1D", "green"],
    ["Axis Label", "yellow"],
    ["Z-Axis 1D", "violet"],
    ["Erase", "black"],
    ["A-Axis 1D", "magenta"],
    ["Peak Label 1D", "white"],
    ["Peak Label 2D", "white"],
  ];
  for (const [label, value] of colours) {
    await expect(s1.getByRole("combobox", { name: label, exact: true }), label).toHaveValue(value);
  }
  await s1.getByRole("button", { name: "Done" }).click();

  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("k");
  const k = page.getByTestId("spex-colours");
  // nmrDraw's own colours are a choice, not the default.
  await k.getByLabel("Contour colours").selectOption("nmrdraw");
  const hsv: [string, [number, number, number]][] = [
    ["Positive Origin", [50, 100, 80]],
    ["Positive Endpoint", [69, 100, 100]],
    ["Negative Origin", [0, 100, 80]],
    ["Negative Endpoint", [20, 100, 100]],
  ];
  for (const [group, values] of hsv) {
    for (const [i, c] of (["H", "S", "V"] as const).entries()) {
      await expect(k.getByLabel(`${group} ${c}`), `${group} ${c}`).toHaveValue(String(values[i]));
    }
  }
  // A slider change commits the ramp to the store on release.
  await k.getByLabel("Positive Origin H").fill("30");
  await expect
    .poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().contour.positiveRamp.hueStart))
    .toBeCloseTo(0.3, 6);
  await k.getByRole("button", { name: "Done" }).click();

  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("L");
  const lim = page.getByTestId("spex-limits-2d");
  const meta = await page.evaluate(() => {
    const s = (window as unknown as W).spexNmrDraw.store.getState();
    return s.spectra[s.activeId!]!.axes.map((a) => a.size);
  });
  await expect(lim).toHaveAttribute("aria-label", `Display Limits H(1->${meta[0]}) V(1->${meta[1]})`);
  await lim.getByLabel("Limit units").selectOption("pts");
  await lim.getByLabel("Horiz First").fill("10");
  await lim.getByLabel("Horiz Last").fill("40");
  await lim.getByRole("button", { name: "Draw" }).click();
  await expect.poll(async () => (await state(page)).view?.x1).toBeCloseTo(39, 3);
  expect((await state(page)).view?.x0).toBeCloseTo(9, 3);
  await lim.getByRole("button", { name: "Reset" }).click();
  await expect(lim.getByLabel("Horiz First")).toHaveValue("1");
  await lim.getByRole("button", { name: "Done" }).click();
  expect(problems).toEqual([]);
});
