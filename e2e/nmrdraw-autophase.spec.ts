// Auto-phase in the UI (P1-21): the phasing row's Auto button on the HSQC
// auto-phase band (native phaseNMR port, one React commit), and the panel's
// X P0 Auto preset with its Auto-phase section. With SPEX_NMRPIPE=1: Execute
// an `-xP0 Auto` script and the field shows the P0 found while the script
// keeps Auto; then Auto (NMRPipe) and Auto agree within one step.
//
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e e2e/nmrdraw-autophase.spec.ts
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = {
  spexNmrDraw: { store: SpexStore; traces(): string[]; traceData(id: string): number[] | null };
  __SPEX_DEV__: { commits: number };
};

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p121";
const scratch = path.join(golden, SCRATCH);
const FID = `${SCRATCH}/2d_hypercomplex.fid`;
const script = path.join(scratch, "nmrproc.com");

/**
 * P1-19's reference for the band with basicAutoPhase.com's settings
 * (fixtures/golden/autophase/results.tsv: `-ix1 15% -ixn 45% -ord 0
 * -window 8 -sumNeg` gives -97; nmrDraw's whole plane gives -98).
 */
const BAND_P0 = -97;

/**
 * FIDs for the NMRPipe runs: the synthetic one, and the drb2d1 HSQC where
 * nmrDraw's run found -98 (spec §0.1), when it is on this machine.
 */
const NMRPIPE_DATA: { name: string; source: string; file: string; output: string; p0?: number }[] = [
  { name: "synthetic", source: path.join(golden, "2d_hypercomplex.fid"), file: "2d_hypercomplex.fid", output: "test.ft2" },
  {
    name: "HSQC",
    source: process.env.SPEX_HSQC_FID ?? path.join(os.homedir(), "spex-try/hsqc/test.fid"),
    file: "test.fid",
    output: "test.ft2",
    p0: -98,
  },
];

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
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-state", "ready");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw && !!(window as unknown as Partial<W>).__SPEX_DEV__);
  return problems;
}

const commits = (page: Page) => page.evaluate(() => (window as unknown as W).__SPEX_DEV__.commits);
const phase = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.phase);
const panel = (page: Page) => page.getByTestId("spex-proc-panel");
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Takes a horizontal slice through the middle of the plot and opens the phasing row ($). */
async function phaseMiddleRow(page: Page) {
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press("h");
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.traces())).toContain("slice-x");
  await page.keyboard.press("$");
  await expect(page.getByRole("region", { name: "Phasing row" })).toBeVisible();
}

function freshScratch() {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  cpSync(path.join(golden, "2d_hypercomplex.fid"), path.join(scratch, "2d_hypercomplex.fid"));
}

