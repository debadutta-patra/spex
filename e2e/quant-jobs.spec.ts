// Phase 3 workspaces on the user's own files: the fields that choose inputs,
// and (with SPEX_NMRPIPE=1) the NMRPipe jobs behind their Run buttons. Works
// in a scratch folder of fixtures/golden, removed afterwards.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const LIVE = process.env.SPEX_NMRPIPE === "1";
const GOLDEN = path.join(process.cwd(), "fixtures/golden");
const HEADER_BYTES = 2048;

type W = Window & {
  spexSeriesFit?: { cards(): Array<{ rate: number; rateErr: number; source: string }> };
  spexCoupling?: { pairs(): Array<{ jHz: number; rdcHz?: number | null }> };
};

let dir = "";
const abs = (name: string) => path.join(GOLDEN, dir, name);

test.beforeEach(() => {
  dir = `_e2e_quant_${process.pid}_${Date.now()}`;
  mkdirSync(path.join(GOLDEN, dir));
});
test.afterEach(() => rmSync(path.join(GOLDEN, dir), { recursive: true, force: true }));

/** `target` with `source`'s header and `f` of its points. */
function derive(target: string, source: string, f: (v: number, i: number) => number) {
  const bytes = readFileSync(path.join(GOLDEN, source));
  for (let i = 0; HEADER_BYTES + 4 * i < bytes.length; i++) {
    const at = HEADER_BYTES + 4 * i;
    bytes.writeFloatLE(f(bytes.readFloatLE(at), i), at);
  }
  writeFileSync(target, bytes);
}

async function fill(page: Page, testId: string, value: string) {
  await page.getByTestId(testId).fill(value);
  await page.getByTestId(testId).press("Enter");
}

test("series delays are the user's, one per column", async ({ page }) => {
  await page.goto("/?workspace=seriesFit");
  await expect(page.getByTestId("seriesfit-status")).toContainText("Fitted 12 peaks", { timeout: 30_000 });
  const rates = () => page.evaluate(() => (window as unknown as W).spexSeriesFit!.cards().map((c) => c.rate));
  const before = (await rates())[0]!;

  await fill(page, "seriesfit-delays", "1 2 3");
  await expect(page.getByTestId("seriesfit-status")).toContainText("8 series columns, but 3 delays");
  // Delays twice as long: rates half as large.
  await fill(page, "seriesfit-delays", "0.02 0.1 0.24 0.5 0.9 1.4 2.1 3.0");
  await expect(page.getByTestId("seriesfit-status")).toContainText("Fitted 12 peaks");
  expect((await rates())[0]! / before).toBeCloseTo(0.5, 2);
});

test("coupling picks peaks when no table is given, and ACME takes a region", async ({ page }) => {
  await page.goto("/?workspace=coupling");
  await expect(page.getByTestId("coupling-status")).toContainText("Paired 5", { timeout: 30_000 });
  await page.getByTestId("coupling-toggle-inputs").click();
  await fill(page, "coupling-sum", "ipap/sum_iso.ft2");
  await fill(page, "coupling-sum-tab", "");
  await fill(page, "coupling-dif-tab", "");
  await page.getByTestId("coupling-load").click();
  // "0 RDCs" is the new result: the tables shown before give 5.
  await expect(page.getByTestId("coupling-status")).toContainText(/Paired 5 .*, 0 RDCs/);
  // Picked peaks have no assignments, so nothing can be matched for an RDC.
  const pairs = await page.evaluate(() => (window as unknown as W).spexCoupling!.pairs());
  expect(pairs.every((p) => Math.abs(p.jHz) > 60 && (p.rdcHz ?? null) === null)).toBe(true);

  await fill(page, "coupling-sum", "missing.ft2");
  await page.getByTestId("coupling-load").click();
  await expect(page.getByTestId("coupling-status")).toContainText("Error");
  await expect(page.locator("[data-testid^=coupling-row-]")).toHaveCount(0);

  await page.getByTestId("coupling-tab-acme").click();
  await expect(page.getByTestId("coupling-status")).toContainText("J_active = 8.4", { timeout: 30_000 });
  await fill(page, "coupling-acme-x", "abc");
  await expect(page.getByTestId("coupling-status")).toContainText("two ppm values");
});

