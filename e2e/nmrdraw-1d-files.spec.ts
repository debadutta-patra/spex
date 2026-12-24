// 1D files in the Spectrum view: a spectrum (fixtures/golden/1d_real.ft1) and
// a FID open as nmrDraw shows them, one trace over the whole plot with its X
// axis only, and can be zoomed, scaled and phased without React commits.
// Commands that need a plane are greyed out with a reason; Print/Export writes
// the plot as it is shown.
//
// There is no 1D FID among the fixtures: one row of 2d_hypercomplex.fid is
// written into a scratch folder of the server's data root, removed afterwards.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type View = { x0: number; x1: number; y0: number; y1: number };
type W = {
  spexNmrDraw: {
    store: SpexStore;
    pixels(): string;
    view(): View;
    mouseMode(): string;
    traces(): string[];
    traceData(id: string): number[] | null;
    traceRange(id: string): [number, number] | null;
    clientOfPoint(x: number, y: number): { x: number; y: number };
    slices(): { active: { source: string | null } | null; appended: unknown[] };
  };
  __SPEX_DEV__: { commits: number };
};

const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-1d-files";
const FID = `${SCRATCH}/row.fid`;
const SPECTRUM = "1d_real.ft1";
/** 1d_real.ft1: its largest value and where it is (0-based point, ppm). */
const PEAK = { value: 99.816, point: 128 };

test.beforeAll(() => mkdirSync(path.join(golden, SCRATCH), { recursive: true }));
test.afterAll(() => rmSync(path.join(golden, SCRATCH), { recursive: true, force: true }));

async function writeFid(request: APIRequestContext) {
  const res = await request.post("/api/v1/processing/extract", {
    data: { input: "2d_hypercomplex.fid", output: FID, axes: [0], coords: [0, 0, 0, 0] },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

async function openWorkspace(page: Page, file: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    // The processing panel looks for nmrproc.com beside an opened FID; a missing one is a 404 it expects.
    const missingScript = msg.text().includes("404") && /\/com\?path=[^&]*nmrproc\.com/.test(msg.location().url);
    if (msg.type() === "error" && !missingScript) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(`/?file=${encodeURIComponent(file)}`);
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas, (await page.getByRole("status").textContent()) ?? "").toHaveAttribute("data-state", "ready");
  await expect(canvas).toHaveAttribute("data-gl-errors", "0");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw && !!(window as unknown as Partial<W>).__SPEX_DEV__);
  return problems;
}

async function openFile(page: Page, file: string) {
  const loads = Number(await page.getByTestId("spex-plane-canvas").getAttribute("data-loads"));
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Open…/ }).click();
  await page.getByLabel("Spectrum path").fill(file);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-loads", String(loads + 1));
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
}

const view = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.view());
const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);
const traces = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.traces());
const traceData = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.traceData("slice-x")!);
const range = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.traceRange("slice-x")!);
const units = (page: Page) => page.getByTestId("spex-viewer").getAttribute("data-units");
/** Fraction of the plot's height (from the bottom) at which `v` is drawn. */
const heightOf = (v: number, [lo, hi]: [number, number]) => (v - lo) / (hi - lo);

/** Page position of a fraction of the plot, from its top left corner. */
async function at(page: Page, fx: number, fy: number): Promise<[number, number]> {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  return [box.x + box.width * fx, box.y + box.height * fy];
}

async function drag(page: Page, from: [number, number], to: [number, number], button: "left" | "middle" | "right") {
  await page.mouse.move(...from);
  await page.mouse.down({ button });
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up({ button });
}

/**
 * Where the yellow trace is drawn: the highest yellow pixel of the GL canvas
 * and its column, as fractions of the plot (y from the bottom).
 */
function highestYellow(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const raw = atob((window as unknown as W).spexNmrDraw.pixels());
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="spex-plane-canvas"]')!;
    const { width, height } = canvas;
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x);
        if (raw.charCodeAt(i) > 150 && raw.charCodeAt(i + 1) > 150 && raw.charCodeAt(i + 2) < 100) {
          return { x: (x + 0.5) / width, y: (y + 0.5) / height };
        }
      }
    }
    return { x: -1, y: -1 };
  });
}