test.describe("phasing row Auto", () => {
  test("Auto on the HSQC band lands within 2° of the P1-19 value, in one React commit", async ({ page }) => {
    const problems = await openWorkspace(page, "autophase/hsqc_band.ft2");
    await phaseMiddleRow(page);
    const row = page.getByRole("region", { name: "Phasing row" });
    const auto = row.getByRole("button", { name: "Auto", exact: true });
    await expect(auto).toBeEnabled();
    await expect(row.getByRole("button", { name: "Auto (NMRPipe)" })).toBeEnabled();
    await settle(page);
    const raw = await page.evaluate(() => (window as unknown as W).spexNmrDraw.traceData("slice-x"));
    const commits0 = await commits(page);

    await auto.click();
    const result = page.getByTestId("spex-autophase-result");
    await expect(result).toBeVisible();
    await expect(result).toHaveAttribute("data-source", "native");
    const found = await phase(page);
    // No pivot: P0 is the PS -p0 value.
    expect(found.pivotPpm).toBeNull();
    expect(Math.abs(found.p0 - BAND_P0)).toBeLessThanOrEqual(2);
    expect(Number(await result.getAttribute("data-p0"))).toBeCloseTo(found.p0, 6);
    // The default region: HN label -> X 15%-45% (points 154-461), Y 33%-66% (rows 11-21).
    await expect(result).toContainText("sumNeg, points 154–461, rows 11–21");
    await expect(page.getByLabel("P0 degrees")).toHaveValue(found.p0.toFixed(2));
    await expect(page.getByTestId("spex-ps-text")).toHaveText(`PS -p0 ${found.p0.toFixed(1)} -p1 0.0`);
    await settle(page);
    expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.traceData("slice-x"))).not.toEqual(raw);
    // The press and its result: one commit (the popover); the curve is drawn on a canvas.
    expect((await commits(page)) - commits0).toBe(1);
    const inked = await page.getByTestId("spex-autophase-curve").evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) n += d[i]! > 0 ? 1 : 0;
      return n;
    });
    expect(inked).toBeGreaterThan(100);

    // Auto is for X P0: phasing the Y slice turns it off.
    await row.getByLabel("H-axis").selectOption("1");
    await expect(auto).toBeDisabled();
    await expect(row.getByRole("button", { name: "Auto (NMRPipe)" })).toBeDisabled();
    await row.getByLabel("H-axis").selectOption("0");
    await expect(auto).toBeEnabled();
    expect(problems).toEqual([]);
  });

  test("Auto is off on time-domain data", async ({ page }) => {
    freshScratch();
    const problems = await openWorkspace(page, FID);
    await phaseMiddleRow(page);
    await expect(page.getByRole("button", { name: "Auto", exact: true })).toBeDisabled();
    rmSync(scratch, { recursive: true, force: true });
    expect(problems).toEqual([]);
  });
});

