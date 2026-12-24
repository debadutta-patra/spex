// NmrDrawWorkspace (P1-07b): Z-plane stepping on cube3d, slices and live
// phasing without React commits, two-way PS sync between the sliders and the
// `.com` macro editor, Apply (patchComPs), and, with SPEX_NMRPIPE=1, running
// the script, the fileUpdated reload that keeps the camera, and a 1D trial.
//
// The `.com` tests work on a scratch copy of fixtures/golden/nmrproc.com and
// its input, inside the server's data root, removed afterwards.
//
// The run steps need the server to find NMRPipe: run with
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

interface NmrDrawDebugHandle {
  store: SpexStore;
  pixels(): string;
  view(): { x0: number; x1: number; y0: number; y1: number };
  historyDepth(): number;
  mouseMode(): string;
  residentPlanes(): string[];
  traces(): string[];
  traceData(id: string): number[] | null;
  comText(): string | null;
}

/** The dev-build globals (NmrDrawWorkspace debugHandle, DevProfiler); cast locally so
 * this spec's richer handle type does not clash with other specs' declarations. */
type W = { spexNmrDraw: NmrDrawDebugHandle; __SPEX_DEV__: { commits: number } };

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p107b";
const scratch = path.join(golden, SCRATCH);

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
  await expect(canvas, (await page.getByRole("status").textContent()) ?? "").toHaveAttribute("data-state", "ready");
  await expect(canvas).toHaveAttribute("data-gl-errors", "0");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw && !!(window as unknown as Partial<W>).__SPEX_DEV__);
  return problems;
}

const pixels = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.pixels());
const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);
const traceData = (page: Page, id: string) => page.evaluate((t) => (window as unknown as W).spexNmrDraw.traceData(t), id);
const phase = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.phase);
const comText = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.comText());
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

async function hoverPlot(page: Page, fx: number, fy: number) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
}

/** Drags a range input's thumb from its value to `fraction` of its track, in steps. */
async function dragSlider(page: Page, label: string, fraction: number, during?: () => Promise<void>) {
  const slider = page.getByLabel(label, { exact: true });
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  const min = Number(await slider.getAttribute("min"));
  const max = Number(await slider.getAttribute("max"));
  const start = (Number(await slider.inputValue()) - min) / (max - min);
  const y = box.y + box.height / 2;
  const at = (f: number) => box.x + 8 + (box.width - 16) * f;
  await page.mouse.move(at(start), y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(at(start + ((fraction - start) * i) / 8), y);
  }
  await during?.();
  await page.mouse.up();
}

/** Takes a horizontal slice through the middle of the plot and opens the phasing row ($). */
async function phaseMiddleRow(page: Page) {
  await hoverPlot(page, 0.5, 0.5);
  await page.keyboard.press("h");
  await expect(page.getByTestId("spex-mouse-mode")).toHaveText(/^Horizontal 1D\. /);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.traces())).toContain("slice-x");
  await page.keyboard.press("$");
  await expect(page.getByRole("region", { name: "Phasing row" })).toBeVisible();
  await expect(page.getByTestId("spex-ps-text")).toHaveText("PS -p0 0.0 -p1 0.0");
}

/** Largest absolute difference between two traces. */
function maxDiff(a: number[], b: number[]): number {
  expect(a.length).toBe(b.length);
  return a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);
}