/** Whether the HUD draws anything left of the plot (Y axis) and below it (X axis). */
function axesDrawn(page: Page): Promise<{ left: boolean; bottom: boolean }> {
  return page.evaluate(async () => {
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="spex-hud-canvas"]')!;
    const ctx = canvas.getContext("2d")!;
    const ink = (x: number, y: number, w: number, h: number) => ctx.getImageData(x, y, w, h).data.some((v, i) => i % 4 === 3 && v > 0);
    return { left: ink(0, 0, 60, canvas.height - 46), bottom: ink(64, canvas.height - 40, canvas.width - 80, 40) };
  });
}

test("a 1D spectrum opens as one trace over the plot, with its X axis and nmrDraw's title", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  await expect(page.getByText("1D File: ./1d_real.ft1 (512x1)")).toBeVisible();
  await expect(page.getByTestId("spex-mouse-mode")).toHaveAttribute("title", /^Horizontal 1D\. /);
  expect((await traces(page)).sort()).toEqual(["slice-x", "zero-x"]);

  const data = await traceData(page);
  expect(data).toHaveLength(512);
  expect(data[PEAK.point]).toBeCloseTo(PEAK.value, 2);
  // nmrDraw: the zero line at 15 % of the height, the largest value 65 % above it.
  const r = await range(page);
  expect(heightOf(0, r)).toBeCloseTo(0.15, 6);
  expect(heightOf(PEAK.value, r)).toBeCloseTo(0.8, 4);
  const top = await highestYellow(page);
  expect(top.x).toBeCloseTo((PEAK.point + 0.5) / 512, 2);
  expect(top.y).toBeCloseTo(0.8, 1);
  expect(await axesDrawn(page)).toEqual({ left: false, bottom: true });

  // The readout: position and intensity, in the unit chosen.
  const readout = page.getByTestId("spex-cursor-readout");
  const p = await page.evaluate((x) => (window as unknown as W).spexNmrDraw.clientOfPoint(x, 0), PEAK.point);
  await page.mouse.move(p.x, (await at(page, 0, 0.5))[1]);
  await expect(readout).toHaveText(/^\w+: 11\.9\d\d ppm \| Int: 9\.\d{4}e\+1$/);
  await expect(page.getByTestId("spex-x-point")).toHaveValue("129");
  await page.getByTestId("spex-x-unit").selectOption("pts");
  await page.mouse.move(p.x, (await at(page, 0, 0.6))[1]);
  await expect(readout).toHaveText(/^\w+: 129 pts \| Int: 9\.9816e\+1$/);

  // 2D Location prints position and intensity, without a Y.
  await page.keyboard.press("l");
  await page.mouse.click(p.x, (await at(page, 0, 0.5))[1]);
  await expect(page.getByTestId("spex-message")).toHaveText(/^X 129 \(129 pts\) Intensity 9\.9816e\+1$/);
  expect(problems).toEqual([]);
});

