// P1-22: nmrDraw's phasing workflows (NMRDRAW_BEHAVIOR.md §6a).
//
// - After FT: `v` + click takes a column; the phasing row names the axis
//   (`V-Axis: 15N`) and its P0 goes to the panel's Y P0 as header phase + row.
// - Append 1D: three appended columns and the active one re-phase together,
//   in the same input event (the same frame), with no React commit.
// - Before FT (SPEX_NMRPIPE=1): FID row 17, `p` Auto-Process 1D, P0 -98 sets
//   the panel's X P0; row 34, `p`: P0 and pivot are unchanged.
//
// The HSQC parts use the drb2d1 HSQC (`SPEX_HSQC_FID`, default
// ~/spex-try/hsqc/test.fid, with test.ft2 beside it) and are
// skipped when it is absent.
//
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e e2e/nmrdraw-phasing-workflows.spec.ts
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

interface SliceInfo {
  axis: number;
  at: number;
  size: number;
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
    clientOfPoint(x: number, y: number): { x: number; y: number };
    sliceTraceIds(): string[];
  };
  __SPEX_DEV__: { commits: number };
};

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const HSQC_FID = process.env.SPEX_HSQC_FID ?? path.join(os.homedir(), "spex-try/hsqc/test.fid");
const HSQC_DIR = path.dirname(HSQC_FID);
const HSQC_FT = path.join(HSQC_DIR, "test.ft2");
// nmrDraw's own X P0 Auto script for it, so that whatever is saved in
// HSQC_DIR's nmrproc.com does not decide the result.
const HSQC_SCRIPT = path.join(__dirname, "../crates/spex-runner/tests/data/proc_script/hsqc_nmrdraw_auto.com");
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p122";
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
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw && !!(window as unknown as Partial<W>).__SPEX_DEV__);
  return problems;
}

const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);
const slices = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.slices());
const phase = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.phase);
const panel = (page: Page) => page.getByTestId("spex-proc-panel");
const phasingRow = (page: Page) => page.getByRole("region", { name: "Phasing row" });
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** The plane's size in points (X, Y). */
const planeSize = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as W).spexNmrDraw.store.getState();
    const meta = s.spectra[s.activeId!]!;
    return { nx: meta.axes[s.plane.xAxis]!.size, ny: meta.axes[s.plane.yAxis]!.size };
  });

/** `h` (row) or `v` (column) and a left click on plane point (`x`, `y`). */
async function pick(page: Page, key: "h" | "v", x: number, y: number) {
  const at = await page.evaluate(([px, py]) => (window as unknown as W).spexNmrDraw.clientOfPoint(px!, py!), [x, y]);
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press(key);
  await page.mouse.down();
  await page.mouse.up();
  const axis = key === "h" ? 0 : 1;
  const want = key === "h" ? y : x;
  await expect.poll(async () => (await slices(page)).active).toMatchObject({ axis, at: want, processedBy: null });
}

/** Opens the phasing row ($) unless it is open. */
async function openPhasing(page: Page) {
  if (!(await phasingRow(page).isVisible())) {
    // Keys go to the plot under the pointer.
    const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press("$");
  }
  await expect(phasingRow(page)).toBeVisible();
}

/** Types P0 into the row's field and confirms it (a cold commit, as nmrDraw's field). */
async function setRowP0(page: Page, value: number) {
  const field = page.getByLabel("P0 degrees");
  await field.fill(String(value));
  await field.press("Enter");
  // Give the keys back to the plot (moving the pointer onto it does the same).
  await page.getByTestId("spex-viewer").focus();
  await expect.poll(async () => (await phase(page)).p0).toBeCloseTo(value, 4);
}

/**
 * Drags P0 through `steps` (input events, one per frame, as a slider drag):
 * after each event every slice trace of the phased axis already holds new
 * data, read in the same task, and no React commit happened. Returns the
 * traces it checked.
 */