test.describe("plane stepping", () => {
  test("steps Z planes of cube3d with keys and the Z field, prefetching into a bounded pool", async ({ page }) => {
    const problems = await openWorkspace(page, "cube3d/test%03d.ft3");
    const canvas = page.getByTestId("spex-plane-canvas");
    const nz = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes[2]!.size;
    });
    expect(nz).toBeGreaterThan(2);
    // A 3D series opens at its middle plane, as nmrDraw does (P1-26).
    const m = Math.floor((nz - 1) / 2);
    await expect(canvas).toHaveAttribute("data-plane", `${m},0`);
    // The command row's Z field: 1-based, as nmrDraw shows it (P1-14).
    await expect(page.getByTestId("spex-z-plane")).toHaveValue(String(m + 1));
    await expect(page.getByTestId("spex-z-plane")).toHaveAttribute("max", String(nz));
    // Both neighbours were prefetched.
    await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.residentPlanes().length)).toBe(3);
    const first = await pixels(page);
    const commits0 = await commits(page);

    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("PageDown");
    await expect(canvas).toHaveAttribute("data-plane", `${m + 1},0`);
    await expect(page.getByTestId("spex-z-plane")).toHaveValue(String(m + 2));
    expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().plane.z)).toBe(m + 1);
    await settle(page);
    expect(await pixels(page)).not.toBe(first);
    // Stepping is a texture switch and a store write; nothing re-renders.
    expect(await commits(page)).toBe(commits0);

    await page.keyboard.press("PageUp");
    await expect(canvas).toHaveAttribute("data-plane", `${m},0`);
    await settle(page);
    expect(await pixels(page)).toBe(first);

    // Step through every plane with the Z field: the pool never holds more than 8.
    const field = page.getByLabel("Z plane");
    for (let z = 0; z < nz; z++) {
      await field.fill(String(z + 1));
      await expect(canvas).toHaveAttribute("data-plane", `${z},0`);
      expect((await page.evaluate(() => (window as unknown as W).spexNmrDraw.residentPlanes())).length).toBeLessThanOrEqual(8);
    }
    // Typing previews planes; Enter commits the last one to the store.
    await field.press("Enter");
    expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().plane.z)).toBe(nz - 1);
    expect(await commits(page)).toBe(commits0);
    expect(problems).toEqual([]);
  });
});