test("zoom, pan, scale and full view act on the trace without React commits", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  const fullView = await view(page);
  const fullRange = await range(page);
  await page.mouse.move(...(await at(page, 0.5, 0.5)));
  const before = await commits(page);

  // Horizontal 1D's right button: a box zooms along X and in intensity, as in nmrDraw.
  await drag(page, await at(page, 0.2, 0.1), await at(page, 0.4, 0.6), "right");
  const zoomed = await view(page);
  expect(zoomed.x0).toBeCloseTo(0.2 * 512 - 0.5, 0);
  expect(zoomed.x1).toBeCloseTo(0.4 * 512 - 0.5, 0);
  const r = await range(page);
  expect(heightOf(r[1], fullRange)).toBeCloseTo(0.9, 2);
  expect(heightOf(r[0], fullRange)).toBeCloseTo(0.4, 2);

  // Middle-drag inside pans both ways.
  await drag(page, await at(page, 0.5, 0.5), await at(page, 0.6, 0.6), "middle");
  const panned = await view(page);
  expect(panned.x0).toBeLessThan(zoomed.x0);
  expect((await range(page))[1]).toBeGreaterThan(r[1]);

  // A re-read keeps the view, Backspace undoes the zoom, f shows the whole trace.
  await page.keyboard.press("Backspace");
  expect(await view(page)).toEqual(fullView);

  // Ctrl+wheel zooms along X only.
  await page.mouse.move(...(await at(page, 0.25, 0.5)));
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -400);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await view(page)).x1).toBeLessThan(fullView.x1 - 50);
  expect(await range(page)).toEqual(fullRange);

  // Outside: the middle button scales about the zero line, the right one moves it.
  await drag(page, await at(page, 1.01, 0.6), await at(page, 1.01, 0.5), "middle");
  const scaled = await range(page);
  expect(scaled[1]).toBeLessThan(fullRange[1]);
  expect(heightOf(0, scaled)).toBeCloseTo(0.15, 6);
  await drag(page, await at(page, 1.01, 0.6), await at(page, 1.01, 0.4), "right");
  expect(heightOf(0, await range(page))).toBeCloseTo(0.35, 2);
  expect((await commits(page)) - before).toBe(0);

  await page.keyboard.press("f");
  expect(await view(page)).toEqual(fullView);
  expect(await range(page)).toEqual(fullRange);

  // 2D Limits: the horizontal ones only.
  await page.keyboard.press("L");
  await expect(page.getByLabel("Vert First")).toBeDisabled();
  await page.getByLabel("Limit units").selectOption("pts");
  await page.getByLabel("Horiz First").fill("101");
  await page.getByLabel("Horiz Last").fill("201");
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  expect(await view(page)).toEqual({ ...fullView, x0: 100, x1: 200 });

  // Read again: the same file keeps its view.
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.keyboard.press("r");
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-loads", "2");
  expect(await view(page)).toEqual({ ...fullView, x0: 100, x1: 200 });
  expect(problems).toEqual([]);
});

test("the phasing row phases the trace live, with a pivot set below the plot", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  await page.mouse.move(...(await at(page, 0.5, 0.5)));
  await page.keyboard.press("$");
  await expect(page.getByRole("region", { name: "Phasing row" })).toBeVisible();
  await expect(page.getByTestId("spex-ps-text")).toHaveText("PS -p0 0.0 -p1 0.0");
  await expect(page.getByRole("switch", { name: "Phasing" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("H-axis").locator('option[value="1"]')).toBeDisabled();
  const raw = await traceData(page);

  // Drag P0: the trace follows while the button is down, with no React commit.
  const slider = page.getByLabel("P0", { exact: true });
  const box = (await slider.boundingBox())!;
  const before = await commits(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2, { steps: 6 });
  const during = await traceData(page);
  expect(Math.max(...during.map((v, i) => Math.abs(v - raw[i]!)))).toBeGreaterThan(20);
  expect((await commits(page)) - before).toBe(0);
  await page.mouse.up();
  await expect(page.getByTestId("spex-ps-text")).not.toHaveText("PS -p0 0.0 -p1 0.0");

  // A left click below the plot sets the pivot; P1 then leaves that point alone.
  const field = page.getByLabel("P0 degrees");
  await field.fill("0");
  await field.press("Enter");
  const p = await page.evaluate((x) => (window as unknown as W).spexNmrDraw.clientOfPoint(x, 0), PEAK.point);
  await page.mouse.click(p.x, (await at(page, 0, 1))[1] + 12);
  await expect(page.getByTestId("spex-pivot-ppm")).toHaveText(/^11\.9\d\d ppm$/);
  await page.getByLabel("P1 degrees").fill("90");
  await page.getByLabel("P1 degrees").press("Enter");
  const phased = await traceData(page);
  expect(phased[PEAK.point]).toBeCloseTo(raw[PEAK.point]!, 0);
  expect(Math.max(...phased.map((v, i) => Math.abs(v - raw[i]!)))).toBeGreaterThan(5);

  // Off shows the file's values again.
  await page.getByRole("switch", { name: "Phasing" }).click();
  expect(await traceData(page)).toEqual(raw);
  expect(problems).toEqual([]);
});

test("a 1D FID opens in points with Phasing Off, and is phased when it is On", async ({ page, request }) => {
  await writeFid(request);
  const problems = await openWorkspace(page, FID);
  await expect(page.getByText(/^1D File: \.\/e2e-1d-files\/row\.fid \(\d+x2\)$/)).toBeVisible();
  expect(await units(page)).toMatch(/^pts,/);
  const raw = await traceData(page);
  expect(raw.some((v) => v !== 0)).toBe(true);
  expect(await axesDrawn(page)).toEqual({ left: false, bottom: true });

  await page.mouse.move(...(await at(page, 0.5, 0.5)));
  await page.keyboard.press("$");
  const onOff = page.getByRole("switch", { name: "Phasing" });
  await expect(onOff).toHaveAttribute("aria-checked", "false");
  await page.getByLabel("P0 degrees").fill("180");
  await page.getByLabel("P0 degrees").press("Enter");
  expect(await traceData(page)).toEqual(raw);
  await onOff.click();
  const largest = Math.max(...raw.map(Math.abs));
  await expect.poll(async () => (await traceData(page)).every((v, i) => Math.abs(v + raw[i]!) < 1e-4 * largest)).toBe(true);
  expect(problems).toEqual([]);
});

type Line = [number, number][];

async function openExport(page: Page) {
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Print\/Export/ }).click();
  await expect(page.getByTestId("spex-export-dialog")).toBeVisible();
}

