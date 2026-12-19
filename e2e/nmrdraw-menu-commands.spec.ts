// P1-25: nmrDraw's 1D, File and Proc menu commands on their Classic keys.
// a Append 1D, Z/A 1D vectors, H/V/G/U/Y Extract 2D (ext.dat), I/q the
// Information window, w Write, B Previous Data, N NMRPipe Command; C and !
// are shown disabled. With SPEX_NMRPIPE=1: p Auto-Process 1D through
// proc1d.com on a FID row, and N "FT -auto" on one.
//
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e e2e/nmrdraw-menu-commands.spec.ts
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, type Locator, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

/** The debug handle's slice (NmrDrawWorkspace.tsx `SliceInfo`). */
interface SliceInfo {
  axis: number;
  at: number;
  size: number;
  source: string | null;
  rawCoords: number[] | null;
  processedBy: string | null;
  pointAxis: boolean;
}

type W = {
  spexNmrDraw: {
    store: SpexStore;
    traces(): string[];
    traceData(id: string): number[] | null;
    slices(): { active: SliceInfo | null; appended: SliceInfo[] };
  };
};

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const HSQC_FID = process.env.SPEX_HSQC_FID ?? path.join(os.homedir(), "spex-try/hsqc/test.fid");
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p125";
const scratch = path.join(golden, SCRATCH);

async function openWorkspace(page: Page, file: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    const missingScript = msg.text().includes("404") && /\/com\?path=[^&]*nmrproc\.com/.test(msg.location().url);
    if (msg.type() === "error" && !missingScript) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(`/?file=${encodeURIComponent(file)}`);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
  return problems;
}

function openMenu(page: Page, name: string): Promise<Locator> {
  return page
    .getByRole("menubar", { name: "Menu bar" })
    .getByRole("menuitem", { name, exact: true })
    .click()
    .then(() => page.getByRole("menu", { name }));
}

const slices = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.slices());
const traces = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.traces());
const opened = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as W).spexNmrDraw.store.getState();
    return s.spectra[s.activeId!]!.path;
  });
const message = (page: Page) => page.getByTestId("spex-message");

/** Moves the pointer to a fraction of the plot (0,0 top left). */
async function hoverPlot(page: Page, fx: number, fy: number) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
}

/** Takes a horizontal slice (h + click) at a height of the plot. */
async function sliceRow(page: Page, fy: number) {
  await hoverPlot(page, 0.5, fy);
  await page.keyboard.press("h");
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await slices(page)).active?.axis).toBe(0);
}

function scratchWith(...files: string[]) {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  for (const f of files) {
    const from = path.join(golden, f);
    if (statSync(from).isDirectory()) {
      for (const g of readdirSync(from)) {
        cpSync(path.join(from, g), path.join(scratch, g));
      }
    } else {
      cpSync(from, path.join(scratch, path.basename(f)));
    }
  }
}