async function dragP0Together(page: Page, steps: number[]): Promise<string[]> {
  const axis = (await phase(page)).axis;
  const commits0 = await commits(page);
  let ids: string[] = [];
  for (const value of steps) {
    const res = await page.evaluate(([v, other]) => {
      const h = (window as unknown as W).spexNmrDraw;
      // The other axis' active slice (the row the phasing row opened on) is not phased.
      const ids = h.sliceTraceIds().filter((id) => id !== other);
      const before = ids.map((id) => h.traceData(id));
      const slider = document.querySelector<HTMLInputElement>('input[aria-label="P0"]')!;
      slider.value = String(v);
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      // Read back synchronously: the same event (and so the same frame) re-phased all of them.
      const changed = ids.map((id, i) => JSON.stringify(h.traceData(id)) !== JSON.stringify(before[i]));
      return { ids, changed };
    }, [value, axis === 1 ? "slice-x" : "slice-y"] as const);
    ids = res.ids;
    expect(res.changed).toEqual(res.ids.map(() => true));
    await settle(page);
  }
  expect(await commits(page)).toBe(commits0);
  return ids;
}

function freshScratch(...files: string[]) {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  for (const f of files) {
    cpSync(f, path.join(scratch, path.basename(f)));
  }
}

test.describe("nmrDraw phasing workflows (P1-22)", () => {
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("v picks a column: the row reads V-Axis; appended columns re-phase together with no React commit", async ({ page }) => {
    const problems = await openWorkspace(page, "2d_real.ft2");
    const yLabel = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes[s.plane.yAxis]!.label;
    });
    const { nx, ny } = await planeSize(page);
    await openPhasing(page);
    const axisMenu = phasingRow(page).getByLabel("H-axis");
    await expect(axisMenu.locator("option:checked")).toHaveText(/^H-Axis: /);

    const columns = [0.2, 0.4, 0.6, 0.8].map((f) => Math.round(f * (nx - 1)));
    for (const [i, col] of columns.entries()) {
      await pick(page, "v", col, Math.round(ny / 2));
      if (i === 0) {
        // The pick moved the row to the column's axis.
        await expect.poll(async () => (await phase(page)).axis).toBe(1);
        await expect(axisMenu.locator("option:checked")).toHaveText(`V-Axis: ${yLabel}`);
      }
      if (i < columns.length - 1) {
        await page.keyboard.press("a");
      }
    }
    const s = await slices(page);
    expect(s.appended.map((x) => x.axis)).toEqual([1, 1, 1]);
    expect(s.active?.axis).toBe(1);

    const ids = await dragP0Together(page, [20, 45, 90, 135]);
    expect(ids).toEqual(expect.arrayContaining(["slice-appended-1", "slice-appended-2", "slice-appended-3", "slice-y"]));
    // h moves the row back to the X axis.
    await pick(page, "h", Math.round(nx / 2), Math.round(ny / 2));
    await expect(axisMenu.locator("option:checked")).toHaveText(/^H-Axis: /);
    expect(problems).toEqual([]);
  });

  test("HSQC test.ft2: a column at P0 180 sets the panel's Y P0 and reads V-Axis: 15N; three appended columns follow", async ({
    page,
  }) => {
    test.skip(![HSQC_FID, HSQC_FT].every(existsSync), `no drb2d1 HSQC in ${HSQC_DIR} (test.fid, test.ft2)`);
    test.setTimeout(120_000);
    freshScratch(HSQC_FID, HSQC_FT);
    cpSync(HSQC_SCRIPT, path.join(scratch, "nmrproc.com"));
    const problems = await openWorkspace(page, `${SCRATCH}/test.fid`);
    const p = panel(page);
    await expect(p).toHaveAttribute("data-busy", "");
    await expect(p.getByLabel("Y P0")).toHaveValue("0.0");
    // The script's output, as nmrDraw's -in test.ft2: the panel stays on it.
    await p.getByRole("button", { name: "Show FT", exact: true }).click();
    await expect(page.getByTestId("spex-status-bar").getByRole("status")).toContainText(`${SCRATCH}/test.ft2`);
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    const header = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes[1]!.phase?.p0 ?? 0;
    });
    const { nx, ny } = await planeSize(page);

    await openPhasing(page);
    await pick(page, "v", Math.round(nx * 0.3), Math.round(ny / 2));
    await expect(phasingRow(page).getByLabel("H-axis").locator("option:checked")).toHaveText("V-Axis: 15N");
    await setRowP0(page, 180);
    // Header phase + row phase, as nmrDraw (-98 + 300 = 202 on X; Y has no header phase here).
    await expect(p.getByLabel("Y P0")).toHaveValue((header + 180).toFixed(1));
    await expect(p.getByLabel("X P0")).toHaveValue("Auto");

    for (const f of [0.5, 0.7, 0.85]) {
      await page.keyboard.press("a");
      await pick(page, "v", Math.round(nx * f), Math.round(ny / 2));
    }
    expect((await slices(page)).appended.map((x) => x.axis)).toEqual([1, 1, 1]);
    const ids = await dragP0Together(page, [170, 160, 150]);
    expect(ids).toEqual(expect.arrayContaining(["slice-appended-1", "slice-appended-2", "slice-appended-3", "slice-y"]));
    expect(problems).toEqual([]);
  });

  test("with NMRPipe: FID row 17 through p at P0 -98 sets the panel's X P0; row 34 keeps P0 and pivot", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    test.skip(!existsSync(HSQC_FID), `no ${HSQC_FID}: set SPEX_HSQC_FID to the drb2d1 HSQC test.fid`);
    test.setTimeout(240_000);
    freshScratch(HSQC_FID);
    const problems = await openWorkspace(page, `${SCRATCH}/test.fid`);
    const p = panel(page);
    await expect(p).toHaveAttribute("data-busy", "");
    await expect(p.getByLabel("X P0")).toBeVisible();
    const { nx } = await planeSize(page);
    const row = phasingRow(page);

    // Row 17 (nmrDraw's Y = 17): the raw FID row, then its spectrum from proc1d.com.
    await pick(page, "h", Math.round(nx / 2), 16);
    expect((await slices(page)).active?.rawCoords?.[1]).toBe(16);
    await page.keyboard.press("p");
    await expect.poll(async () => (await slices(page)).active?.processedBy, { timeout: 120_000 }).toBe("proc1d.com");
    const processed = (await slices(page)).active!;
    expect(processed.pointAxis).toBe(true);

    await openPhasing(page);
    await expect(row.getByLabel("H-axis").locator("option:checked")).toHaveText("H-Axis: HN");
    // The pivot: a left click on the border below the plot, a third of the way across.
    const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
    await page.mouse.move(box.x + box.width / 3, box.y + box.height + 18);
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(async () => (await phase(page)).pivotPpm).not.toBeNull();
    const pivot = row.getByLabel("Pivot", { exact: true });
    const pivotPoint = Number(await pivot.inputValue());
    // A point of the processed row (nmrDraw showed 377 of its 451 points).
    expect(Number(await pivot.getAttribute("max"))).toBe(processed.size - 1);
    expect(Math.abs(pivotPoint - nx / 3)).toBeLessThanOrEqual(2);

    await setRowP0(page, -98);
    const set = await phase(page);
    const psText = await page.getByTestId("spex-ps-text").textContent();
    // The panel's X P0 follows (header phase 0 on the FID: -98).
    await expect(p.getByLabel("X P0")).toHaveValue(/^-98\.0+$/);
    const phased = await page.evaluate(() => (window as unknown as W).spexNmrDraw.traceData("slice-x"));

    // Row 34: the raw FID row; p again: the same P0, P1 and pivot.
    await pick(page, "h", Math.round(nx / 2), 33);
    expect((await slices(page)).active?.rawCoords?.[1]).toBe(33);
    await page.keyboard.press("p");
    await expect.poll(async () => (await slices(page)).active?.processedBy, { timeout: 120_000 }).toBe("proc1d.com");
    expect(await phase(page)).toEqual(set);
    await expect(page.getByLabel("P0 degrees")).toHaveValue("-98.00");
    await expect(pivot).toHaveValue(String(pivotPoint));
    await expect(page.getByTestId("spex-ps-text")).toHaveText(psText ?? "");
    await expect(p.getByLabel("X P0")).toHaveValue(/^-98\.0+$/);
    // Another increment, phased with the same values as it was drawn.
    await settle(page);
    expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.traceData("slice-x"))).not.toEqual(phased);

    // Update Script carries the phase into the script.
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/nmrproc.com`);
    expect(readFileSync(path.join(scratch, "nmrproc.com"), "utf8")).toMatch(/PS -p0 -98\.0 -p1 0\.0/);
    expect(problems).toEqual([]);
  });
});