/** Downloads the plot from the open Print/Export dialog. */
async function download(page: Page, format: "svg" | "pdf" | "eps"): Promise<string> {
  const dialog = page.getByTestId("spex-export-dialog");
  await dialog.getByLabel("Export format").selectOption(format);
  const started = page.waitForEvent("download");
  await dialog.getByRole("button", { name: `Download .${format.toUpperCase()}` }).click();
  const file = await started;
  expect(file.suggestedFilename()).toBe(`spex-spectrum.${format}`);
  await expect(page.getByTestId("spex-export-status")).toContainText(`spex-spectrum.${format}`);
  return readFileSync(await file.path(), "latin1");
}

/** The lines of a downloaded file, as fractions of its plot (y from the bottom), the plot's own frame left out. */
function linesOf(text: string, format: "svg" | "pdf" | "eps"): Line[] {
  const numbers = (m: RegExpMatchArray | null) => m!.slice(1).map(Number) as [number, number, number, number];
  if (format === "svg") {
    const [x, y, w, h] = numbers(text.match(/<clipPath[^>]*><rect x="(\S+)" y="(\S+)" width="(\S+)" height="(\S+)"/));
    return Array.from(text.matchAll(/<polyline [^>]*points="([^"]+)"/g)).map((m) =>
      m[1]!.split(" ").map((p) => {
        const [px, py] = p.split(",").map(Number) as [number, number];
        return [(px - x) / w, (y + h - py) / h];
      }),
    );
  }
  const pdf = format === "pdf";
  const [x, y, w, h] = numbers(text.match(pdf ? /^(\S+) (\S+) (\S+) (\S+) re W n$/m : /^(\S+) (\S+) (\S+) (\S+) rectclip$/m));
  const clipped = pdf ? text.slice(text.indexOf(" re W n"), text.indexOf("\nQ\n")) : text.slice(text.indexOf(" rectclip"), text.indexOf("grestore"));
  return clipped
    .split("\n")
    .filter((l) => l.endsWith(pdf ? " l S" : " lineto stroke"))
    .map((l) =>
      Array.from(l.matchAll(pdf ? /(\S+) (\S+) [ml]\b/g : /(\S+) (\S+) (?:moveto|lineto)/g)).map((m) => [
        (Number(m[1]) - x) / w,
        (Number(m[2]) - y) / h,
      ]),
    );
}

/** Where the plot draws the points of trace `id` that are in view, and one more at each end. */
async function drawnLine(page: Page, id: string): Promise<Line> {
  const { data, r, v } = await page.evaluate((id) => {
    const h = (window as unknown as W).spexNmrDraw;
    return { data: h.traceData(id)!, r: h.traceRange(id)!, v: h.view() };
  }, id);
  const first = Math.max(0, Math.floor(v.x0));
  const last = Math.min(data.length - 1, Math.ceil(v.x1));
  return data.slice(first, last + 1).map((value, k) => [(first + k - v.x0) / (v.x1 - v.x0), heightOf(value, r)]);
}