test.describe("nmrDraw menu commands", () => {
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("a appends any number of slices; Delete 1D clears them", async ({ page }) => {
    const problems = await openWorkspace(page, "2d_real.ft2");
    await sliceRow(page, 0.3);
    await page.keyboard.press("a");
    await expect.poll(async () => (await slices(page)).appended.length).toBe(1);
    expect((await slices(page)).active).toBeNull();
    await sliceRow(page, 0.6);
    await page.keyboard.press("a");
    await sliceRow(page, 0.8);
    const s = await slices(page);
    expect(s.appended.map((x) => x.axis)).toEqual([0, 0]);
    expect(s.appended[0]!.at).not.toBe(s.appended[1]!.at);
    expect(s.active?.source).toBe("2d_real.ft2");
    expect(await traces(page)).toEqual(expect.arrayContaining(["slice-appended-1", "slice-appended-2", "slice-x"]));
    // The menu has it too, beside Delete 1D (P1-07's d).
    await (await openMenu(page, "1D")).getByRole("menuitem", { name: /Append 1D/ }).click();
    await expect.poll(async () => (await slices(page)).appended.length).toBe(3);
    await (await openMenu(page, "1D")).getByRole("menuitem", { name: /Delete 1D/ }).click();
    await expect.poll(async () => slices(page)).toEqual({ active: null, appended: [] });
    expect(problems).toEqual([]);
  });

  test("Z draws the vector along Z of a cube; A says 3D data has none", async ({ page }) => {
    const problems = await openWorkspace(page, "cube3d/test%03d.ft3");
    const nz = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes[2]!.size;
    });
    await hoverPlot(page, 0.4, 0.4);
    await page.keyboard.press("Z");
    await expect.poll(() => traces(page)).toContain("vector-z");
    const z = await page.evaluate(() => (window as unknown as W).spexNmrDraw.traceData("vector-z"));
    expect(z).toHaveLength(nz);
    await page.keyboard.press("A");
    await expect(message(page)).toHaveText("1D A-Axis: 3D data has no A axis");
    expect(problems).toEqual([]);
  });

  test("H and V write ext.dat beside the cube and open it", async ({ page }) => {
    scratchWith("cube3d");
    const problems = await openWorkspace(page, `${SCRATCH}/test%03d.ft3`);
    const axes = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes.map((a) => a.size);
    });
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("H");
    await expect.poll(() => opened(page)).toBe(`${SCRATCH}/ext.dat`);
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    let ext = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes.map((a) => a.size);
    });
    expect(ext).toEqual([axes[0], axes[2]]);
    expect(existsSync(path.join(scratch, "ext.dat"))).toBe(true);
    // No staging file is left behind.
    expect(readdirSync(scratch).filter((f) => f.startsWith(".") || f.includes("tmp"))).toEqual([]);

    // B goes back to the cube; V takes the YZ plane over the same file.
    await page.keyboard.press("B");
    await expect.poll(() => opened(page)).toBe(`${SCRATCH}/test%03d.ft3`);
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("V");
    await expect.poll(async () => {
      const p = await opened(page);
      const a = await page.evaluate(() => {
        const s = (window as unknown as W).spexNmrDraw.store.getState();
        return s.spectra[s.activeId!]!.axes.map((x) => x.size);
      });
      return [p, a];
    }).toEqual([`${SCRATCH}/ext.dat`, [axes[1], axes[2]]]);
    // A 3D cube has no A axis to extract.
    await page.keyboard.press("B");
    await expect.poll(() => opened(page)).toBe(`${SCRATCH}/test%03d.ft3`);
    await page.keyboard.press("G");
    await expect(message(page)).toContainText("Extract 2D HA");
    ext = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes.map((a) => a.size);
    });
    expect(ext).toEqual(axes);
    expect(problems).toEqual([]);
  });

  test("I opens the Information window; q adds the showhdr block", async ({ page }) => {
    const problems = await openWorkspace(page, "2d_real.ft2");
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("I");
    const win = page.getByTestId("spex-info-window");
    await expect(win).toBeVisible();
    await win.getByRole("button", { name: "Done" }).click();
    await expect(win).toHaveCount(0);
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("q");
    const text = page.getByTestId("spex-info-text");
    await expect(text).toContainText("FILE: 2d_real.ft2");
    await expect(text).toContainText("DATA SIZE:");
    await expect(text).toContainText("SW Hz:");
    await win.getByRole("button", { name: "Clear" }).click();
    await expect(text).toHaveText("");
    expect(problems).toEqual([]);
  });

  test("w writes the active slice, or the plane, where asked", async ({ page }) => {
    scratchWith("2d_real.ft2");
    const problems = await openWorkspace(page, `${SCRATCH}/2d_real.ft2`);
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("w");
    const dialog = page.getByTestId("spex-write-dialog");
    const output = dialog.getByLabel("Output file");
    await expect(output).toHaveValue(`${SCRATCH}/plane.ft2`);
    await dialog.getByRole("button", { name: "Write", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(message(page)).toContainText(`Wrote ${SCRATCH}/plane.ft2 (2D`);
    expect(readFileSync(path.join(scratch, "plane.ft2")).length).toBe(readFileSync(path.join(scratch, "2d_real.ft2")).length);

    await sliceRow(page, 0.5);
    await page.keyboard.press("w");
    await expect(output).toHaveValue(`${SCRATCH}/slice.ft1`);
    await output.fill(`${SCRATCH}/row.ft1`);
    await dialog.getByRole("button", { name: "Write", exact: true }).click();
    await expect(message(page)).toContainText(`Wrote ${SCRATCH}/row.ft1 (1D`);
    expect(existsSync(path.join(scratch, "row.ft1"))).toBe(true);
    expect(problems).toEqual([]);
  });

  test("C opens Calibrate Axis, ! is shown disabled, and N lists the ten presets", async ({ page }) => {
    const problems = await openWorkspace(page, "2d_real.ft2");
    const file = await openMenu(page, "File");
    const calibrate = file.getByRole("menuitem", { name: /Calibrate Axis/ });
    await expect(calibrate).not.toHaveAttribute("aria-disabled", "true");
    await expect(file.getByRole("menuitem", { name: /Shell Command/ })).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await hoverPlot(page, 0.5, 0.5);
    await page.keyboard.press("C");
    const calDialog = page.getByTestId("spex-calibrate-dialog");
    await expect(calDialog).toBeVisible();
    await calDialog.getByRole("button", { name: "Done" }).click();
    await expect(calDialog).toHaveCount(0);

    await page.keyboard.press("N");
    const win = page.getByTestId("spex-nmrpipe-command");
    await expect(win).toBeVisible();
    await expect(win.getByLabel("Functions").locator("option")).toHaveCount(11);
    await win.getByLabel("Functions").selectOption({ index: 1 });
    await expect(win.getByLabel("NMRPipe command")).not.toHaveValue("");
    // Without a slice there is nothing to run it on.
    await win.getByRole("button", { name: "Execute" }).click();
    await expect(win.getByRole("alert")).toContainText("Show a 1D slice first");
    await win.getByRole("button", { name: "Done" }).click();
    await expect(win).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test("with NMRPipe: p runs proc1d.com on the HSQC row; N runs FT -auto on one", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    test.skip(!existsSync(HSQC_FID), `no ${HSQC_FID}: set SPEX_HSQC_FID to the drb2d1 HSQC test.fid`);
    test.setTimeout(180_000);
    scratchWith();
    cpSync(HSQC_FID, path.join(scratch, "test.fid"));
    const problems = await openWorkspace(page, `${SCRATCH}/test.fid`);
    await sliceRow(page, 0.5);
    const raw = (await slices(page)).active!;
    expect(raw.processedBy).toBeNull();

    await page.keyboard.press("p");
    await expect.poll(async () => (await slices(page)).active?.processedBy, { timeout: 120_000 }).toBe("proc1d.com");
    await expect(message(page)).toContainText("Auto-Process 1D:");
    const done = (await slices(page)).active!;
    expect(done.source).toBe(`${SCRATCH}/proc1D.ft1`);
    expect(done.rawCoords).toEqual(raw.rawCoords);
    // proc1d.com extracts the left half of the FT row (451 points on the drb2d1 HSQC, as csh proc1d.com gives).
    expect(done.size).not.toBe(raw.size);
    expect(existsSync(path.join(scratch, "proc1D.dat"))).toBe(true);

    // N on a fresh FID row: FT -auto through the trial function list.
    await sliceRow(page, 0.3);
    await page.keyboard.press("N");
    const win = page.getByTestId("spex-nmrpipe-command");
    await win.getByLabel("NMRPipe command").fill("FT -auto");
    await win.getByRole("button", { name: "Execute" }).click();
    await expect.poll(async () => (await slices(page)).active?.processedBy, { timeout: 120_000 }).toBe("FT -auto");
    await expect(win.getByRole("alert")).toHaveCount(0);
    expect(problems).toEqual([]);
  });
});