test.describe("phasing", () => {
  test("slices phase live from the P0/P1 sliders without React commits", async ({ page }) => {
    const problems = await openWorkspace(page);
    await phaseMiddleRow(page);
    await settle(page);
    const raw = await traceData(page, "slice-x");
    expect(raw?.length).toBe(128);
    const commits0 = await commits(page);

    let mid: number[] | null = null;
    await dragSlider(page, "P0", 0.8, async () => {
      mid = await traceData(page, "slice-x");
      // Live during the drag: the slice changed and the PS text followed, with no commit.
      expect(await commits(page)).toBe(commits0);
      await expect(page.getByTestId("spex-ps-text")).not.toHaveText("PS -p0 0.0 -p1 0.0");
    });
    expect(mid).not.toEqual(raw);
    await dragSlider(page, "P1", 0.3);
    await settle(page);
    expect(await commits(page)).toBe(commits0);

    // Release committed the settled values; the text matches them.
    const settled = await phase(page);
    expect(settled.p0).toBeGreaterThan(50);
    expect(settled.p1).toBeLessThan(-50);
    await expect(page.getByTestId("spex-ps-text")).toHaveText(
      `PS -p0 ${fmt(settled.p0)} -p1 ${fmt(settled.p1)}`,
    );

    // The pivot slider moves the HUD pivot and re-phases (p0 is then at the pivot).
    await page.getByLabel("Pivot", { exact: true }).fill("64");
    const pivoted = await phase(page);
    expect(pivoted.pivotPpm).not.toBeNull();
    expect(await commits(page)).toBe(commits0);

    // Dragging the pivot line on the plot (hud.dragPivotTo) moves it too, live, and commits on release.
    await page.getByTestId("spex-plane-canvas").scrollIntoViewIfNeeded();
    const plot = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
    const lineX = plot.x + plot.width * ((64 + 0.5) / 128);
    const y = plot.y + plot.height * 0.3;
    await page.mouse.move(lineX, y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(lineX - (plot.width * 0.25 * i) / 6, y);
    }
    const ps = await page.getByTestId("spex-ps-text").textContent();
    expect(await commits(page)).toBe(commits0);
    await page.mouse.up();
    const dragged = await phase(page);
    expect(dragged.pivotPpm!).toBeGreaterThan(pivoted.pivotPpm! + 0.5);
    expect(Number(await page.getByLabel("Pivot", { exact: true }).inputValue())).toBeLessThan(40);
    // The readouts followed the drag live (no change on release).
    await expect(page.getByTestId("spex-ps-text")).toHaveText(ps!);
    expect(await commits(page)).toBe(commits0);
    expect(problems).toEqual([]);
  });

  test("fine sliders, number fields, On/Off and collapse (P1-15 row)", async ({ page }) => {
    const problems = await openWorkspace(page);
    await phaseMiddleRow(page);
    await settle(page);
    const raw = (await traceData(page, "slice-x"))!;
    const commits0 = await commits(page);

    // Fine sliders add a few degrees to the coarse value, live and without commits.
    await dragSlider(page, "P0 fine", 0.75);
    await dragSlider(page, "P1 fine", 0.25);
    await settle(page);
    expect(await commits(page)).toBe(commits0);
    const fine = await phase(page);
    expect(fine.p0).toBeGreaterThan(2);
    expect(fine.p0).toBeLessThan(8);
    expect(fine.p1).toBeLessThan(-5);
    expect(fine.p1).toBeGreaterThan(-15);
    await expect(page.getByLabel("P0", { exact: true })).toHaveValue("0");
    await expect(page.getByLabel("P0 degrees")).toHaveValue(fine.p0.toFixed(2));
    await expect(page.getByLabel("P1 degrees")).toHaveValue(fine.p1.toFixed(2));
    await expect(page.getByTestId("spex-ps-text")).toHaveText(`PS -p0 ${fmt(fine.p0)} -p1 ${fmt(fine.p1)}`);
    const phased = (await traceData(page, "slice-x"))!;
    expect(maxDiff(phased, raw)).toBeGreaterThan(0);

    // A number field splits its value over the coarse and fine sliders.
    await page.getByLabel("P0 degrees").fill("33.25");
    await page.getByLabel("P0 degrees").press("Enter");
    await expect.poll(async () => (await phase(page)).p0).toBeCloseTo(33.25, 6);
    await expect(page.getByLabel("P0", { exact: true })).toHaveValue("33.3");
    expect(Number(await page.getByLabel("P0 fine").inputValue())).toBeCloseTo(-0.05, 6);
    await expect(page.getByTestId("spex-ps-text")).toHaveText(`PS -p0 33.25 -p1 ${fmt(fine.p1)}`);
    await settle(page);
    const at33 = (await traceData(page, "slice-x"))!;
    expect(maxDiff(at33, phased)).toBeGreaterThan(0);

    // Phasing Off shows the raw slice and keeps the phase; On phases it again.
    const onOff = page.getByRole("switch", { name: "Phasing" });
    await expect(onOff).toHaveAttribute("aria-checked", "true");
    const commits1 = await commits(page);
    await onOff.click();
    await expect(onOff).toHaveAttribute("aria-checked", "false");
    await settle(page);
    expect(maxDiff((await traceData(page, "slice-x"))!, raw)).toBeLessThan(1e-3 * Math.max(...raw.map(Math.abs)));
    // While off, the sliders still set the phase (and the PS text) but the slice stays raw.
    await dragSlider(page, "P1", 0.6);
    await settle(page);
    expect(maxDiff((await traceData(page, "slice-x"))!, raw)).toBeLessThan(1e-3 * Math.max(...raw.map(Math.abs)));
    const off = await phase(page);
    expect(off.p1).toBeGreaterThan(50);
    await expect(page.getByTestId("spex-ps-text")).toHaveText(`PS -p0 33.25 -p1 ${fmt(off.p1)}`);
    await onOff.click();
    await expect(onOff).toHaveAttribute("aria-checked", "true");
    await settle(page);
    expect(maxDiff((await traceData(page, "slice-x"))!, raw)).toBeGreaterThan(0);
    // The switch is a DOM attribute: no React commit.
    expect(await commits(page)).toBe(commits1);

    // Collapsing keeps the row mounted with its phase; $ shows it again.
    await page.getByRole("button", { name: "Hide phasing row" }).click();
    await expect(page.getByTestId("spex-phasing-row")).toBeHidden();
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("$");
    await expect(page.getByTestId("spex-phasing-row")).toBeVisible();
    expect((await phase(page)).p1).toBeCloseTo(off.p1, 6);
    await expect(page.getByLabel("P1 degrees")).toHaveValue(off.p1.toFixed(2));
    // Proc ▸ Phasing row shows its state and toggles it.
    await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Proc", exact: true }).click();
    const item = page.getByRole("menu", { name: "Proc" }).locator('[data-command="phaseSettings"]');
    await expect(item).toHaveAttribute("aria-checked", "true");
    await item.click();
    await expect(page.getByTestId("spex-phasing-row")).toBeHidden();
    expect(problems).toEqual([]);
  });

  test("a slider step re-phases within the frame budget", async ({ page }) => {
    const problems = await openWorkspace(page);
    await phaseMiddleRow(page);
    await settle(page);
    // Time the hot path of one slider step (input event -> WASM phase -> buffers, readouts).
    const times = await page.evaluate(() => {
      const el = document.querySelector<HTMLInputElement>('input[aria-label="P0"]')!;
      const out: number[] = [];
      for (let k = 0; k < 120; k++) {
        el.value = String(-180 + 3 * k);
        const t = performance.now();
        el.dispatchEvent(new Event("input", { bubbles: true }));
        out.push(performance.now() - t);
      }
      return out.sort((a, b) => a - b);
    });
    const median = times[60]!;
    const p95 = times[114]!;
    console.log(`phasing slider step: median ${median.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms (budget 16.7 ms a frame)`);
    expect(p95).toBeLessThan(16.7);
    expect(problems).toEqual([]);
  });
});