function expectSameLine(got: Line | undefined, want: Line, what: string) {
  expect(got, what).toHaveLength(want.length);
  // The files give a hundredth of a pt, on a plot 416 pt high.
  const off = want.map(([x, y], i) => Math.max(Math.abs(x - got![i]![0]), Math.abs(y - got![i]![1])));
  expect(Math.max(...off), what).toBeLessThan(1e-4);
}

test("Print/Export writes the plot as SVG, PDF and EPS: zoomed, phased, with an appended trace", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  const dialog = page.getByTestId("spex-export-dialog");
  const texts = (svg: string) => Array.from(svg.matchAll(/<text [^>]*>([^<]+)</g)).map((m) => m[1]!);
  await page.mouse.move(...(await at(page, 0.5, 0.5)));

  // The whole spectrum: its trace and the zero line at 15 %, with the ppm axis under them and nothing beside them.
  await page.keyboard.press("P");
  await expect(dialog.getByTestId("spex-export-preview").locator("img")).toBeVisible();
  for (const name of ["Include peak markers", "Include peak labels", "Include 1D edge projections"]) {
    await expect(dialog.getByLabel(name), name).toHaveCount(0);
  }
  const whole = await download(page, "svg");
  const [trace, zero, ...more] = linesOf(whole, "svg");
  expect(more).toEqual([]);
  expectSameLine(trace, await drawnLine(page, "slice-x"), "whole trace");
  expect(trace![PEAK.point]![1]).toBeCloseTo(0.8, 3);
  expectSameLine(
    zero,
    [
      [0, 0.15],
      [1, 0.15],
    ],
    "zero line",
  );
  expect(texts(whole).at(-1)).toMatch(/ \(ppm\)$/);
  expect(whole).not.toContain('data-axis="y"');
  await dialog.getByRole("button", { name: "Done" }).click();

  // Zoomed in X and in height, in Hz, with an appended trace, both phased.
  await page.getByTestId("spex-x-unit").selectOption("hz");
  await drag(page, await at(page, 0.2, 0.1), await at(page, 0.4, 0.6), "right");
  await page.keyboard.press("a");
  await page.keyboard.press("$");
  await page.getByLabel("P0 degrees").fill("40");
  await page.getByLabel("P0 degrees").press("Enter");
  await openExport(page);
  const ids = await traces(page);
  expect([...ids].sort()).toEqual(["slice-appended-1", "slice-x", "zero-x"]);
  const svg = await download(page, "svg");
  for (const format of ["svg", "pdf", "eps"] as const) {
    const lines = linesOf(format === "svg" ? svg : await download(page, format), format);
    expect(lines, format).toHaveLength(3);
    for (const id of ["slice-appended-1", "slice-x"]) {
      expectSameLine(lines[ids.indexOf(id)], await drawnLine(page, id), `${format} ${id}`);
    }
  }
  expect(texts(svg).at(-1)).toMatch(/ \(Hz\)$/);

  // The colours of the page: nmrDraw's yellow on a dark one only.
  expect(svg).not.toContain("#ffff00");
  await dialog.getByLabel("White publication background").uncheck();
  expect(await download(page, "svg")).toContain('stroke="#ffff00"');
  expect(problems).toEqual([]);
});

test("Print/Export writes a FID over its points", async ({ page, request }) => {
  await writeFid(request);
  const problems = await openWorkspace(page, FID);
  await openExport(page);
  const svg = await download(page, "svg");
  expectSameLine(linesOf(svg, "svg")[0], await drawnLine(page, "slice-x"), "FID");
  expect(svg).toMatch(/ \(pts\)<\/text>/);
  expect(problems).toEqual([]);
});