test.describe("processing panel Auto", () => {
  test.beforeEach(freshScratch);
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("the X preset Auto 0.0 writes the auto-phase block, with the Auto-phase section's options", async ({ page }) => {
    const problems = await openWorkspace(page, FID);
    const p = panel(page);
    await expect(p).toHaveAttribute("data-busy", "");
    await expect(p.getByTestId("spex-proc-autophase")).toHaveCount(0);
    await p.getByLabel("X phase presets").selectOption("Auto 0.0");
    await expect(p.getByLabel("X P0")).toHaveValue("Auto");
    const section = p.getByTestId("spex-proc-autophase");
    await expect(section).toBeVisible();
    // Defaults from the X label (1H: not HN), shown as placeholders.
    await expect(section.getByLabel("Auto-phase X start")).toHaveAttribute("placeholder", "55%");
    await expect(section.getByLabel("Auto-phase X end")).toHaveAttribute("placeholder", "95%");
    await expect(section.getByLabel("Auto-phase Y start")).toHaveAttribute("placeholder", "33%");
    // 2D: no plane options. Y never offers Auto.
    await expect(section.getByLabel("Auto-phase plane")).toHaveCount(0);
    await expect(p.getByLabel("Y phase presets").locator("option", { hasText: "Auto" })).toHaveCount(0);

    await section.getByLabel("Auto-phase mode").selectOption("rms");
    await section.getByLabel("Auto-phase X start").fill("10%");
    // A coordinate the script cannot take is caught before Update.
    await section.getByLabel("Auto-phase P0 last").fill("1ppm");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByRole("alert")).toContainText('Auto-phase p0Last: "1ppm" is not a number');
    await section.getByLabel("Auto-phase P0 last").fill("");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/nmrproc.com`);
    const written = readFileSync(script, "utf8");
    expect(written).toMatch(/set xP0 = \(`basicAutoPhase\.com -in 2d_hypercomplex\.fid -apMode rms -apx1 10% /);
    expect(written).toContain("PS -p0 $xP0");

    // The phasing row's Auto (NMRPipe) uses this script; a preset with a number hides the section.
    await p.getByLabel("X phase presets").selectOption("0.0 0.0");
    await expect(p.getByTestId("spex-proc-autophase")).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  for (const data of NMRPIPE_DATA) {
    test(`with NMRPipe (${data.name}): Execute shows the P0 found; Auto (NMRPipe) and Auto agree within one step`, async ({ page }) => {
      test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
      test.skip(!existsSync(data.source), `no ${data.source}: set SPEX_HSQC_FID to the drb2d1 HSQC test.fid`);
      test.setTimeout(240_000);
      cpSync(data.source, path.join(scratch, data.file));
      const problems = await openWorkspace(page, `${SCRATCH}/${data.file}`);
      const p = panel(page);
      await expect(p).toHaveAttribute("data-busy", "");
      await expect(p.getByLabel("Output", { exact: true })).toBeVisible();

      // nmrDraw's run: X P0 Auto, Update, Execute.
      await p.getByLabel("X phase presets").selectOption("Auto 0.0");
      await p.getByRole("button", { name: /^Update/ }).click();
      await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/nmrproc.com`);
      await p.getByRole("button", { name: "Execute Script", exact: true }).click();
      await expect(page.getByTestId("spex-job-status")).toHaveAttribute("data-state", "finished", { timeout: 120_000 });
      await expect(p.getByTestId("spex-proc-message")).toContainText("auto-phase found X P0", { timeout: 30_000 });
      const log = (await page.getByTestId("spex-job-log").textContent()) ?? "";
      const logged = Number(/Auto-Phase xP0: (-?[\d.]+)/.exec(log)?.[1]);
      expect(Number.isFinite(logged)).toBe(true);
      if (data.p0 !== undefined) {
        expect(logged).toBe(data.p0);
      }
      // The field shows the header's value (PS records it); the script keeps Auto and is not "changed".
      await expect(p.getByLabel("X P0")).toHaveValue(logged.toFixed(1));
      await expect(p.getByTestId("spex-proc-message")).toContainText(`${data.output} header`);
      await expect(p).toHaveAttribute("data-dirty", "false");
      expect(readFileSync(script, "utf8")).toContain("PS -p0 $xP0");

      // The data basicAutoPhase.com searches: the same processing with X P0 0 and no extract.
      await p.getByLabel("X phase presets").selectOption("0.0 0.0");
      if (await p.getByLabel("X extract", { exact: true }).isChecked()) {
        await p.getByLabel("X extract", { exact: true }).uncheck();
      }
      await p.getByRole("button", { name: /^Update/ }).click();
      await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/nmrproc.com`);
      await p.getByRole("button", { name: "Execute Script", exact: true }).click();
      await expect(page.getByTestId("spex-job-status")).toHaveAttribute("data-state", "finished", { timeout: 120_000 });
      await p.getByRole("button", { name: "Show FT", exact: true }).click();
      await expect(page.getByTestId("spex-status-bar").getByRole("status")).toContainText(`${SCRATCH}/${data.output}`);
      await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
      await phaseMiddleRow(page);
      const row = page.getByRole("region", { name: "Phasing row" });
      await row.getByRole("button", { name: "Auto", exact: true }).click();
      const result = page.getByTestId("spex-autophase-result");
      await expect(result).toHaveAttribute("data-source", "native");
      const native = (await phase(page)).p0;

      // Auto (NMRPipe) runs the panel script's auto-phase block (X P0 Auto) on the FID.
      await row.getByRole("button", { name: "Auto (NMRPipe)" }).click();
      await expect(result).toHaveAttribute("data-source", "nmrpipe", { timeout: 120_000 });
      expect(Number(await result.getAttribute("data-p0"))).toBeCloseTo(logged, 1);
      const pipe = (await phase(page)).p0;
      console.log(`${data.name}: Execute ${logged}, Auto ${native}, Auto (NMRPipe) ${pipe}`);
      expect(Math.abs(pipe - native)).toBeLessThanOrEqual(1);
      expect(problems).toEqual([]);
    });
  }
});