test("a stack can be a series of 2D files", async ({ page }) => {
  for (const [k, scale] of [1, 0.5, 0.25].entries()) {
    derive(abs(`p${k + 1}.ft2`), "ipap/sum_iso.ft2", (v) => v * scale);
  }
  await page.goto("/?workspace=imageStack");
  await expect(page.getByTestId("imagestack-status")).toContainText("Loaded 6 frames", { timeout: 30_000 });
  await fill(page, "imagestack-path", `${dir}/p%d.ft2`);
  await expect(page.getByTestId("imagestack-status")).toContainText("Loaded 3 frames (64×64)");
});

test.describe("NMRPipe jobs", () => {
  test.skip(!LIVE, "needs NMRPipe (SPEX_NMRPIPE=1)");

  for (const method of ["heights", "lineshapes"]) {
    test(`series planes to modelXY rates by ${method}`, async ({ page }) => {
      const delays = [0.01, 0.1, 0.25, 0.5, 0.9, 1.4];
      delays.forEach((t, k) =>
        derive(abs(`t00${k + 1}.ft2`), "ipap/sum_iso.ft2", (v, i) => v * Math.exp(-1.5 * t) + ((i * 7 + k) % 3) * 30 - 30),
      );
      copyFileSync(path.join(GOLDEN, "ipap/sum_iso.tab"), abs("peaks.tab"));

      await page.goto("/?workspace=seriesFit");
      await expect(page.getByTestId("seriesfit-status")).toContainText("Fitted 12 peaks", { timeout: 30_000 });
      await page.getByTestId("seriesfit-toggle-run").click();
      await fill(page, "seriesfit-delays", delays.join(" "));
      await fill(page, "seriesfit-planes", `${dir}/t%03d.ft2`);
      await fill(page, "seriesfit-peaks", `${dir}/peaks.tab`);
      await page.getByTestId("seriesfit-method").selectOption(method);
      await page.getByTestId("seriesfit-run-series").click();
      await expect(page.getByTestId("seriesfit-status")).toHaveText("Fitted 5 peaks (expDecay2p) by modelXY", { timeout: 60_000 });
      const cards = await page.evaluate(() => (window as unknown as W).spexSeriesFit!.cards());
      for (const c of cards) {
        expect(Math.abs(c.rate - 1.5) / 1.5).toBeLessThan(0.02);
        expect(c.rateErr).toBeGreaterThan(0);
      }
      expect(existsSync(abs("spex_fit/decay.tab"))).toBe(true);
    });
  }

  test("a fit goes on while another workspace is shown, and its result is there on return", async ({ page }) => {
    const delays = [0.01, 0.1, 0.25, 0.5, 0.9, 1.4];
    delays.forEach((t, k) => derive(abs(`t00${k + 1}.ft2`), "ipap/sum_iso.ft2", (v) => v * Math.exp(-1.5 * t)));
    copyFileSync(path.join(GOLDEN, "ipap/sum_iso.tab"), abs("peaks.tab"));
    const show = (workspace: string) => page.locator(`[data-workspace="${workspace}"]`).click();
    const note = page.getByTestId("quant-note");

    await page.goto("/?workspace=seriesFit");
    await expect(page.getByTestId("seriesfit-status")).toContainText("Fitted 12 peaks", { timeout: 30_000 });
    await page.getByTestId("seriesfit-toggle-run").click();
    await fill(page, "seriesfit-delays", delays.join(" "));
    await fill(page, "seriesfit-planes", `${dir}/t%03d.ft2`);
    await fill(page, "seriesfit-peaks", `${dir}/missing.tab`);
    // A failure while away is still shown on return.
    await page.getByTestId("seriesfit-run-series").click();
    await show("coupling");
    await page.waitForTimeout(1500);
    await show("seriesFit");
    await expect(note.getByRole("button", { name: "Dismiss" })).toBeVisible();
    await note.getByRole("button", { name: "Dismiss" }).click();
    await expect(note).toHaveCount(0);

    // Both of the fit's jobs are planned late, so they run with the workspace away.
    await page.route("**/api/v1/processing/quant*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue();
    });
    await fill(page, "seriesfit-peaks", `${dir}/peaks.tab`);
    await page.getByTestId("seriesfit-run-series").click();
    await expect(note).toContainText("Measuring peak heights");
    await show("coupling");
    await expect(page.getByTestId("coupling-status")).toContainText("Paired 5", { timeout: 30_000 });
    expect(existsSync(abs("spex_fit/decay.tab"))).toBe(false);
    await show("seriesFit");
    // Back while it runs: the inputs are as left, and it can be cancelled from here.
    await expect(note.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(page.getByTestId("seriesfit-peaks")).toHaveValue(`${dir}/peaks.tab`);
    await show("coupling");
    await expect.poll(() => existsSync(abs("spex_fit/decay.tab")), { timeout: 60_000 }).toBe(true);
    await show("seriesFit");
    await expect(page.getByTestId("seriesfit-status")).toHaveText("Fitted 5 peaks (expDecay2p) by modelXY", { timeout: 30_000 });
    await expect(note).toHaveCount(0);
  });

  test("addNMR makes the sum and difference that are paired", async ({ page }) => {
    const sum = readFileSync(path.join(GOLDEN, "ipap/sum_iso.ft2"));
    const dif = readFileSync(path.join(GOLDEN, "ipap/dif_iso.ft2"));
    const other = (i: number) => dif.readFloatLE(HEADER_BYTES + 4 * i);
    expect(sum.length).toBe(dif.length);
    derive(abs("ip.ft2"), "ipap/sum_iso.ft2", (v, i) => (v + other(i)) / 2);
    derive(abs("ap.ft2"), "ipap/sum_iso.ft2", (v, i) => (v - other(i)) / 2);

    await page.goto("/?workspace=coupling");
    await expect(page.getByTestId("coupling-status")).toContainText("Paired 5", { timeout: 30_000 });
    await page.getByTestId("coupling-toggle-inputs").click();
    await fill(page, "coupling-in-phase", `${dir}/ip.ft2`);
    await fill(page, "coupling-anti-phase", `${dir}/ap.ft2`);
    await page.getByTestId("coupling-combine").click();
    await expect(page.getByTestId("coupling-sum")).toHaveValue(`${dir}/spex_ipap/sum.ft2`, { timeout: 60_000 });
    await expect(page.getByTestId("coupling-status")).toContainText("Paired 5");
  });

  test("pcaNMR and imClassify run on the stack shown", async ({ page }) => {
    for (let k = 1; k <= 6; k++) {
      copyFileSync(path.join(GOLDEN, `imagestack/frame00${k}.ft3`), abs(`f00${k}.ft3`));
    }
    await page.goto("/?workspace=imageStack");
    await expect(page.getByTestId("imagestack-status")).toContainText("Loaded 6 frames", { timeout: 30_000 });
    await fill(page, "imagestack-path", `${dir}/f%03d.ft3`);
    await expect(page.getByTestId("imagestack-status")).toContainText("Loaded 6 frames");

    // pcaNMR replaces the built-in result until an option changes. Their
    // percentages are defined differently (NMRPIPE_FORMAT_SPEC.md §6.2), so
    // they are only close; pca_gate.rs compares the components themselves.
    const variance = async () => parseFloat((await page.getByTestId("imagestack-pca-pc1").innerText()).replace("PC1:", ""));
    let last = -1;
    for (const centred of [false, true]) {
      await page.getByTestId("imagestack-pca-center").setChecked(centred);
      await expect(page.getByTestId("imagestack-pca-source")).toHaveText("built in");
      // The option changes the built-in result, which arrives a moment later.
      await expect.poll(variance).not.toBe(last);
      const native = await variance();
      last = native;
      await page.getByTestId("imagestack-run-pca").click();
      await expect(page.getByTestId("imagestack-pca-source")).toHaveText("pcaNMR", { timeout: 60_000 });
      const nmrPipe = await variance();
      expect(nmrPipe).not.toBe(native);
      expect(Math.abs(nmrPipe - native)).toBeLessThan(5);
    }

    // Two classes from two regions.
    const canvas = page.getByTestId("imagestack-canvas");
    await canvas.click({ position: { x: 96, y: 280 } });
    await page.getByTestId("imagestack-add-class").click();
    await canvas.click({ position: { x: 280, y: 100 } });
    await page.getByTestId("imagestack-add-class").click();
    await page.getByTestId("imagestack-run-classify").click();
    await expect(page.getByTestId("imagestack-status")).toContainText("imClassify: 2 classes", { timeout: 60_000 });
    await expect(page.getByTestId("imagestack-layer")).toHaveValue("classes");
    const counts = await page.locator("[data-testid^=imagestack-class-]").allInnerTexts();
    const pixels = counts.map((t) => Number(/: (\d+) pixels/.exec(t)?.[1]));
    expect(pixels.every((n) => n > 0)).toBe(true);
    expect(pixels[0]! + pixels[1]!).toBe(32 * 32);
  });
});