test("commands that need a plane are greyed out with a reason", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  const menubar = page.getByRole("menubar", { name: "Menu bar" });
  for (const [menu, items] of [
    ["Draw", ["Contours", "PixMap", "Both", "Estimate Noise", "Plane XY", "Edge projections", "2D Colors…"]],
    ["1D", ["1D Z-Axis", "Extract 2D HZ"]],
    ["Mouse", ["1D Vertical", "1D Both", "Peak pick"]],
    ["Peak", ["Peak detection", "Draw labels"]],
  ] as const) {
    await menubar.getByRole("menuitem", { name: menu, exact: true }).click();
    for (const name of items) {
      const item = page.getByRole("menu").locator('[role^="menuitem"]').filter({ hasText: name }).first();
      await expect(item, name).toHaveAttribute("aria-disabled", "true");
      await expect(item, name).toHaveAttribute("title", /^This file is 1D: /);
    }
    await page.keyboard.press("Escape");
  }
  // The keys say why; the fields of the command row are off.
  await page.mouse.move(...(await at(page, 0.5, 0.5)));
  for (const key of ["d", "i", "+", "T", "v", "PageDown", "K"]) {
    await page.keyboard.press(key);
    await expect(page.getByTestId("spex-message"), key).toHaveText(/^This file is 1D: /);
  }
  await expect(page.getByLabel("First contour")).toBeDisabled();
  await expect(page.getByTestId("spex-y-point")).toBeDisabled();
  await expect(page.getByTestId("spex-y-unit")).toBeDisabled();
  expect((await traces(page)).sort()).toEqual(["slice-x", "zero-x"]);
  expect(problems).toEqual([]);
});

test("Append 1D and Delete 1D keep the file's own trace; planes and 1D files replace each other cleanly", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  await page.mouse.move(...(await at(page, 0.5, 0.5)));
  await page.keyboard.press("a");
  expect((await traces(page)).sort()).toEqual(["slice-appended-1", "slice-x", "zero-x"]);
  await page.keyboard.press("#");
  expect((await traces(page)).sort()).toEqual(["slice-x", "zero-x"]);
  await drag(page, await at(page, 1.01, 0.6), await at(page, 1.01, 0.3), "middle");

  // A plane: nothing of the trace stays, and the plane's commands are back.
  await openFile(page, "2d_real.ft2");
  await expect(page.getByText(/^2D, Plane: \.\/2d_real\.ft2/)).toBeVisible();
  expect(await traces(page)).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.mouseMode())).toBe("none");
  expect(await axesDrawn(page)).toEqual({ left: true, bottom: true });
  await expect(page.getByLabel("First contour")).toBeEnabled();
  await expect(page.getByTestId("spex-y-point")).toBeEnabled();
  const pixels = await page.evaluate(() => (window as unknown as W).spexNmrDraw.pixels());

  // And back: no contours behind the trace, the usual scale.
  await openFile(page, SPECTRUM);
  await expect(page.getByText("1D File: ./1d_real.ft1 (512x1)")).toBeVisible();
  expect((await traces(page)).sort()).toEqual(["slice-x", "zero-x"]);
  expect(heightOf(PEAK.value, await range(page))).toBeCloseTo(0.8, 4);
  expect((await highestYellow(page)).y).toBeCloseTo(0.8, 1);

  await openFile(page, "2d_real.ft2");
  expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.pixels())).toBe(pixels);
  expect(problems).toEqual([]);
});

test("Auto-Process 1D shows the FID's spectrum on its own axis and scale; Delete 1D brings the FID back", async ({ page, request }) => {
  test.skip(process.env.SPEX_NMRPIPE !== "1", "Needs NMRPipe: run with SPEX_NMRPIPE=1 and SPEX_NMRBASE set.");
  await writeFid(request);
  const problems = await openWorkspace(page, FID);
  const raw = await traceData(page);
  const fidView = await view(page);
  await page.mouse.move(...(await at(page, 0.5, 0.5)));
  await page.keyboard.press("p");
  const active = () => page.evaluate(() => (window as unknown as W).spexNmrDraw.slices().active);
  await expect.poll(async () => (await active())?.source, { timeout: 30_000 }).toBe(`${SCRATCH}/proc1D.ft1`);

  // As nmrDraw: a ppm axis over the spectrum's own points, the largest value at 80 %.
  expect(await units(page)).toMatch(/^ppm,/);
  const spectrum = await traceData(page);
  expect(await view(page)).toMatchObject({ x0: -0.5, x1: spectrum.length - 0.5 });
  const top = Math.max(...spectrum.map(Math.abs));
  expect(heightOf(top, await range(page))).toBeCloseTo(0.8, 4);
  await page.mouse.move(...(await at(page, 0.4, 0.4)));
  await expect(page.getByTestId("spex-cursor-readout")).toHaveText(/ ppm \| Int: /);

  await page.keyboard.press("#");
  expect(await traceData(page)).toEqual(raw);
  expect(await units(page)).toMatch(/^pts,/);
  expect(await view(page)).toEqual(fidView);
  expect(heightOf(Math.max(...raw.map(Math.abs)), await range(page))).toBeCloseTo(0.8, 4);
  expect(problems).toEqual([]);
});