/** spex-runner fmt_phase. */
function fmt(v: number): string {
  const r = Math.round(v * 1e4) / 1e4;
  return r === 0 ? "0.0" : Number.isInteger(r) ? `${r}.0` : String(r);
}

test.describe(".com macro editor", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(() => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    for (const f of ["nmrproc.com", "2d_hypercomplex.fid"]) {
      cpSync(path.join(golden, f), path.join(scratch, f));
    }
  });

  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  async function openEditor(page: Page) {
    await hoverPlot(page, 0.5, 0.5);
    // In the dock: these tests work on the plot beside it.
    await page.getByRole("tab", { name: "Script" }).click();
    const field = page.getByLabel("Script path");
    await field.fill(`${SCRATCH}/nmrproc.com`);
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await expect.poll(() => comText(page)).toContain("nmrPipe -in 2d_hypercomplex.fid");
  }

  test("sliders and the PS line stay in sync; Apply writes the script", async ({ page }) => {
    const problems = await openWorkspace(page);
    await openEditor(page);
    await phaseMiddleRow(page);

    // Sliders -> text (patchComPs on the unsaved buffer).
    await dragSlider(page, "P0", 0.75);
    await dragSlider(page, "P1", 0.4);
    const ps = (await page.getByTestId("spex-ps-text").textContent())!;
    expect(ps).toMatch(/^PS -p0 -?\d+(\.\d+)? -p1 -?\d+(\.\d+)?$/);
    await expect.poll(() => comText(page)).toContain(`-fn ${ps} -di | nmrPipe -fn TP`);
    // Only the first (direct-dimension) PS stage changed.
    expect((await comText(page))!.match(/-fn PS -p0 0\.0 -p1 0\.0/g)).toHaveLength(1);
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save *");

    // Text -> sliders: edit the PS line in the editor.
    const edited = (await comText(page))!.replace(`-fn ${ps} -di`, "-fn PS -p0 12.5 -p1 -30.0 -di");
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText(edited);
    await expect.poll(async () => (await phase(page)).p0).toBeCloseTo(12.5, 4);
    expect((await phase(page)).p1).toBeCloseTo(-30, 4);
    await expect(page.getByLabel("P0", { exact: true })).toHaveValue("12.5");
    await expect(page.getByTestId("spex-ps-text")).toHaveText("PS -p0 12.5 -p1 -30.0");

    // Apply: patchComPs with write, a diff, then Run is offered.
    await page.getByRole("button", { name: /^Apply to/ }).click();
    await expect(page.getByTestId("spex-ps-diff")).toContainText("+ ");
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save");
    const onDisk = readFileSync(path.join(scratch, "nmrproc.com"), "utf8");
    expect(onDisk).toContain("-fn PS -p0 12.5 -p1 -30.0 -di | nmrPipe -fn TP");
    expect(onDisk.split("\n")).toHaveLength(readFileSync(path.join(golden, "nmrproc.com"), "utf8").split("\n").length);
    await expect(page.getByRole("button", { name: "Run", exact: true }).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("another spectrum resets the row and leaves the script alone; reading the same file keeps it", async ({ page }) => {
    const problems = await openWorkspace(page);
    await openEditor(page);
    await phaseMiddleRow(page);
    const onOff = page.getByRole("switch", { name: "Phasing" });
    const pivot = page.getByLabel("Pivot", { exact: true });
    const open = async (file: string) => {
      const loads = Number(await page.getByTestId("spex-plane-canvas").getAttribute("data-loads"));
      await page.getByRole("menuitem", { name: "File" }).click();
      await page.getByRole("menuitem", { name: /Open…/ }).click();
      await page.getByLabel("Spectrum path").fill(file);
      await page.getByRole("button", { name: "Open", exact: true }).click();
      await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-loads", String(loads + 1));
    };
    const set = async (label: string, value: string) => {
      await page.getByLabel(label, { exact: true }).fill(value);
      await page.getByLabel(label, { exact: true }).press("Enter");
    };
    await set("P0 degrees", "60");
    await set("P1 degrees", "30");
    await dragSlider(page, "Pivot", 0.5);
    await expect(pivot).toHaveAttribute("max", "127");
    expect(Number(await pivot.inputValue())).toBeGreaterThan(50);
    await expect.poll(() => comText(page)).toMatch(/-fn PS -p0 \d+\.\d+ -p1 30\.0 -di \| nmrPipe -fn TP/);
    const script = await comText(page);
    await onOff.click();
    await expect(onOff).toHaveAttribute("aria-checked", "false");

    // The same file again keeps P0, P1 and the pivot.
    const row = await phase(page);
    await open("2d_real.ft2");
    expect(await phase(page)).toEqual(row);
    await expect(page.getByLabel("P0 degrees")).toHaveValue("60.00");

    // Another file starts unphased, with phasing On and the pivot on its own points.
    await open("cube3d/test%03d.ft3");
    expect(await phase(page)).toMatchObject({ p0: 0, p1: 0, pivotPpm: null, axis: 0 });
    await expect(page.getByLabel("P0 degrees")).toHaveValue("0.00");
    await expect(page.getByLabel("P1 degrees")).toHaveValue("0.00");
    await expect(page.getByTestId("spex-ps-text")).toHaveText("PS -p0 0.0 -p1 0.0");
    await expect(pivot).toHaveValue("0");
    await expect(pivot).toHaveAttribute("max", "63");
    await expect(onOff).toHaveAttribute("aria-checked", "true");
    // The reset is not a phase the user set: the script keeps its PS.
    await page.waitForTimeout(500);
    expect(await comText(page)).toBe(script);
    expect(problems).toEqual([]);
  });

  test("runs the script and the fileUpdated reload keeps the camera", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    test.info().annotations.push({ type: "nmrpipe", description: "ran against a local NMRPipe" });
    const problems = await openWorkspace(page);
    await openEditor(page);

    const status = page.getByTestId("spex-job-status");
    await page.getByTestId("spex-com-run").click();
    // A job that starts shows the Job log tab (P1-18).
    await expect(page.getByRole("tab", { name: "Job log" })).toHaveAttribute("aria-selected", "true");
    await expect(status).toHaveAttribute("data-state", "finished", { timeout: 60_000 });
    expect(existsSync(path.join(scratch, "2d_processed.ft2"))).toBe(true);

    // Show the output, zoom in, then run again: the view reloads in place.
    // File ▸ Open… (the path field moved from the toolbar into the menu, P1-13).
    await page.getByRole("menuitem", { name: "File" }).click();
    await page.getByRole("menuitem", { name: /Open…/ }).click();
    await page.getByLabel("Spectrum path").fill(`${SCRATCH}/2d_processed.ft2`);
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("2d_processed.ft2");
    const canvas = page.getByTestId("spex-plane-canvas");
    await expect(canvas).toHaveAttribute("data-state", "ready");
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("z");
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 5 });
    await page.mouse.up();
    const zoomed = await page.evaluate(() => (window as unknown as W).spexNmrDraw.view());
    const loads = Number(await canvas.getAttribute("data-loads"));

    // The first run switched the dock to the Job log: back to the Script tab.
    await page.getByRole("tab", { name: "Script" }).click();
    await page.getByTestId("spex-com-run").click();
    await expect(status).toHaveAttribute("data-state", "running");
    await expect(status).toHaveAttribute("data-state", "finished", { timeout: 60_000 });
    await expect(canvas).toHaveAttribute("data-loads", String(loads + 1), { timeout: 10_000 });
    // Same view, to float rounding: Camera2D re-normalises the stored view on reload
    // (centre ± span/2), which can move an edge by one ulp depending on the plot size.
    const kept = await page.evaluate(() => (window as unknown as W).spexNmrDraw.view());
    for (const k of ["x0", "x1", "y0", "y1"] as const) {
      expect(kept[k]).toBeCloseTo(zoomed[k], 9);
    }
    await expect(page.getByTestId("spex-job-log")).toContainText("[finished]");
    expect(problems).toEqual([]);
  });

  test("a 1D trial job cuts its row and overlays the result", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    const problems = await openWorkspace(page);
    await openEditor(page);
    const scripts: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname.endsWith("/jobs")) {
        scripts.push((req.postDataJSON() as { text?: string }).text ?? "");
      }
    });
    // The 1D trial is a dock tab since P1-13 (it was the "Proc" drawer button).
    await page.getByRole("tab", { name: "1D trial" }).click();
    const traces: Record<string, number[]> = {};
    // 2d_hypercomplex.fid has complex X and Y: complex row k is stored rows 2k-1..2k.
    for (const [row, ext] of [
      [1, "-fn EXT -y1 1 -yn 2 "],
      [3, "-fn EXT -y1 5 -yn 6 "],
    ] as const) {
      await page.getByLabel("Trial row").fill(String(row));
      await page.getByRole("button", { name: "Run trial" }).click();
      await expect(page.getByTestId("spex-job-log")).toContainText(`[trial: row ${row} of`, { timeout: 60_000 });
      await expect(page.getByTestId("spex-job-status")).toHaveAttribute("data-state", "finished");
      await expect(page.getByTestId("spex-trial").getByRole("alert")).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.traces())).toContain("trial");
      const data = (await traceData(page, "trial"))!;
      expect(data.length).toBe(128);
      traces[`row${row}`] = data;
      const script = scripts.at(-1)!;
      expect(script).toContain(`nmrPipe -in 2d_hypercomplex.fid \\\n| nmrPipe ${ext}`);
      expect(script).not.toMatch(/-fn [XYZA]*TP\b/);
    }
    expect(traces.row3).not.toEqual(traces.row1);
    expect(problems).toEqual([]);
  });
});