test("another workspace and back: the 1D file is shown again", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  const full = await range(page);
  await page.getByRole("button", { name: "Overlay", exact: true }).click();
  await expect(page.getByTestId("spex-plane-canvas")).toHaveCount(0);
  await page.getByRole("button", { name: "Spectrum", exact: true }).click();
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
  expect((await traces(page)).sort()).toEqual(["slice-x", "zero-x"]);
  expect(await range(page)).toEqual(full);
  expect(await axesDrawn(page)).toEqual({ left: false, bottom: true });
  await expect(page.getByTestId("spex-mouse-mode")).toHaveAttribute("title", /^Horizontal 1D\. /);
  expect(problems).toEqual([]);
});

/** Shows the Overlay workspace, and the Spectrum workspace again. */
async function switchAndBack(page: Page) {
  await page.getByRole("button", { name: "Overlay", exact: true }).click();
  await expect(page.getByTestId("spex-plane-canvas")).toHaveCount(0);
  await page.getByRole("button", { name: "Spectrum", exact: true }).click();
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
}

test("a 1D zoom, its height and its scale are still there after another workspace was shown", async ({ page }) => {
  const problems = await openWorkspace(page, SPECTRUM);
  const expectView = async (expected: View) => {
    const shown = await view(page);
    for (const edge of ["x0", "x1", "y0", "y1"] as const) {
      expect(shown[edge], edge).toBeCloseTo(expected[edge], 6);
    }
  };
  /** Values at the plot's bottom and top, without the last bits. */
  const digits = (r: [number, number]) => r.map((v) => v.toFixed(6));
  // Horizontal 1D's right button: a box zooms along X and in height.
  await drag(page, await at(page, 0.2, 0.1), await at(page, 0.4, 0.6), "right");
  const zoomed = await view(page);
  const height = await range(page);
  expect(zoomed.x1 - zoomed.x0).toBeLessThan(200);
  expect(zoomed.y1 - zoomed.y0).toBeLessThan(700);
  await switchAndBack(page);
  await expectView(zoomed);
  expect(digits(await range(page))).toEqual(digits(height));

  // The middle button outside the plot scales the trace, the right one moves it.
  await drag(page, await at(page, 1.01, 0.6), await at(page, 1.01, 0.5), "middle");
  await drag(page, await at(page, 1.01, 0.6), await at(page, 1.01, 0.4), "right");
  const scaled = await range(page);
  expect(scaled).not.toEqual(height);
  await switchAndBack(page);
  await expectView(zoomed);
  expect(digits(await range(page))).toEqual(digits(scaled));

  // Opened anew: the whole trace at its own scale.
  await openFile(page, SPECTRUM);
  expect(await view(page)).toEqual({ x0: -0.5, x1: 511.5, y0: -0.5, y1: 999.5 });
  expect(heightOf(0, await range(page))).toBeCloseTo(0.15, 6);
  expect(problems).toEqual([]);
});

test("the FID comes back whole after its spectrum was zoomed in place of it", async ({ page, request }) => {
  test.skip(process.env.SPEX_NMRPIPE !== "1", "Needs NMRPipe: run with SPEX_NMRPIPE=1 and SPEX_NMRBASE set.");
  await writeFid(request);
  await openWorkspace(page, FID);
  const fidView = await view(page);
  const fidRange = await range(page);
  await page.mouse.move(...(await at(page, 0.5, 0.5)));
  await page.keyboard.press("p");
  await expect.poll(async () => units(page), { timeout: 30_000 }).toMatch(/^ppm,/);
  await drag(page, await at(page, 0.2, 0.1), await at(page, 0.4, 0.6), "right");
  expect(await view(page)).not.toEqual(fidView);

  await switchAndBack(page);
  expect(await view(page)).toEqual(fidView);
  expect(await range(page)).toEqual(fidRange);
  expect(await units(page)).toMatch(/^pts,/);
});
